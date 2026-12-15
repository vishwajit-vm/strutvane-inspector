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
import { inspectorMessage } from './messages.ts'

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
  | 'inspector_rate_limited'
  | 'inspector_csrf_failed'
  | 'inspector_unsupported_media_type'
  | 'inspector_payload_too_large'

/** One catalog entry: the HTTP status, the title and how to fix it. */
export interface InspectorProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/** The HTTP status of each code. */
const STATUS: Readonly<Record<InspectorErrorCode, number>> = Object.freeze({
  inspector_invalid_config: 500,
  inspector_invalid_query: 400,
  inspector_not_found: 404,
  inspector_method_not_allowed: 405,
  inspector_unavailable: 503,
  inspector_internal_error: 500,
  inspector_rate_limited: 429,
  inspector_csrf_failed: 403,
  inspector_unsupported_media_type: 415,
  inspector_payload_too_large: 413,
})

/**
 * The HTTP status, title and fix for each code. The texts come from the message catalog
 * (`inspector.problem.<code>.title` / `.hint`, `src/messages.ts`), so there is one place to
 * reword or translate them.
 *
 * @example
 * PROBLEMS.inspector_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<InspectorErrorCode, InspectorProblem>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(STATUS) as InspectorErrorCode[]).map((code) => [
      code,
      Object.freeze({
        status: STATUS[code],
        title: inspectorMessage(`inspector.problem.${code}.title`),
        hint: inspectorMessage(`inspector.problem.${code}.hint`),
      }),
    ]),
  ) as Record<InspectorErrorCode, InspectorProblem>,
)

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
