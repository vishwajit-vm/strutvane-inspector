/**
 * The inspector's error codes and its error class.
 *
 * Every problem the inspector answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code` and a hint that says how to fix it, so a client never has to parse an
 * English message. Messages here are fixed strings or built from our own validated values: they
 * never echo raw request input, SQL or stack traces.
 *
 * @module
 */

/**
 * The stable problem codes.
 *
 * @example
 * const code: InspectorErrorCode = 'inspector_invalid_query'
 */
export type InspectorErrorCode =
  | 'inspector_invalid_config'
  | 'inspector_invalid_query'
  | 'inspector_not_found'
  | 'inspector_method_not_allowed'
  | 'inspector_unavailable'
  | 'inspector_internal_error'

/** One catalog entry: the HTTP status, the title and how to fix it. */
export interface InspectorProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/**
 * The catalog: the HTTP status, title and fix for each code.
 *
 * @example
 * PROBLEMS.inspector_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<InspectorErrorCode, InspectorProblem>> = Object.freeze({
  inspector_invalid_config: {
    status: 500,
    title: 'The inspector is misconfigured',
    hint: 'Fix the setting named in the message in config/inspector.ts.',
  },
  inspector_invalid_query: {
    status: 400,
    title: 'Invalid query parameter',
    hint: 'Use only type, status, request_id, cursor and limit, with the documented values.',
  },
  inspector_not_found: {
    status: 404,
    title: 'Not found',
    hint: 'The entry does not exist (any more): entries are pruned after retentionHours.',
  },
  inspector_method_not_allowed: {
    status: 405,
    title: 'Method not allowed',
    hint: 'The inspector API is read-only: use GET.',
  },
  inspector_unavailable: {
    status: 503,
    title: 'Inspector data is not available',
    hint: 'Run node strut migrate to create the inspector_entries table.',
  },
  inspector_internal_error: {
    status: 500,
    title: 'The inspector failed',
    hint: 'The app log has the details (module inspector).',
  },
})

/**
 * An error the inspector raises on purpose: a code, a fixed message and a hint.
 *
 * @example
 * throw new InspectorError('inspector_invalid_query', 'limit must be 1 to 100')
 */
export class InspectorError extends Error {
  /** The stable, lowercase code. */
  readonly code: InspectorErrorCode
  /** How to fix it. */
  readonly hint: string
  /** The HTTP status this error answers with. */
  readonly status: number

  constructor(code: InspectorErrorCode, message?: string, hint?: string) {
    const known = PROBLEMS[code]
    super(message ?? known.title)
    this.name = 'InspectorError'
    this.code = code
    this.hint = hint ?? known.hint
    this.status = known.status
  }
}

/**
 * Is `value` an {@link InspectorError}?
 *
 * @example
 * if (isInspectorError(error)) return problemFrom(error)
 */
export function isInspectorError(value: unknown): value is InspectorError {
  return value instanceof InspectorError
}
