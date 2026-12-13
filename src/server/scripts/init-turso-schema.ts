import 'dotenv/config';
import {
  closeTursoClient,
  configureTursoClientPragmas,
  getTursoClient,
  requireTursoConfig,
} from '../../db/turso.ts';
import {
  inspectTursoCompleteSchema,
  provisionCleanTursoDatabase,
} from '../../db/sqlite-init.ts';
import { runTursoSchemaMigrations } from '../../db/turso-migrations.ts';

/**
 * VelaCore — Explicit Turso Schema Initialization & Clean DB Provisioning CLI
 *
 * Modes:
 * - Default (`npm run turso:init-schema`):
 *     Acquires the schema migration lock and idempotently initializes foundation (4 tables)
 *     + business (48 tables) schema on `TURSO_DATABASE_URL` without touching existing data.
 * - Clean empty target check (`--clean`):
 *     Explicitly verifies target business tables contain zero rows before initializing
 *     (for provisioning a brand-new empty Turso database).
 * - Inspect only (`--inspect`):
 *     Read-only inspection of foundation + business tables, indexes, and `PRAGMA foreign_keys`.
 */
async function main() {
  const args = new Set(process.argv.slice(2));
  const cleanMode = args.has('--clean');
  const inspectOnly = args.has('--inspect');

  const config = requireTursoConfig();
  const client = getTursoClient();

  try {
    await configureTursoClientPragmas(client, config.mode);

    if (inspectOnly) {
      const inspection = await inspectTursoCompleteSchema(client);
      console.log(
        JSON.stringify(
          {
            mode: 'inspect',
            targetHost: config.targetHost,
            connectionMode: config.mode,
            ...inspection,
          },
          null,
          2
        )
      );
      if (!inspection.allReady) {
        process.exitCode = 1;
      }
      return;
    }

    if (cleanMode) {
      const confirmedCleanTarget =
        args.has('--confirm-clean-target') ||
        process.env.CONFIRM_CLEAN_TURSO_TARGET?.trim().toLowerCase() === 'true';

      if (!confirmedCleanTarget) {
        const preInspection = await inspectTursoCompleteSchema(client);
        console.error(
          JSON.stringify(
            {
              error: 'CONFIRMATION_REQUIRED',
              message:
                'Before initializing a clean Turso database (--clean), verify targetHost is your intended empty production database containing zero records to preserve, then re-run with `--clean --confirm-clean-target` (or CONFIRM_CLEAN_TURSO_TARGET=true).',
              targetHost: config.targetHost,
              connectionMode: config.mode,
              existingBusinessTablesCount: preInspection.existingBusinessTables.length,
              existingFoundationTablesCount: preInspection.existingFoundationTables.length,
            },
            null,
            2
          )
        );
        process.exitCode = 1;
        return;
      }

      const provisioned = await provisionCleanTursoDatabase(client, {
        requireNoBusinessData: true,
      });
      console.log(
        JSON.stringify(
          {
            mode: 'clean_provision',
            targetHost: config.targetHost,
            connectionMode: config.mode,
            ...provisioned.inspection,
          },
          null,
          2
        )
      );
      return;
    }

    const migration = await runTursoSchemaMigrations(client, {
      holderLabel: `cli:init-turso-schema:${process.pid}`,
    });
    console.log(
      JSON.stringify(
        {
          mode: 'idempotent_init',
          targetHost: config.targetHost,
          connectionMode: config.mode,
          applied: migration.applied,
          noop: migration.noop,
          schemaVersion: migration.schemaVersion,
          versionKey: migration.versionKey,
          readiness: migration.readiness,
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
  console.error('Turso schema initialization failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
