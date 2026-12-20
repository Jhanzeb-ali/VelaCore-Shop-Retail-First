import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import {
  SQLITE_BUSINESS_DDL_STATEMENTS,
  SQLITE_EXPECTED_BUSINESS_INDEXES,
} from '../../db/sqlite-ddl.ts';
import {
  SQLITE_BUSINESS_TABLE_NAMES,
  sqliteBusinessRelations,
  sqliteBusinessTables,
} from '../../db/sqlite-schema.ts';
import { TURSO_FOUNDATION_TABLES } from '../../db/turso-schema.ts';

async function main() {
  const prev = await generateSQLiteDrizzleJson({});
  const curr = await generateSQLiteDrizzleJson(sqliteBusinessTables);
  const expectedRaw = await generateSQLiteMigration(prev, curr);
  const expectedIdempotent = expectedRaw.map((stmt) =>
    stmt
      .trim()
      .replace(/^CREATE TABLE `/, 'CREATE TABLE IF NOT EXISTS `')
      .replace(/^CREATE UNIQUE INDEX `/, 'CREATE UNIQUE INDEX IF NOT EXISTS `')
      .replace(/^CREATE INDEX `/, 'CREATE INDEX IF NOT EXISTS `')
  );

  const mismatches: string[] = [];
  const expectedBusinessTableCount = 51;
  if (SQLITE_BUSINESS_TABLE_NAMES.length !== expectedBusinessTableCount) {
    mismatches.push(
      `Expected ${expectedBusinessTableCount} business tables, found ${SQLITE_BUSINESS_TABLE_NAMES.length}`
    );
  }
  if (Object.keys(sqliteBusinessRelations).length !== 24) {
    mismatches.push(`Expected 24 relation sets, found ${Object.keys(sqliteBusinessRelations).length}`);
  }
  if (SQLITE_BUSINESS_DDL_STATEMENTS.length !== expectedIdempotent.length) {
    mismatches.push(
      `DDL statement count mismatch: static=${SQLITE_BUSINESS_DDL_STATEMENTS.length}, generated=${expectedIdempotent.length}`
    );
  } else {
    for (let i = 0; i < expectedIdempotent.length; i++) {
      if (SQLITE_BUSINESS_DDL_STATEMENTS[i] !== expectedIdempotent[i]) {
        mismatches.push(`DDL mismatch at statement #${i}`);
      }
    }
  }

  let totalColumns = 0;
  let totalForeignKeys = 0;
  let totalIndexesAndUniques = 0;
  for (const tbl of Object.values(sqliteBusinessTables)) {
    const cfg = getTableConfig(tbl);
    totalColumns += cfg.columns.length;
    totalForeignKeys += cfg.foreignKeys.length;
    totalIndexesAndUniques +=
      cfg.indexes.length +
      cfg.uniqueConstraints.length +
      cfg.columns.filter((c) => c.isUnique).length;
  }
  if (totalIndexesAndUniques !== SQLITE_EXPECTED_BUSINESS_INDEXES.length) {
    mismatches.push(
      `Index count mismatch: schema=${totalIndexesAndUniques}, expectedList=${SQLITE_EXPECTED_BUSINESS_INDEXES.length}`
    );
  }

  const passed = mismatches.length === 0;
  console.log(
    JSON.stringify(
      {
        passed,
        databaseEngine: 'Turso (libSQL)',
        foundationTableCount: TURSO_FOUNDATION_TABLES.length,
        businessTableCount: SQLITE_BUSINESS_TABLE_NAMES.length,
        relationsCount: Object.keys(sqliteBusinessRelations).length,
        totalColumns,
        totalForeignKeys,
        totalIndexes: totalIndexesAndUniques,
        ddlStatementCount: SQLITE_BUSINESS_DDL_STATEMENTS.length,
        mismatchCount: mismatches.length,
        mismatches,
      },
      null,
      2
    )
  );

  if (!passed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Turso schema verification failed:', err);
  process.exit(1);
});
