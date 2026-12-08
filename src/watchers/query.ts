/**
 * Queries: each SQL statement, from the framework's `Connection.onQuery` (Laravel's `DB::listen`).
 *
 * Kept: the SQL text (parameterised by the framework; every quoted string literal written by hand
 * is replaced by `?`, then the text is pattern-redacted and cut), duration, a `slow` flag, the number of bindings and
 * the request id. **Bindings are never kept:** they are user data.
 *
 * @module
 */
import type { QueryEvent } from '@strutvane/framework/database'
import type { NewEntry } from '../entry.ts'
import type { Redactor } from '../redact.ts'
import { ENTRIES_TABLE } from '../store/tables.ts'

/** Longest SQL text kept, in characters. */
export const MAX_SQL = 2_000

/**
 * The entry for one statement, or `undefined` for the inspector's own statements (any SQL that
 * names `inspector_entries`: no self-amplification even outside `withoutRecording`).
 *
 * @example
 * const entry = queryEntry(event, { requestId: 'req-1', slowMs: 100, redactor })
 */
export function queryEntry(
  event: QueryEvent,
  context: {
    readonly requestId: string | undefined
    readonly slowMs: number
    readonly redactor: Redactor
  },
): NewEntry | undefined {
  if (event.sql.includes(ENTRIES_TABLE)) return undefined
  const sqlText = context.redactor.text(
    stripLiterals(event.sql).replace(/\s+/g, ' ').trim(),
    MAX_SQL,
  )
  const slow = event.durationMs >= context.slowMs
  return {
    type: 'query',
    requestId: context.requestId,
    ...(slow ? { status: 'slow' } : {}),
    durationMs: event.durationMs,
    summary: sqlText,
    content: {
      sql: sqlText,
      bindings: event.params.length,
      durationMs: event.durationMs,
      slow,
    },
  }
}

/**
 * Replace every quoted string literal (`'…'`, with `''` escapes; `E'…'` and `N'…'` prefixes
 * included) by `?`. Literals are data written into SQL by hand (`IDENTIFIED BY '…'`,
 * `PASSWORD '…'`), and no key name marks them. An unterminated literal hides the rest of the text.
 *
 * @example
 * stripLiterals("SELECT * FROM t WHERE a = 'x''y'") // 'SELECT * FROM t WHERE a = ?'
 */
export function stripLiterals(sqlText: string): string {
  return sqlText
    .replace(/(?<![A-Za-z0-9_])[EeNn]?'(?:[^']|'')*(?:'|$)/g, '?')
    .replace(/'(?:[^']|'')*(?:'|$)/g, '?')
}
