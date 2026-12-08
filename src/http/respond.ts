/**
 * Response helpers: every answer gets the same defensive headers and is `no-store` (entries are
 * debugging data: never cached by a browser or proxy), and problems follow RFC 9457 with the
 * inspector's stable codes.
 *
 * @module
 */
import { type InspectorError, type InspectorErrorCode, PROBLEMS } from '../errors.ts'

/** Headers on every answer. */
export const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
})

/**
 * A JSON answer (`application/problem+json` for errors).
 *
 * @example
 * json(200, { data: [] })
 */
export function json(
  status: number,
  value: unknown,
  extra: Readonly<Record<string, string>> = {},
): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json; charset=utf-8'
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': type, ...extra },
  })
}

/**
 * An RFC 9457 problem for a code (fixed title and hint; `detail` only from our own messages).
 *
 * @example
 * problem('inspector_not_found')
 */
export function problem(
  code: InspectorErrorCode,
  detail?: string,
  extra: Readonly<Record<string, string>> = {},
): Response {
  const known = PROBLEMS[code]
  return json(
    known.status,
    {
      type: 'about:blank',
      title: known.title,
      status: known.status,
      code,
      ...(detail === undefined ? {} : { detail }),
      hint: known.hint,
    },
    extra,
  )
}

/**
 * The problem for a thrown {@link InspectorError} (its own message and hint).
 *
 * @example
 * problemFrom(new InspectorError('inspector_invalid_query', 'limit must be 1 to 100'))
 */
export function problemFrom(error: InspectorError): Response {
  return json(error.status, {
    type: 'about:blank',
    title: PROBLEMS[error.code].title,
    status: error.status,
    code: error.code,
    detail: error.message,
    hint: error.hint,
  })
}
