import fs from 'node:fs';
import { chromium, defineConfig } from '@playwright/test';

const externalBaseUrl = process.env.PLAYWRIGHT_BASE_URL?.trim();
const fallbackHeadlessShell = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
const defaultExecPath = chromium.executablePath();
const resolvedExecutablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() ||
  (fs.existsSync(defaultExecPath)
    ? undefined
    : fs.existsSync(fallbackHeadlessShell)
      ? fallbackHeadlessShell
      : undefined);

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: externalBaseUrl || 'http://127.0.0.1:3100',
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
    ...(resolvedExecutablePath
      ? { launchOptions: { executablePath: resolvedExecutablePath } }
      : {}),
  },
  ...(externalBaseUrl
    ? {}
    : {
        webServer: {
          command: 'npx tsx tests/e2e/playwright-server.ts',
          url: 'http://127.0.0.1:3100/api/health',
          reuseExistingServer: false,
          timeout: 60_000,
          env: {
            ...process.env,
            NODE_ENV: 'production',
            PORT: '3100',
          },
        },
      }),
});
