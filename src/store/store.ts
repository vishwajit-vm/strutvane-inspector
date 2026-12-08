/**
 * Where entries are kept: the app's database, table `inspector_entries`.
 *
 * Every statement is parameterised (the framework's `sql` tag); filters come from the validated
 * query parser (`src/http/query.ts`), never from raw input. Reads page by `id` (UUIDv7, so time
 * order) with a cursor, never by OFFSET, so a page costs the same however much is stored.
 *
 * @module
 */
import { type Connection, type SqlFragment, sql } from '@strutvane/framework/database'
import { type Entry, type EntryType, isEntryType } from '../entry.ts'
import { ENTRIES_TABLE, MAX_SUMMARY } from './tables.ts'

/**
 * Largest `content` stored per entry, in bytes of JSON: below MySQL's 65,535-byte `TEXT` (the
 * migration's `t.text()`), whatever the engine.
 */
export const MAX_CONTENT_BYTES: number = 60_000

/**
 * The content budget per entry type, in bytes of JSON. Requests and the other high-volume types
 * get small budgets, so a flood of them can't fill the table with large rows; exceptions keep room
 * for a stack.
 */
export const CONTENT_BUDGET: Readonly<Record<EntryType, number>> = Object.freeze({
  request: 4_096,
  query: 4_096,
  job: 2_048,
  notification: 4_096,
  exception: MAX_CONTENT_BYTES,
})

/**
 * One row to insert (the recorder assigns `id` and `createdAt`).
 *
 * @example
 * const row: EntryRow = { id, type: 'query', requestId: null, status: null, durationMs: 2, summary: 'select 1', content: {}, createdAt: Date.now() }
 */
export type EntryRow = Entry

/**
 * A validated list query.
 *
 * @example
 * const query: ListQuery = { type: 'query', limit: 50 }
 */
export interface ListQuery {
  readonly type?: EntryType | undefined
  readonly status?: string | undefined
  readonly requestId?: string | undefined
  /** Return entries older than this id. */
  readonly cursor?: string | undefined
  /** 1 to 100. */
  readonly limit: number
}

/**
 * One page of entries, newest first.
 *
 * @example
 * const page: EntryPage = { data: [], nextCursor: null }
 */
export interface EntryPage {
  readonly data: readonly Entry[]
  /** Pass as `cursor` for the next (older) page; `null` on the last page. */
  readonly nextCursor: string | null
}

/**
 * How pruning is bounded.
 *
 * @example
 * await store.prune({ before: now - 24 * 3_600_000, keep: 10_000 })
 */
export interface PruneBounds {
  /** Delete entries created before this epoch-ms time. */
  readonly before: number
  /** Then keep at most this many (the newest). */
  readonly keep: number
}

/**
 * The storage the recorder and the API use.
 *
 * @example
 * const store: EntryStore = new DatabaseEntryStore(() => connection)
 */
export interface EntryStore {
  insert(rows: readonly EntryRow[]): Promise<void>
  list(query: ListQuery): Promise<EntryPage>
  find(id: string): Promise<Entry | undefined>
  /** Returns how many rows were deleted. */
  prune(bounds: PruneBounds): Promise<number>
}

/**
 * {@link EntryStore} over a framework `Connection`.
 *
 * @example
 * const store = new DatabaseEntryStore(() => app.make(DatabaseConnectionToken))
 */
export class DatabaseEntryStore implements EntryStore {
  readonly #connection: () => Connection

  constructor(connection: () => Connection) {
    this.#connection = connection
  }

