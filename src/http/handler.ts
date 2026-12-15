/**
 * The inspector's HTTP surface:
 *
 * | Method | Path | Answer |
 * |---|---|---|
 * | GET | `{path}/api/entries?type=&status=&request_id=&cursor=&limit=` | `{ data: Entry[], meta: { page: { size, hasMore, nextCursor? } }, next_cursor }`, newest first |
 * | GET | `{path}/api/entries/{id}` | `{ data: Entry }` |
 * | GET | `{path}/api/session` | `{ data: { mode, csrfToken } }`: how the caller was admitted, and the CSRF token for `logout` |
 * | GET | `{path}/login` | The token sign-in form (RFC-0026 §2), only where token access is possible |
 * | POST | `{path}/login` | `token=<INSPECTOR_TOKEN>` (form or JSON body) → session cookie, 303 to `{path}/api/entries` |
 * | POST | `{path}/logout` | Clears the session cookie (CSRF-checked) |
 *
 * Every request under `{path}` is checked by the access rules **first** (see
 * {@link InspectorHandler.serve}). A caller who is not admitted gets `undefined`: the provider then
 * lets the request through, so the app's own 404 answers and a hidden inspector can't be told from
 * a path that doesn't exist. That holds for a missing, wrong or expired token too. Admitted
 * callers get JSON or an RFC 9457 problem.
 *
 * The decision order (RFC-0026 §4), the first rule that applies decides:
 *
 * 1. a cross-site browser request (`Sec-Fetch-Site` not `same-origin`/`none`): refused;
 * 2. a bound gate (`InspectorGateToken`) is the only rule: a token is ignored while it is bound;
 * 3. local mode (`src/access.ts`);
 * 4. token access, when it is possible at all (`src/token-access.ts`): `Authorization: Bearer`
 *    or the `sv_inspector_session` cookie. A wrong bearer counts towards the failure limit
 *    (10 a minute per client address); over it, `429 inspector_rate_limited` before any compare;
 * 5. otherwise refused.
 *
 * The token is never read from the URL: `?token=` is ignored everywhere.
 *
 * Reads run inside `withoutRecording`, so browsing the inspector never records itself.
 *
 * @module
 */
import { createHmac, randomBytes } from 'node:crypto'
import type { Logger } from '@strutvane/framework/contracts'
import {
  admits,
  type InspectorAccessContext,
  type InspectorGate,
  isCrossOrigin,
} from '../access.ts'
import { isInspectorError } from '../errors.ts'
import { inspectorMessage } from '../messages.ts'
import { withoutRecording } from '../recorder.ts'
import type { InspectorSettings } from '../settings.ts'
import type { EntryStore } from '../store/store.ts'
import { readBearer } from '../token/bearer.ts'
import { compareSecret } from '../token/compare.ts'
import { clearSessionCookie, isHttps, readCookies, sessionCookie } from '../token/cookie.ts'
import { sameOrigin, signInHostAllowed } from '../token/host.ts'
import { SESSION_COOKIE, type TokenAccess } from '../token-access.ts'
import { loginPage } from './login-page.ts'
import { ENTRY_ID, parseListQuery } from './query.ts'
import { json, problem, problemFrom } from './respond.ts'

/** Largest sign-in body read (a token is 43 characters). */
const MAX_LOGIN_BODY = 4096

/**
 * What the handler needs.
 *
 * @example
 * createInspectorHandler({ settings, store: () => store, gate: () => undefined, environment: 'local', trustedProxies: 0, logger })
 */
export interface InspectorHandlerOptions {
  readonly settings: Pick<InspectorSettings, 'path' | 'local'>
  readonly store: () => EntryStore
  /** The app's gate, looked up per request (so a gate bound late is used). */
  readonly gate: () => InspectorGate | undefined
  readonly environment: string
  /** How many proxies the app trusts (TRUST_PROXY); local mode needs 0. */
  readonly trustedProxies: number
  readonly logger: Logger
  /** Token access, when it is possible in this app (RFC-0026). Absent: no token opens anything. */
  readonly token?: TokenAccess
  /** `APP_URL`, for the sign-in form's host rule and the same-origin check. */
  readonly appUrl?: string
  /** The clock, for session expiry. Default `Date.now`. */
  readonly now?: () => number
}

/** How an admitted caller got in. */
export type AccessMode = 'gate' | 'local' | 'bearer' | 'session'

/** The access decision for one request. */
type Decision =
  | { readonly kind: 'allow'; readonly mode: AccessMode; readonly session?: string }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'limited'; readonly retryAfter: number }

/**
 * The handler.
 *
 * @example
 * if (handler.matches(request)) return await handler.serve(request, context)
 */
