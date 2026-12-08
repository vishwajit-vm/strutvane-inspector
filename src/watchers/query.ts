/**
 * Queries: each SQL statement, from the framework's `Connection.onQuery` (Laravel's `DB::listen`).
 *
 * Kept: the SQL text (parameterised by the framework, then pattern-redacted for literals such as
 * `password = 'x'` written by hand, and cut), duration, a `slow` flag, the number of bindings and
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
  const sqlText = context.redactor.text(event.sql.replace(/\s+/g, ' ').trim(), MAX_SQL)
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
