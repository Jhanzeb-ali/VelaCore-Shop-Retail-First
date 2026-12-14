import fs from 'node:fs';
import path from 'node:path';

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '../../..');
const NEXT_APP_DIR = path.join(WORKSPACE_ROOT, 'next-app');
const API_DIR = path.join(NEXT_APP_DIR, 'src', 'app', 'api');

const EXPECTED_CRONS: Array<{ path: string; schedule: string }> = [
  { path: '/api/internal/jobs/daily-scan', schedule: '0 4 * * *' },
  { path: '/api/internal/jobs/expiry-scan', schedule: '15 4 * * *' },
  { path: '/api/internal/jobs/outstanding-balances', schedule: '0 13 * * *' },
  { path: '/api/internal/jobs/weekly-summary', schedule: '30 4 * * 1' },
  { path: '/api/internal/jobs/notification-cleanup', schedule: '0 21 * * 6' },
  { path: '/api/internal/jobs/daily-backup', schedule: '30 18 * * *' },
  { path: '/api/internal/jobs/weekly-backup', schedule: '45 18 * * 0' },
  { path: '/api/internal/jobs/backup-cleanup', schedule: '0 22 * * 6' },
];

function walkFiles(dir: string, predicate: (filePath: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const failures: string[] = [];
  const warnings: string[] = [];

  // 1. Lockfiles, root package.json engines & duplicate installation checks
  const rootPkgPath = path.join(WORKSPACE_ROOT, 'package.json');
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
    engines?: { node?: string };
    dependencies?: Record<string, string>;
  };
  if (rootPkg.engines?.node !== '22.x') {
    failures.push(`Root package.json engines.node must be "22.x" (found ${rootPkg.engines?.node})`);
  }
  if (!rootPkg.dependencies?.next) {
    failures.push('Root package.json must declare "next" dependency');
  }

  const rootBunLock = fs.existsSync(path.join(WORKSPACE_ROOT, 'bun.lock'));
  const conflictingLockfiles = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'].filter((f) =>
    fs.existsSync(path.join(WORKSPACE_ROOT, f))
  );
  const nextLockfiles = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock'].filter((f) =>
    fs.existsSync(path.join(NEXT_APP_DIR, f))
  );
  const duplicateNextNodeModules = fs.existsSync(path.join(NEXT_APP_DIR, 'node_modules'));
  const duplicateNextPackageJson = fs.existsSync(path.join(NEXT_APP_DIR, 'package.json'));

  if (!rootBunLock) failures.push('Missing root bun.lock');
  if (conflictingLockfiles.length > 0) {
    failures.push(`Conflicting root lockfiles found: ${conflictingLockfiles.join(', ')}`);
  }
  if (nextLockfiles.length > 0) {
    failures.push(`Unexpected lockfiles inside next-app/: ${nextLockfiles.join(', ')}`);
  }
  if (duplicateNextNodeModules) {
    failures.push('Duplicate next-app/node_modules directory found (must share root node_modules)');
  }
  if (duplicateNextPackageJson) {
    failures.push('Duplicate next-app/package.json found (single root package.json required)');
  }

  // 2. Root vercel.json verification (Root Directory = blank/repository root)
  const rootVercelJsonPath = path.join(WORKSPACE_ROOT, 'vercel.json');
  if (!fs.existsSync(rootVercelJsonPath)) {
    failures.push('Missing root /vercel.json');
  } else {
    const vercelConfig = JSON.parse(fs.readFileSync(rootVercelJsonPath, 'utf8')) as {
      framework?: string;
      installCommand?: string;
      buildCommand?: string;
      outputDirectory?: string;
      crons?: Array<{ path: string; schedule: string }>;
    };
    if (vercelConfig.framework !== 'nextjs') {
      failures.push(`Root vercel.json framework must be "nextjs" (found ${vercelConfig.framework})`);
    }
    if (vercelConfig.installCommand !== 'bun install --frozen-lockfile') {
      failures.push(
        `Root vercel.json installCommand must be "bun install --frozen-lockfile" (found ${vercelConfig.installCommand})`
      );
    }
    if (vercelConfig.buildCommand !== 'npm run build:next') {
      failures.push(
        `Root vercel.json buildCommand must be "npm run build:next" (found ${vercelConfig.buildCommand})`
      );
    }
    if (vercelConfig.outputDirectory !== 'next-app/.next') {
      failures.push(
        `Root vercel.json outputDirectory must be "next-app/.next" (found ${vercelConfig.outputDirectory})`
      );
    }
    if (
      vercelConfig.installCommand?.includes('..') ||
      vercelConfig.buildCommand?.includes('..')
    ) {
      failures.push('Root vercel.json commands must not use parent-directory (..) traversal');
    }

    const configuredCrons = vercelConfig.crons ?? [];
    for (const expected of EXPECTED_CRONS) {
      const match = configuredCrons.find((c) => c.path === expected.path);
      if (!match) {
        failures.push(`Missing Vercel cron entry for ${expected.path}`);
      } else if (match.schedule !== expected.schedule) {
        failures.push(
          `Cron schedule mismatch for ${expected.path}: expected "${expected.schedule}", got "${match.schedule}"`
        );
      }
    }
    if (configuredCrons.length !== EXPECTED_CRONS.length) {
      failures.push(
        `Unexpected cron count in root vercel.json: expected ${EXPECTED_CRONS.length}, got ${configuredCrons.length}`
      );
    }
  }

  // 3. next.config.ts outputFileTracingRoot, externalDir & R2 CSP check
  const nextConfigPath = path.join(NEXT_APP_DIR, 'next.config.ts');
  const nextConfigSrc = fs.readFileSync(nextConfigPath, 'utf8');
  if (!nextConfigSrc.includes('outputFileTracingRoot')) {
    failures.push('next-app/next.config.ts is missing outputFileTracingRoot');
  }
  if (!nextConfigSrc.includes('externalDir: true')) {
    failures.push('next-app/next.config.ts is missing experimental.externalDir: true');
  }
  if (!nextConfigSrc.includes('r2.cloudflarestorage.com')) {
    failures.push('next-app/next.config.ts CSP connect-src must permit Cloudflare R2 direct transfers');
  }

  // 4. All API route files must stay on Node.js runtime (zero Edge routes)
  const apiRoutes = walkFiles(API_DIR, (f) => f.endsWith(`${path.sep}route.ts`));
  const missingNodeRuntime: string[] = [];
  const edgeRoutes: string[] = [];
  const routesWithMaxDuration: Array<{ route: string; maxDuration: number }> = [];

  for (const routeFile of apiRoutes) {
    const content = fs.readFileSync(routeFile, 'utf8');
    const rel = path.relative(WORKSPACE_ROOT, routeFile);
    if (!/export\s+const\s+runtime\s*=\s*['"]nodejs['"]/.test(content)) {
      missingNodeRuntime.push(rel);
    }
    if (/export\s+const\s+runtime\s*=\s*['"]edge['"]/.test(content)) {
      edgeRoutes.push(rel);
    }
    const durMatch = content.match(/export\s+const\s+maxDuration\s*=\s*(\d+)/);
    if (durMatch) {
      routesWithMaxDuration.push({ route: rel, maxDuration: Number(durMatch[1]) });
    }
  }

  if (missingNodeRuntime.length > 0) {
    failures.push(`API routes missing runtime='nodejs': ${missingNodeRuntime.join(', ')}`);
  }
  if (edgeRoutes.length > 0) {
    failures.push(`Unsupported Edge runtime detected on: ${edgeRoutes.join(', ')}`);
  }

  // Direct R2 presigned upload routes must exist
  for (const relRoute of [
    'next-app/src/app/api/uploads/presign/route.ts',
    'next-app/src/app/api/uploads/complete/route.ts',
  ]) {
    if (!fs.existsSync(path.join(WORKSPACE_ROOT, relRoute))) {
      failures.push(`Missing direct-to-R2 upload route: ${relRoute}`);
    }
  }

  // 5. Cron endpoints must export both GET (Vercel Cron) and POST (manual/legacy)
  for (const cron of EXPECTED_CRONS) {
    const slug = cron.path.replace('/api/internal/jobs/', '');
    const cronRouteFile = path.join(API_DIR, 'internal', 'jobs', slug, 'route.ts');
    if (!fs.existsSync(cronRouteFile)) {
      failures.push(`Missing cron route file: ${cronRouteFile}`);
      continue;
    }
    const content = fs.readFileSync(cronRouteFile, 'utf8');
    if (!/export\s+async\s+function\s+GET\s*\(/.test(content)) {
      failures.push(`Cron route ${slug} missing GET handler required by Vercel Cron`);
    }
    if (!/export\s+async\s+function\s+POST\s*\(/.test(content)) {
      failures.push(`Cron route ${slug} missing POST handler`);
    }
  }

  // 6. Legacy Express/Vite retirement & Next.js shared module check
  const retiredLegacyPaths = [
    'server.ts',
    'vite.config.ts',
    'index.html',
    'src/main.tsx',
    'src/App.tsx',
    'src/server/app.ts',
    'src/server/auth-middleware.ts',
    'src/server/lib/auth/cookies.ts',
    'src/server/routes',
    'public',
  ];
  for (const rp of retiredLegacyPaths) {
    if (fs.existsSync(path.join(WORKSPACE_ROOT, rp))) {
      failures.push(`Retired Express/Vite artifact still present: ${rp}`);
    }
  }

  const requiredNextAndSharedPaths = [
    'next-app/src/app/layout.tsx',
    'next-app/src/app/page.tsx',
    'next-app/src/instrumentation.ts',
    'next-app/public/pwa-192x192.png',
    'src/pages',
    'src/components',
    'src/db',
    'src/server/services',
  ];
  for (const sp of requiredNextAndSharedPaths) {
    if (!fs.existsSync(path.join(WORKSPACE_ROOT, sp))) {
      failures.push(`Required Next.js or shared module missing: ${sp}`);
    }
  }

  // 7. Build output trace verification (if next-app/.next exists)
  const requiredServerFilesPath = path.join(NEXT_APP_DIR, '.next', 'required-server-files.json');
  let buildTraceChecked = false;
  let tracedLoginNftHasArgon2 = false;
  let tracedLoginNftHasLibsql = false;
  let tracedPresignNftExists = false;
  let tracedCronNftExists = false;
  let requiredAppDir: string | null = null;
  let requiredTracingRoot: string | null = null;

  if (fs.existsSync(requiredServerFilesPath)) {
    buildTraceChecked = true;
    const reqFiles = JSON.parse(fs.readFileSync(requiredServerFilesPath, 'utf8')) as {
      appDir?: string;
      config?: { outputFileTracingRoot?: string };
    };
    requiredAppDir = reqFiles.appDir ?? null;
    requiredTracingRoot = reqFiles.config?.outputFileTracingRoot ?? null;
    if (requiredTracingRoot !== WORKSPACE_ROOT) {
      failures.push(
        `outputFileTracingRoot mismatch in .next/required-server-files.json: expected ${WORKSPACE_ROOT}, got ${requiredTracingRoot}`
      );
    }

    const loginNftPath = path.join(
      NEXT_APP_DIR,
      '.next',
      'server',
      'app',
      'api',
      'auth',
      'login',
      'route.js.nft.json'
    );
    if (fs.existsSync(loginNftPath)) {
      const nft = JSON.parse(fs.readFileSync(loginNftPath, 'utf8')) as { files?: string[] };
      const files = nft.files ?? [];
      tracedLoginNftHasArgon2 = files.some((f) => f.includes('@node-rs/argon2'));
      tracedLoginNftHasLibsql = files.some((f) => f.includes('@libsql/client'));
      if (!tracedLoginNftHasArgon2) {
        failures.push('Login route NFT trace missing @node-rs/argon2 native dependency');
      }
      if (!tracedLoginNftHasLibsql) {
        failures.push('Login route NFT trace missing @libsql/client dependency');
      }
    } else {
      warnings.push('Login route .nft.json not found yet; run npm run build:next to verify trace');
    }

    tracedPresignNftExists = fs.existsSync(
      path.join(NEXT_APP_DIR, '.next', 'server', 'app', 'api', 'uploads', 'presign', 'route.js.nft.json')
    );
    tracedCronNftExists = fs.existsSync(
      path.join(
        NEXT_APP_DIR,
        '.next',
        'server',
        'app',
        'api',
        'internal',
        'jobs',
        'daily-scan',
        'route.js.nft.json'
      )
    );
  } else {
    warnings.push('next-app/.next/required-server-files.json not found; run npm run build:next first');
  }

  const report = {
    checkedAt: new Date().toISOString(),
    vercelRootDirectory: '(repository root / blank)',
    vercelConfigPath: 'vercel.json',
    installCommand: 'bun install --frozen-lockfile',
    buildCommand: 'npm run build:next',
    outputDirectory: 'next-app/.next',
    nodeVersion: rootPkg.engines?.node ?? null,
    lockfile: rootBunLock ? 'bun.lock (root)' : 'missing',
    totalApiRoutes: apiRoutes.length,
    allRoutesNodeRuntime: missingNodeRuntime.length === 0 && edgeRoutes.length === 0,
    targetedMaxDurationRoutesCount: routesWithMaxDuration.length,
    cronEndpointsVerified: EXPECTED_CRONS.length,
    expressViteRetired: retiredLegacyPaths.every((rp) => !fs.existsSync(path.join(WORKSPACE_ROOT, rp))),
    buildTraceChecked,
    requiredAppDir,
    requiredTracingRoot,
    tracedLoginNftHasArgon2,
    tracedLoginNftHasLibsql,
    tracedPresignNftExists,
    tracedCronNftExists,
    warnings,
    failures,
    readyForVercelBuild: failures.length === 0,
  };

  console.log(JSON.stringify(report, null, 2));
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main();
