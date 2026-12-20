import 'dotenv/config';
import { runWithTursoExecution } from '../../db/runtime.ts';
import {
  closeTursoClient,
  configureTursoClientPragmas,
  getTursoClient,
  requireTursoConfig,
} from '../../db/turso.ts';
import {
  TursoMigrationLockError,
  checkTursoSchemaReadiness,
  runTursoSchemaMigrations,
} from '../../db/turso-migrations.ts';
import { ensureShopDefaults } from '../format.ts';
import { ensureAccountingDefaults } from '../services/accounting.service.ts';
import { ensureShopNotificationDefaults } from '../services/notification.service.ts';

/**
 * VelaCore Deployment-Time Turso Schema Migration CLI
 *
 * Modes:
 * - `npm run turso:migrate`
 *     Acquires a distributed lock lease in `distributed_lock_leases`, idempotently
 *     applies all pending versioned schema DDL (`CREATE ... IF NOT EXISTS`, non-destructive),
 *     verifies all 52 tables + 181 indexes + checksum, records version metadata in
 *     `migration_metadata`, and seeds baseline accounting/notification defaults once.
 * - `npm run turso:migrate:status` (`--status`)
 *     Read-only readiness check verifying expected schema version, tables, and indexes.
 *     Exits with code 1 if schema is incomplete or unverified.
 * - Flags:
 *     `--skip-defaults`  Skip seeding accounting/notification defaults
 *     `--no-wait`        Fail immediately if migration lock is held by another process
 *     `--force-ddl`      Re-execute idempotent DDL statements even if already verified
 */
async function main() {
  const args = new Set(process.argv.slice(2));
  const statusOnly = args.has('--status');
  const skipDefaults = args.has('--skip-defaults');
  const noWait = args.has('--no-wait');
  const forceDdl = args.has('--force-ddl');

  const config = requireTursoConfig();
  const client = getTursoClient();

  try {
    await configureTursoClientPragmas(client, config.mode);

    if (statusOnly) {
      const readiness = await checkTursoSchemaReadiness(client, {
        includeMissingDetails: true,
      });
      console.log(
        JSON.stringify(
          {
            mode: 'status',
            targetHost: config.targetHost,
            connectionMode: config.mode,
            ...readiness,
          },
          null,
          2
        )
      );
      if (!readiness.ready) {
        process.exitCode = 1;
      }
      return;
    }

    const migrationResult = await runTursoSchemaMigrations(client, {
      holderLabel: `cli:turso-migrate:${process.pid}`,
      waitForLockMs: noWait ? 0 : 15_000,
      forceReapplyDdl: forceDdl,
    });

    let defaultsSeeded = false;
    if (!skipDefaults) {
      await runWithTursoExecution({ client }, async () => {
        await ensureShopDefaults(1);
        await ensureAccountingDefaults();
        await ensureShopNotificationDefaults(undefined, 1);
      });
      defaultsSeeded = true;
    }

    console.log(
      JSON.stringify(
        {
          mode: 'migrate',
          targetHost: config.targetHost,
          connectionMode: config.mode,
          applied: migrationResult.applied,
          noop: migrationResult.noop,
          schemaVersion: migrationResult.schemaVersion,
          versionKey: migrationResult.versionKey,
          checksumSha256: migrationResult.checksumSha256,
          lockKey: migrationResult.lockKey,
          fencingToken: migrationResult.fencingToken,
          defaultsSeeded,
          readiness: migrationResult.readiness,
        },
        null,
        2
      )
    );
  } finally {
    await closeTursoClient();
  }
}

main().catch((err) => {
  if (err instanceof TursoMigrationLockError) {
    console.error(
      JSON.stringify(
        {
          error: err.code,
          lockKey: err.lockKey,
          expiresAt: err.expiresAt,
          message: err.message,
        },
        null,
        2
      )
    );
  } else {
    console.error(
      'Turso schema migration failed:',
      err instanceof Error ? err.message : err
    );
  }
  process.exit(1);
});