  async insert(rows: readonly EntryRow[]): Promise<void> {
    if (rows.length === 0) return
    const values = sql.join(
      rows.map(
        (row) =>
          sql`(${row['id']}, ${row['type']}, ${row.requestId === null ? null : row.requestId.slice(0, 64)}, ${row['status'] === null ? null : row['status'].slice(0, 32)}, ${row.durationMs}, ${cut(row['summary'], MAX_SUMMARY)}, ${serializeContent(row['content'], CONTENT_BUDGET[row['type']])}, ${row.createdAt})`,
      ),
      ', ',
    )
    await this.#connection().run(
      sql`INSERT INTO ${sql.id(ENTRIES_TABLE)} (id, type, request_id, status, duration_ms, summary, content, created_at) VALUES ${values}`,
    )
  }

  async list(query: ListQuery): Promise<EntryPage> {
    const where: SqlFragment[] = []
    if (query.type !== undefined) where.push(sql`type = ${query.type}`)
    if (query.status !== undefined) where.push(sql`status = ${query.status}`)
    if (query.requestId !== undefined) where.push(sql`request_id = ${query.requestId}`)
    if (query.cursor !== undefined) where.push(sql`id < ${query.cursor}`)
    const filter = where.length === 0 ? sql`` : sql`WHERE ${sql.join(where, ' AND ')}`
    const result = await this.#connection().run(
      sql`SELECT id, type, request_id, status, duration_ms, summary, content, created_at FROM ${sql.id(ENTRIES_TABLE)} ${filter} ORDER BY id DESC LIMIT ${query.limit + 1}`,
    )
    const rows = result.rows.slice(0, query.limit).map(toEntry)
    const last = rows.at(-1)
    return {
      data: rows,
      nextCursor: result.rows.length > query.limit && last !== undefined ? last.id : null,
    }
  }

  async find(id: string): Promise<Entry | undefined> {
    const result = await this.#connection().run(
      sql`SELECT id, type, request_id, status, duration_ms, summary, content, created_at FROM ${sql.id(ENTRIES_TABLE)} WHERE id = ${id}`,
    )
    const row = result.rows[0]
    return row === undefined ? undefined : toEntry(row)
  }

  async prune(bounds: PruneBounds): Promise<number> {
    const connection = this.#connection()
    const old = await connection.run(
      sql`DELETE FROM ${sql.id(ENTRIES_TABLE)} WHERE created_at < ${bounds.before}`,
    )
    let deleted = old.rowsAffected
    // The newest `keep` rows survive: find the first id past them and delete it and everything
    // older. Two statements instead of a DELETE … LIMIT, which not every engine supports.
    const boundary = await connection.run(
      sql`SELECT id FROM ${sql.id(ENTRIES_TABLE)} ORDER BY id DESC LIMIT 1 OFFSET ${bounds.keep}`,
    )
    const id = boundary.rows[0]?.['id']
    if (typeof id === 'string') {
      const extra = await connection.run(
        sql`DELETE FROM ${sql.id(ENTRIES_TABLE)} WHERE id <= ${id}`,
      )
      deleted += extra.rowsAffected
    }
    return deleted
  }
}

/**
 * The stored JSON for `content`: at most `maxBytes` (default {@link MAX_CONTENT_BYTES}); bigger
 * content is replaced by a marker (never cut mid-JSON, which would make the row unreadable).
 *
 * @example
 * serializeContent({ sql: 'select 1' }) // '{"sql":"select 1"}'
 */
export function serializeContent(
  content: Readonly<Record<string, unknown>>,
  maxBytes: number = MAX_CONTENT_BYTES,
): string {
  let text: string
  try {
    text = JSON.stringify(content)
  } catch {
    return JSON.stringify({ unserializable: true })
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  return bytes <= Math.min(maxBytes, MAX_CONTENT_BYTES)
    ? text
    : JSON.stringify({ truncated: true, bytes })
}

function toEntry(row: Readonly<Record<string, unknown>>): Entry {
  const type = row['type']
  return {
    id: String(row['id']),
    type: isEntryType(type) ? type : 'request',
    requestId: typeof row['request_id'] === 'string' ? row['request_id'] : null,
    status: typeof row['status'] === 'string' ? row['status'] : null,
    durationMs:
      row['duration_ms'] === null || row['duration_ms'] === undefined
        ? null
        : Number(row['duration_ms']),
    summary: String(row['summary'] ?? ''),
    content: parseContent(row['content']),
    createdAt: Number(row['created_at']),
  }
}

function parseContent(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    // A row edited by hand into invalid JSON: shown as empty, never thrown at the reader.
    return {}
  }
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}
