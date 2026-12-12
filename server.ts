import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVelaCoreApp } from './src/server/app.ts';
import {
  closeTursoClient,
  ensureTursoCompleteSchemaReady,
  getTursoConfigStatus,
} from './src/db/turso.ts';
import { isR2Configured } from './src/server/services/r2-storage.service.ts';
import { ensureAccountingDefaults } from './src/server/services/accounting.service.ts';
import { ensureShopNotificationDefaults } from './src/server/services/notification.service.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const app = createVelaCoreApp({ isProduction });
const httpServer = http.createServer(app);

function validateAndLogStartupConfig() {
  const tursoStatus = getTursoConfigStatus();
  if (isProduction && !tursoStatus.configured) {
    throw new Error(
      `[VelaCore Fatal] Invalid or missing Turso production configuration: ${
        tursoStatus.error || 'TURSO_DATABASE_URL / TURSO_AUTH_TOKEN missing'
      }`
    );
  }
  if (!isProduction && !tursoStatus.configured) {
    console.warn(
      `VelaCore Turso configuration warning: ${tursoStatus.error} Database requests will fail with 503 until configured.`
    );
  }

  const r2Configured = isR2Configured();
  const cronConfigured = Boolean(
    process.env.CRON_SECRET?.trim() && process.env.CRON_SECRET.trim().length >= 16
  );
  const encryptionConfigured = Boolean(
    process.env.BACKUP_ENCRYPTION_KEY?.trim() &&
      process.env.BACKUP_ENCRYPTION_KEY.trim().length >= 16
  );
  const bootstrapGuarded = Boolean(process.env.OWNER_BOOTSTRAP_SECRET?.trim());
  const appUrlConfigured = Boolean(process.env.APP_URL?.trim());

  const tursoLabel = tursoStatus.configured
    ? `turso(${tursoStatus.mode})`
    : tursoStatus.urlPresent
    ? 'turso(invalid-config)'
    : 'turso(unset)';

  console.log(
    `[VelaCore Config] env=${isProduction ? 'production' : 'development'} database=${tursoLabel} storage=${
      r2Configured ? 'cloudflare-r2' : 'r2-unconfigured-uploads-disabled'
    } cronAuth=${cronConfigured ? 'configured' : 'unset'} backupEncryption=${
      encryptionConfigured ? 'aes-256-gcm' : 'gzip-only'
    } bootstrapGuard=${bootstrapGuarded ? 'configured' : 'unset'} appUrl=${
      appUrlConfigured ? 'configured' : 'unset'
    }`
  );
  if (!r2Configured) {
    console.warn(
      'VelaCore configuration warning: Cloudflare R2 credentials (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME) are not set. File uploads and backups will fail until configured.'
    );
  }

  return tursoStatus;
}

let isShuttingDown = false;
async function gracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`VelaCore shutting down (${signal})...`);

  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    setTimeout(resolve, 4000).unref();
  });

  await Promise.allSettled([closeTursoClient()]);
  process.exit(0);
}

process.on('SIGTERM', () => {
  void gracefulShutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void gracefulShutdown('SIGINT');
});

async function startServer() {
  const tursoStatus = validateAndLogStartupConfig();

  if (tursoStatus.configured) {
    const ready = await ensureTursoCompleteSchemaReady();
    if (!ready.inspection.allReady) {
      throw new Error('Turso database schema verification failed during server startup.');
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const enableHmr =
      process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true';
    const vite = await createViteServer({
      server: enableHmr
        ? {
            middlewareMode: true,
            ws: { server: httpServer },
          }
        : {
            middlewareMode: true,
            hmr: false,
            ws: false,
            watch: null,
          },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`VelaCore server running on http://0.0.0.0:${PORT}`);
    if (tursoStatus.configured) {
      // Startup runs only fast lightweight defaults; historical accounting backfill
      // is decoupled to explicit maintenance CLI / Owner API execution.
      ensureShopNotificationDefaults().catch((err) => {
        console.error('Non-fatal startup notification defaults warning:', err);
      });
      ensureAccountingDefaults().catch((err) => {
        console.error('Non-fatal startup accounting defaults warning:', err);
      });
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start VelaCore server:', err);
  process.exit(1);
});
