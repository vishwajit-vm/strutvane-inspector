/**
 * Requests: what one HTTP request looked like, from the framework's `http.onRequest` and
 * `http.onResponse` hooks.
 *
 * Kept: method, the route template (or, for unmatched requests, the path with token-like
 * segments masked; never the query string as text), query parameters as a redacted object,
 * allow-listed request headers with redacted values (`Referer` and `Origin` reduced to their
 * origin), status, duration, actor id,
 * request id. **Not kept:** bodies (reading one in a hook would consume it before the app, and
 * bodies are where personal data lives), client IP addresses (personal data), credential headers
 * (refused even when an app lists them).
 *
 * @module
 */
import type { NewEntry } from '../entry.ts'
import type { Redactor } from '../redact.ts'
import { maskPath, originOf } from './url.ts'

/** Request headers kept by default (names, lowercase). */
export const DEFAULT_HEADERS: readonly string[] = Object.freeze([
  'accept',
  'accept-language',
  'content-type',
  'content-length',
  'host',
  'origin',
  'referer',
  'user-agent',
  'x-request-id',
])

/**
 * Headers never kept, whatever the app's `headers` setting says: they carry credentials or
 * session state.
 */
export const REFUSED_HEADERS: readonly string[] = Object.freeze([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-csrf-token',
  'x-xsrf-token',
  'x-api-key',
])

/**
 * The header allow-list for the app's extra `headers` setting (refused headers removed).
 *
 * @example
 * headerAllowList(['x-tenant']) // DEFAULT_HEADERS plus 'x-tenant'
 */
export function headerAllowList(extra: readonly string[]): ReadonlySet<string> {
  const names = new Set([...DEFAULT_HEADERS, ...extra.map((name) => name.toLowerCase())])
  for (const refused of REFUSED_HEADERS) names.delete(refused)
  return names
}

/**
 * What the provider knows about a finished request.
 *
 * @example
 * const seen: SeenRequest = { request, status: 200, durationMs: 12, route: '/posts/:id', requestId: 'req-1', actorId: 'u-1' }
 */
export interface SeenRequest {
  readonly request: Request
  readonly status: number
  readonly durationMs: number | undefined
  readonly route: string | undefined
  readonly requestId: string
  readonly actorId: string | undefined
}

/**
 * The entry for one request.
 *
 * @example
 * recorder.record(requestEntry(seen, redactor, headerAllowList([])))
 */
export function requestEntry(
  seen: SeenRequest,
  redactor: Redactor,
  headers: ReadonlySet<string>,
): NewEntry {
  const url = new URL(seen.request.url)
  // The route template when the router matched one; otherwise the path with token-like
  // segments masked (src/watchers/url.ts). The raw path is never stored.
  const path = seen.route ?? redactor.text(maskPath(url.pathname), 2_000)
  const query: Record<string, string | string[]> = {}
  for (const key of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(key)
    query[key] = all.length === 1 ? (all[0] ?? '') : all
  }
  const kept: Record<string, string> = {}
  seen.request.headers.forEach((value, name) => {
    if (!headers.has(name)) return
    if (name === 'referer' || name === 'origin') {
      // Only the origin: the previous page's path and query can carry the same opaque values.
      const origin = originOf(value)
      if (origin !== undefined) kept[name] = origin
      return
    }
    kept[name] = value
  })
  const method = seen.request.method.toUpperCase().slice(0, 16)
  return {
    type: 'request',
    requestId: seen.requestId,
    status: String(seen.status),
    durationMs: seen.durationMs,
    summary: `${method} ${path}`,
    content: {
      method,
      path,
      route: seen.route ?? null,
      query: redactor.value(query),
      headers: redactor.value(kept),
      status: seen.status,
      actorId: seen.actorId ?? null,
    },
  }
}
