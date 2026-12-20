import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { SQLITE_BUSINESS_DDL_STATEMENTS } from '../src/db/sqlite-ddl.ts';
import {
  SQLITE_BUSINESS_TABLE_NAMES,
  sqliteBusinessRelations,
  sqliteBusinessTables,
} from '../src/db/sqlite-schema.ts';

describe('Turso SQLite Business Schema & DDL Integrity', () => {
  it('verifies all 51 business tables, 24 relation sets, primary keys, foreign keys, and indexes', () => {
    const tableList = Object.values(sqliteBusinessTables);
    const relationCount = Object.keys(sqliteBusinessRelations).length;

    assert.equal(tableList.length, 51);
    assert.equal(SQLITE_BUSINESS_TABLE_NAMES.length, 51);
    assert.equal(relationCount, 24);

    let totalColumns = 0;
    let totalForeignKeys = 0;
    let totalIndexesAndUniques = 0;
    const byTable = new Map<
      string,
      {
        primaryKeyColumns: string[];
        autoIncrementPk: boolean;
      }
    >();

    for (const table of tableList) {
      const cfg = getTableConfig(table);
      totalColumns += cfg.columns.length;
      totalForeignKeys += cfg.foreignKeys.length;
      totalIndexesAndUniques +=
        cfg.indexes.length +
        cfg.uniqueConstraints.length +
        cfg.columns.filter((c) => c.isUnique).length;

      const pkCols =
        cfg.primaryKeys.length > 0
          ? cfg.primaryKeys[0].columns.map((c) => c.name)
          : cfg.columns.filter((c) => c.primary).map((c) => c.name);
      const autoIncrementPk = cfg.columns.some((c) => c.primary && (c as { autoIncrement?: boolean }).autoIncrement === true);

      byTable.set(cfg.name, {
        primaryKeyColumns: pkCols,
        autoIncrementPk,
      });
    }

    assert.equal(totalColumns, 802);
    assert.equal(totalForeignKeys, 137);
    assert.equal(totalIndexesAndUniques, 214);

    // Explicitly verify special non-autoincrement vs autoincrement primary keys
    assert.deepEqual(byTable.get('auth_rate_limits')?.primaryKeyColumns, ['key']);
    assert.equal(byTable.get('auth_rate_limits')?.autoIncrementPk, false);
    assert.equal(byTable.get('user_notification_preferences')?.autoIncrementPk, false);
    assert.equal(byTable.get('product_alert_states')?.autoIncrementPk, false);
    assert.equal(byTable.get('database_backup_blobs')?.autoIncrementPk, false);
    assert.equal(byTable.get('orders')?.autoIncrementPk, true);
  });

  it('keeps static SQLITE_BUSINESS_DDL_STATEMENTS 100% synchronized with src/db/sqlite-schema.ts', async () => {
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

    assert.equal(SQLITE_BUSINESS_DDL_STATEMENTS.length, expectedIdempotent.length);
    assert.deepEqual([...SQLITE_BUSINESS_DDL_STATEMENTS], expectedIdempotent);
  });
});
