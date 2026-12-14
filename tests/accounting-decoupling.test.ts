import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  executeControlledAccountingBackfill,
  getAccountingBackfillMaintenanceStatus,
  runHistoricalAccountingBackfill,
} from '../src/server/services/accounting.service.ts';
import { TURSO_FOUNDATION_TABLES } from '../src/db/turso-schema.ts';

const ROOT = process.cwd();

describe('Startup Accounting Backfill Decoupling & Turso Boundaries', () => {
  it('next-app instrumentation does not execute runHistoricalAccountingBackfill unconditionally on normal startup', () => {
    const instrumentationSrc = fs.readFileSync(
      path.join(ROOT, 'next-app/src/instrumentation.ts'),
      'utf8'
    );

    assert.equal(
      instrumentationSrc.includes('runHistoricalAccountingBackfill'),
      false,
      'next-app/src/instrumentation.ts must NOT import or invoke runHistoricalAccountingBackfill on normal startup'
    );
    assert.equal(
      instrumentationSrc.includes('getTursoConfigStatus') &&
        instrumentationSrc.includes('verifyTursoStartupReadiness'),
      true,
      'next-app/src/instrumentation.ts should perform lightweight Turso configuration and startup readiness verification'
    );
    assert.equal(
      instrumentationSrc.includes('initializeTursoCompleteSchema') ||
        instrumentationSrc.includes('ensureTursoCompleteSchemaReady'),
      false,
      'next-app/src/instrumentation.ts must NOT run full DDL initialization on serverless cold starts'
    );
  });

  it('exposes explicit controlled maintenance backfill CLI, Owner Next.js API endpoints, and preserves Turso lock lease & double-entry idempotency', () => {
    assert.equal(typeof runHistoricalAccountingBackfill, 'function');
    assert.equal(typeof executeControlledAccountingBackfill, 'function');
    assert.equal(typeof getAccountingBackfillMaintenanceStatus, 'function');

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    assert.ok(
      pkg.scripts?.['maintenance:accounting-backfill'],
      'package.json must expose maintenance:accounting-backfill CLI script'
    );

    const cliPath = path.join(ROOT, 'src/server/scripts/run-accounting-backfill.ts');
    assert.equal(fs.existsSync(cliPath), true, 'Accounting backfill maintenance CLI script must exist');

    const backfillRouteSrc = fs.readFileSync(
      path.join(ROOT, 'next-app/src/app/api/accounting/maintenance/backfill/route.ts'),
      'utf8'
    );
    const statusRouteSrc = fs.readFileSync(
      path.join(ROOT, 'next-app/src/app/api/accounting/maintenance/status/route.ts'),
      'utf8'
    );
    const legacyAliasRouteSrc = fs.readFileSync(
      path.join(ROOT, 'next-app/src/app/api/accounting/backfill/route.ts'),
      'utf8'
    );

    for (const src of [backfillRouteSrc, statusRouteSrc, legacyAliasRouteSrc]) {
      assert.match(src, /ownerOnly:\s*true/);
      assert.match(src, /permission:\s*'accounting:manage'/);
    }
    assert.match(backfillRouteSrc, /executeControlledAccountingBackfill/);
    assert.match(statusRouteSrc, /getAccountingBackfillMaintenanceStatus/);
    assert.match(legacyAliasRouteSrc, /executeControlledAccountingBackfill/);

    // Verify historical backfill service uses Turso distributed lock leases and keeps audit/journal idempotency
    const accountingServiceSrc = fs.readFileSync(
      path.join(ROOT, 'src/server/services/accounting.service.ts'),
      'utf8'
    );
    assert.match(accountingServiceSrc, /withLockLease\(/);
    assert.match(accountingServiceSrc, /ACCOUNTING_RECONCILED_BACKFILL/);
    assert.match(accountingServiceSrc, /postJournalEntryInTx/);
  });

  it('keeps Turso foundation schema focused on core infrastructure tables and never leaks secrets to frontend', () => {
    assert.deepEqual([...TURSO_FOUNDATION_TABLES], [
      'sequence_counters',
      'distributed_lock_leases',
      'migration_metadata',
      'maintenance_job_runs',
    ]);

    const tursoSchemaSrc = fs.readFileSync(
      path.join(ROOT, 'src/db/turso-schema.ts'),
      'utf8'
    );
    const sqliteTableMatches = tursoSchemaSrc.match(/sqliteTable\(/g) || [];
    assert.equal(
      sqliteTableMatches.length,
      4,
      'turso-schema.ts must define ONLY the 4 foundation infrastructure tables'
    );

    // Ensure TURSO_AUTH_TOKEN is never referenced in frontend client code
    const frontendFiles = fs.readdirSync(path.join(ROOT, 'src/components/settings'));
    for (const file of frontendFiles) {
      const content = fs.readFileSync(path.join(ROOT, 'src/components/settings', file), 'utf8');
      assert.equal(
        content.includes('TURSO_AUTH_TOKEN') || content.includes('VITE_TURSO'),
        false,
        `Frontend file ${file} must never reference Turso secrets`
      );
    }
  });
});
