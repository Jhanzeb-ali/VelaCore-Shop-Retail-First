import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { initializeTursoCompleteSchema } from '../../src/db/sqlite-init.ts';
import { tursoCompleteSchema } from '../../src/db/turso.ts';
import { runWithTursoExecution } from '../../src/db/runtime.ts';
import { createVelaCoreApp } from '../../src/server/app.ts';
import { startMockR2Server } from '../helpers/r2-mock-server.ts';

/**
 * Playwright Production-Build Smoke Server Harness
 *
 * Serves the real built Vite SPA (`dist/`) via `createVelaCoreApp({ isProduction: true })`
 * against an isolated ephemeral SQLite WAL database + local Mock R2 S3v4 server so browser
 * tests run safely without mutating the live remote Turso database or production R2 bucket.
 */
async function startHarness() {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('Production build `dist/index.html` missing. Run `npm run build` before `npm run test:browser`.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-playwright-'));
  const dbPath = path.join(tmpDir, 'velacore-browser.db');
  const dbUrl = `file:${dbPath}`;

  const mockR2 = await startMockR2Server();
  const restoreR2Env = mockR2.applyEnv();

  process.env.OWNER_BOOTSTRAP_SECRET = 'playwright-bootstrap-secret-2026';
  process.env.CRON_SECRET = 'playwright-cron-secret-2026-secure';
  process.env.BACKUP_ENCRYPTION_KEY = 'playwright-backup-encryption-key-2026';

  const client = createClient({ url: dbUrl, concurrency: 1 });
  await client.execute('PRAGMA foreign_keys = ON');
  await client.execute('PRAGMA busy_timeout = 5000');
  await client.execute('PRAGMA journal_mode = WAL');
  await client.execute('PRAGMA synchronous = NORMAL');
  await initializeTursoCompleteSchema(client);
  const db = drizzle(client, { schema: tursoCompleteSchema });

  const app = createVelaCoreApp({ isProduction: true });
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });

  const server = http.createServer((req, res) => {
    void runWithTursoExecution({ client, db }, async () => {
      await new Promise<void>((resolve) => {
        res.on('finish', resolve);
        res.on('close', resolve);
        app(req, res);
      });
    });
  });

  const port = Number(process.env.PORT || 3100);
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  console.log(`[Playwright Harness] Serving dist/ on http://127.0.0.1:${port}`);

  const shutdown = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      client.close();
    } catch {
      // ignore
    }
    restoreR2Env();
    await mockR2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

startHarness().catch((err) => {
  console.error('Playwright server harness failed:', err);
  process.exit(1);
});