export interface InspectorHandler {
  /** Is this request under the inspector's path? */
  matches(request: Request): boolean
  /** Answer it, or `undefined` when the caller may not see the inspector (hidden). */
  serve(request: Request, context: InspectorAccessContext): Promise<Response | undefined>
  /**
   * Would {@link serve} admit this caller by gate or local mode? The admin screen's `visible`
   * check uses it, so the screen is never shown when the API would refuse. Token sessions are not
   * counted here: their cookie is scoped to the API path and never reaches the screen's manifest
   * request (RFC-0026 §4).
   */
  admitted(request: Request, context: InspectorAccessContext): Promise<boolean>
}

/**
 * Create the handler (see the module docs).
 *
 * @example
 * const handler = createInspectorHandler(options)
 */
export function createInspectorHandler(options: InspectorHandlerOptions): InspectorHandler {
  const prefix = options.settings.path
  const entries = `${prefix}/api/entries`
  const log = options.logger.child({ module: 'inspector' })
  const now = options.now ?? Date.now
  const access = options.token
  // CSRF token for unsafe requests in gate and local mode (no tool cookie to derive one from):
  // random per process, readable only by an admitted caller through GET /api/session.
  const processCsrf = createHmac('sha256', randomBytes(32))
    .update('strutvane-inspector-csrf')
    .digest('base64url')

  const matches = (request: Request): boolean => {
    const path = new URL(request.url).pathname
    return path === prefix || path.startsWith(`${prefix}/`)
  }

  const admitted = (request: Request, context: InspectorAccessContext): Promise<boolean> =>
    admits({
      gate: options.gate(),
      local: options.settings.local,
      environment: options.environment,
      trustedProxies: options.trustedProxies,
      request,
      context,
    })

  /** The decision order in the module docs. */
  const decide = async (request: Request, context: InspectorAccessContext): Promise<Decision> => {
    if (isCrossOrigin(request)) return { kind: 'hidden' }
    if (options.gate() !== undefined || access === undefined) {
      // A bound gate is the only rule; without token access, gate or local mode decide alone.
      if (!(await admitted(request, context))) return { kind: 'hidden' }
      return { kind: 'allow', mode: options.gate() !== undefined ? 'gate' : 'local' }
    }
    if (await admitted(request, context)) return { kind: 'allow', mode: 'local' }
    const bearer = readBearer(request)
    if (bearer !== undefined) {
      const wait = access.limiter.blocked(context.ip)
      if (wait !== undefined) return { kind: 'limited', retryAfter: wait }
      if (compareSecret(bearer, access.token)) return { kind: 'allow', mode: 'bearer' }
      access.limiter.fail(context.ip)
      return { kind: 'hidden' }
    }
    // A stale cookie (expired, or signed with a rotated token) is not counted as a failure: a
    // screen polling with it must not lock its developer out.
    const at = now()
    for (const value of readCookies(request.headers.get('cookie'), SESSION_COOKIE)) {
      if (access.sessions.verify(value, at))
        return { kind: 'allow', mode: 'session', session: value }
    }
    return { kind: 'hidden' }
  }

  const limited = (retryAfter: number): Response =>
    problem('inspector_rate_limited', undefined, { 'retry-after': String(retryAfter) })

  /** May the sign-in form be offered to this request at all (RFC-0026 §2)? */
  const signInOffered = (request: Request): boolean =>
    access !== undefined &&
    options.gate() === undefined &&
    !isCrossOrigin(request) &&
    signInHostAllowed(request, options.appUrl)

  /** `GET|POST {path}/login`. Anywhere the form isn't offered, the app's 404. */
  const login = async (
    request: Request,
    context: InspectorAccessContext,
  ): Promise<Response | undefined> => {
    if (!signInOffered(request) || access === undefined) return undefined
    const secure = isHttps(request, options.appUrl)
    if (request.method === 'GET' || request.method === 'HEAD') {
      // A cookie that no longer verifies (rotation, expiry) is cleared here, where the developer
      // lands to sign in again.
      const stale = readCookies(request.headers.get('cookie'), SESSION_COOKIE).some(
        (value) => !access.sessions.verify(value, now()),
      )
      return loginPage(
        prefix,
        200,
        false,
        stale ? { 'set-cookie': clearSessionCookie(SESSION_COOKIE, prefix, secure) } : {},
      )
    }
    if (request.method !== 'POST')
      return problem('inspector_method_not_allowed', undefined, { allow: 'GET, HEAD, POST' })
    // Login CSRF: a page on another site must not sign the browser in.
    if (!sameOrigin(request, options.appUrl)) return problem('inspector_csrf_failed')
    const type = (request.headers.get('content-type') ?? '').toLowerCase()
    const form = type.startsWith('application/x-www-form-urlencoded')
    if (!form && !type.startsWith('application/json'))
      return problem('inspector_unsupported_media_type')
    const body = await readBody(request, MAX_LOGIN_BODY)
    if (body === undefined) return problem('inspector_payload_too_large')
    const given = tokenFromBody(body, form)
    // No token at all is not a guess: shown again, not counted.
    if (given === undefined) return loginPage(prefix, 400, true)
    const wait = access.limiter.blocked(context.ip)
    if (wait !== undefined) return limited(wait)
    if (!compareSecret(given, access.token)) {
      access.limiter.fail(context.ip)
      return loginPage(prefix, 401, true)
    }
    const value = access.sessions.issue(now())
    return new Response(null, {
      status: 303,
      headers: {
        location: entries,
        'cache-control': 'no-store',
        'set-cookie': sessionCookie(SESSION_COOKIE, value, prefix, secure),
      },
    })
  }

  /** The CSRF token an admitted caller must send on unsafe requests (none for a bearer). */
  const csrfFor = (decision: Decision & { kind: 'allow' }): string | null => {
    if (decision.mode === 'bearer') return null
    if (decision.mode === 'session' && decision.session !== undefined && access !== undefined)
      return access.sessions.csrf(decision.session)
    return processCsrf
  }

  /** `POST {path}/logout`: same-origin and CSRF-checked (RFC-0026 §5). */
  const logout = (request: Request, decision: Decision & { kind: 'allow' }): Response => {
    if (request.method !== 'POST')
      return problem('inspector_method_not_allowed', undefined, { allow: 'POST' })
    const expected = csrfFor(decision)
    if (expected !== null) {
      const given = request.headers.get('x-csrf-token')
      if (!sameOrigin(request, options.appUrl) || given === null || !compareSecret(given, expected))
        return problem('inspector_csrf_failed')
    }
    return new Response(null, {
      status: 204,
      headers: {
        'cache-control': 'no-store',
        'set-cookie': clearSessionCookie(SESSION_COOKIE, prefix, isHttps(request, options.appUrl)),
      },
    })
  }

  const serve = async (
    request: Request,
    context: InspectorAccessContext,
  ): Promise<Response | undefined> => {
    if (!matches(request)) return undefined
    const url = new URL(request.url)
    const sub = url.pathname.slice(prefix.length) || '/'
    if (sub === '/login') return login(request, context)
    const decision = await decide(request, context)
    if (decision.kind === 'hidden') return undefined
    if (decision.kind === 'limited') return limited(decision.retryAfter)
    if (sub === '/logout') return logout(request, decision)
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return problem('inspector_method_not_allowed', undefined, { allow: 'GET, HEAD' })
    try {
      if (sub === '/api/session')
        return json(200, { data: { mode: decision.mode, csrfToken: csrfFor(decision) } })
      if (url.pathname === entries) {
        const query = parseListQuery(url.searchParams)
        const page = await read(() => options.store().list(query))
        if (page instanceof Response) return page
        return json(200, {
          data: page.data,
          meta: {
            page: {
              size: query.limit,
              hasMore: page.nextCursor !== null,
              ...(page.nextCursor === null ? {} : { nextCursor: page.nextCursor }),
            },
          },
          next_cursor: page.nextCursor,
        })
      }
      if (url.pathname.startsWith(`${entries}/`)) {
        const id = url.pathname.slice(entries.length + 1)
        if (url.search !== '')
          return problem(
            'inspector_invalid_query',
            inspectorMessage('inspector.query.no_parameters'),
          )
        if (!ENTRY_ID.test(id)) return problem('inspector_not_found')
        const entry = await read(() => options.store().find(id))
        if (entry instanceof Response) return entry
        return entry === undefined ? problem('inspector_not_found') : json(200, { data: entry })
      }
      return problem('inspector_not_found', inspectorMessage('inspector.query.unknown_path'))
    } catch (error) {
      if (isInspectorError(error)) return problemFrom(error)
      log.error('inspector: request failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
      return problem('inspector_internal_error')
    }
  }

  /** Run a store read; a failing database answers 503 (most often: the migration wasn't run). */
  const read = async <T>(fn: () => Promise<T>): Promise<T | Response> => {
    try {
      return await withoutRecording(fn)
    } catch (error) {
      // Name only: database messages can quote data.
      log.warn('inspector: reading entries failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
      return problem('inspector_unavailable')
    }
  }

  return { matches, serve, admitted }
}

/** Read a request body up to `max` bytes, or `undefined` when it is larger. */
async function readBody(request: Request, max: number): Promise<string | undefined> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > max) return undefined
  if (request.body === null) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The token from a sign-in body: `token=…` (form) or `{"token":"…"}` (JSON). A malformed JSON
 * body is `undefined`, and its parse error is dropped on the spot: V8's `JSON.parse` messages
 * quote part of the input, which here is the token, so it must never reach a log, the exception
 * reporter or an entry.
 */
function tokenFromBody(body: string, form: boolean): string | undefined {
  let value: unknown
  if (form) value = new URLSearchParams(body).get('token')
  else {
    try {
      const parsed: unknown = JSON.parse(body)
      value =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? Reflect.get(parsed, 'token')
          : undefined
    } catch {
      return undefined
    }
  }
  return typeof value === 'string' && value !== '' ? value : undefined
}
