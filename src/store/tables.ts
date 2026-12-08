/**
 * The inspector's one table, `inspector_entries`, created directly (tests, scripts). Apps get the
 * same table from the migration the installer writes (`src/install/stubs.ts`), through the schema
 * builder, so `migrate`, rollbacks and drift checks treat it like any other table.
 *
 * Times are epoch milliseconds (`BIGINT`), so pruning compares integers on every engine.
 *
 * @module
 */
import { type Connection, sql } from '@strutvane/framework/database'

/** The table name. Statements naming it are never recorded (no self-amplification). */
export const ENTRIES_TABLE = 'inspector_entries'

/** Longest summary stored, in characters (the column is `VARCHAR(255)`). */
export const MAX_SUMMARY = 255

/**
 * Create `inspector_entries` and its indexes if they are missing. Idempotent.
 *
 * @example
 * await createInspectorTables(connection)
 */
export async function createInspectorTables(connection: Connection): Promise<void> {
  const dialect = connection.grammar.dialect
  const big = dialect === 'sqlite' ? sql`INTEGER` : sql`BIGINT`
  const text = dialect === 'mysql' || dialect === 'mariadb' ? sql`MEDIUMTEXT` : sql`TEXT`
  await connection.run(sql`CREATE TABLE IF NOT EXISTS ${sql.id(ENTRIES_TABLE)} (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    type VARCHAR(16) NOT NULL,
    request_id VARCHAR(64) NULL,
    status VARCHAR(32) NULL,
    duration_ms ${big} NULL,
    summary VARCHAR(255) NOT NULL,
    content ${text} NOT NULL,
    created_at ${big} NOT NULL
  )`)
  await createIndex(connection, `${ENTRIES_TABLE}_created_at_index`, ['created_at'])
  await createIndex(connection, `${ENTRIES_TABLE}_type_id_index`, ['type', 'id'])
  await createIndex(connection, `${ENTRIES_TABLE}_request_id_index`, ['request_id'])
}

async function createIndex(
  connection: Connection,
  name: string,
  columns: readonly string[],
): Promise<void> {
  const list = sql.join(
    columns.map((column) => sql.id(column)),
    ', ',
  )
  const dialect = connection.grammar.dialect
  if (dialect === 'mysql' || dialect === 'mariadb') {
    // MySQL has no CREATE INDEX IF NOT EXISTS.
    const existing = await connection.run(
      sql`SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ${ENTRIES_TABLE} AND index_name = ${name}`,
    )
    if (Number(existing.rows[0]?.['n'] ?? 0) > 0) return
    await connection.run(sql`CREATE INDEX ${sql.id(name)} ON ${sql.id(ENTRIES_TABLE)} (${list})`)
    return
  }
  await connection.run(
    sql`CREATE INDEX IF NOT EXISTS ${sql.id(name)} ON ${sql.id(ENTRIES_TABLE)} (${list})`,
  )
}
