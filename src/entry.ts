/**
 * The shape of one recorded entry.
 *
 * @module
 */

/** The kinds of entries 0.1 records. */
export const ENTRY_TYPES = ['request', 'query', 'exception', 'job', 'notification'] as const

/**
 * One kind of entry.
 *
 * @example
 * const type: EntryType = 'query'
 */
export type EntryType = (typeof ENTRY_TYPES)[number]

/**
 * Is `value` an {@link EntryType}?
 *
 * @example
 * isEntryType('query') // true
 */
export function isEntryType(value: unknown): value is EntryType {
  return typeof value === 'string' && (ENTRY_TYPES as readonly string[]).includes(value)
}

/**
 * An entry before it is stored. `content` is already redacted (watchers redact before they
 * record, never later).
 *
 * @example
 * const entry: NewEntry = { type: 'query', summary: 'select * from posts', content: { sql: '…' } }
 */
export interface NewEntry {
  readonly type: EntryType
  /** The request this happened in (the framework's request id), when there was one. */
  readonly requestId?: string | undefined
  /** A short filterable status: an HTTP status, `slow`, `failed`, a job event… */
  readonly status?: string | undefined
  readonly durationMs?: number | undefined
  /** One line for lists (cut to 255 characters when stored). */
  readonly summary: string
  /** Redacted, JSON-safe detail. */
  readonly content: Readonly<Record<string, unknown>>
}

/**
 * A stored entry, as the API returns it.
 *
 * @example
 * const entry: Entry = { id: '0193…', type: 'query', requestId: null, status: null, durationMs: 3, summary: '…', content: {}, createdAt: 1764410400000 }
 */
export interface Entry {
  /** A UUIDv7: time-ordered, so it doubles as the page cursor. */
  readonly id: string
  readonly type: EntryType
  readonly requestId: string | null
  readonly status: string | null
  readonly durationMs: number | null
  readonly summary: string
  readonly content: Readonly<Record<string, unknown>>
  /** Epoch milliseconds (the app clock). */
  readonly createdAt: number
}
