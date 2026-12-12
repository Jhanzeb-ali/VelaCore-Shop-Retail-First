import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { initializeTursoCompleteSchema } from '../../src/db/sqlite-init.ts';
import { startMockR2Server } from '../helpers/r2-mock-server.ts';

async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Next.js server health at ${url}`);
}

async function startNextHarness() {
  const buildIdPath = path.resolve(process.cwd(), 'next-app', '.next', 'BUILD_ID');
  if (!fs.existsSync(buildIdPath)) {
    throw new Error(
      'Production Next.js build `next-app/.next/BUILD_ID` missing. Run `npm run build:next` first.'
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-next-pw-'));
  const dbPath = path.join(tmpDir, 'velacore-next-e2e.db');
  const dbUrl = `file:${dbPath}`;

  const client = createClient({ url: dbUrl, concurrency: 1 });
  await client.execute('PRAGMA foreign_keys = ON');
  await client.execute('PRAGMA busy_timeout = 5000');
  await client.execute('PRAGMA journal_mode = WAL');
  await client.execute('PRAGMA synchronous = NORMAL');
  await initializeTursoCompleteSchema(client);
  client.close();

  const mockR2 = await startMockR2Server();
  const restoreR2Env = mockR2.applyEnv();

  const port = Number(process.env.NEXT_PLAYWRIGHT_PORT || 3101);
  const nextBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'next');

  const child = spawn(nextBin, ['start', 'next-app', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      TURSO_DATABASE_URL: dbUrl,
      TURSO_AUTH_TOKEN: '',
      OWNER_BOOTSTRAP_SECRET: 'playwright-bootstrap-secret-2026',
      CRON_SECRET: 'playwright-cron-secret-2026-secure',
      BACKUP_ENCRYPTION_KEY: 'playwright-backup-encryption-key-2026',
      R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
      R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
      R2_ENDPOINT: process.env.R2_ENDPOINT,
      R2_PUBLIC_URL: process.env.R2_PUBLIC_URL,
    },
  });

  const cleanup = async () => {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
    restoreR2Env();
    await mockR2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  process.on('SIGTERM', () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.on('SIGINT', () => {
    void cleanup().finally(() => process.exit(0));
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[Next Playwright Harness] next start exited with code ${code}`);
    }
  });

  await waitForHealth(`http://127.0.0.1:${port}/api/health`, 45_000);
  console.log(`[Next Playwright Harness] Next.js production server ready on http://127.0.0.1:${port}`);
}

startNextHarness().catch((err) => {
  console.error('Next Playwright harness failed:', err);
  process.exit(1);
});
