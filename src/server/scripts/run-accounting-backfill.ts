import 'dotenv/config';
import { closeTursoClient, ensureTursoCompleteSchemaReady } from '../../db/turso.ts';
import { executeControlledAccountingBackfill } from '../services/accounting.service.ts';

function parseArgs(argv: string[]) {
  let dryRun = false;
  let json = false;
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    if (arg === '--json') json = true;
  }
  return { dryRun, json };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    await ensureTursoCompleteSchemaReady();
    const result = await executeControlledAccountingBackfill({
      triggeredBy: 'cli',
      actor: null,
      dryRun: args.dryRun,
    });

    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (!result.ok) {
      console.error(`Backfill skipped (${result.code}): ${result.error}`);
      process.exitCode = 1;
    } else {
      console.log('\n=== VelaCore Controlled Accounting Backfill Report ===');
      console.log(`Mode                    : ${result.dryRun ? 'DRY RUN (no writes)' : 'LIVE BACKFILL'}`);
      console.log(`Duration                : ${result.durationMs} ms`);
      console.log(`Missing Postings Before : ${result.missingPostingsBefore}`);
      console.log(`Created Journal Entries : ${result.createdEntries}`);
      console.log(`Missing Postings After  : ${result.missingPostingsAfter}`);
      console.log(`Ledger Overall Status   : ${result.health.overallStatus}`);
    }

    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(
      'Accounting backfill CLI failed:',
      err instanceof Error ? err.message : 'Unknown error'
    );
    process.exitCode = 1;
  } finally {
    await closeTursoClient();
  }
}

void main();
