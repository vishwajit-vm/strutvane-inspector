/**
 * Who may read the inspector. **Closed by default.**
 *
 * Entries describe every request, query and error of every tenant, so the rules are strict:
 *
 * 1. **Same origin only.** A request whose `Sec-Fetch-Site` is anything but `same-origin` or
 *    `none` (or absent, for non-browser clients) is refused in every mode, so a page on another
 *    site can't read entries through the visitor's browser, whatever the app's CORS settings.
 * 2. If the app bound a gate ({@link InspectorGate}), the gate decides. {@link permissionGate}
 *    is the usual one: a signed-in **platform** actor (no tenant) holding the exact
 *    `inspector.view` grant (wildcard grants don't count).
 * 3. With no gate, the inspector is closed, except in *local mode*, which needs all of:
 *    - `APP_ENV=local` and the `local` setting on;
 *    - no trusted proxies (`TRUST_PROXY` 0): with proxies trusted, the client address the
 *      framework reports comes from forwarding headers;
 *    - no forwarding headers on the request (`Forwarded`, `X-Forwarded-For`,
 *      `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP`, `Via`): a proxy or tunnel on the
 *      same machine connects from loopback on behalf of others;
 *    - a loopback client address and a loopback host name (`localhost`, `127.x.y.z`, `[::1]`),
 *      both in the request URL and in the **`Host` header** (a missing `Host` denies). The
 *      framework's server builds the request URL from its bind address or `APP_URL`, not from
 *      `Host`, so only the header shows the name the client asked for: a reverse proxy or tunnel
 *      on the same machine connects from loopback but forwards a public `Host`.
 *
 *    Local mode is for your own machine only: never turn it on behind a reverse proxy or tunnel.
 *    **No exception for Docker's gateway address**, although a published port reaches a container
 *    from there: whether the gateway stands for the developer's machine or for the whole network
 *    depends on the host-side port mapping, which the container can't see, and Docker Desktop,
 *    rootless Docker and Podman deliver network clients from that same address. Docker users bind
 *    a gate (the provider warns at boot when `STRUTVANE_IN_CONTAINER=1`).
 * 4. A gate that throws or returns anything but `true` denies (fail closed).
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import type { Actor, PermissionProvider } from '@strutvane/framework/contracts'

/** The permission {@link permissionGate} asks for by default. */
export const INSPECTOR_VIEW_PERMISSION = 'inspector.view'

/** Headers that show a request came through a proxy or tunnel. */
export const FORWARDING_HEADERS: readonly string[] = Object.freeze([
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'via',
])

/**
 * What a gate is told about the caller.
 *
 * @example
 * const context: InspectorAccessContext = { actor, ip: '10.0.0.5', permissions }
 */
export interface InspectorAccessContext {
  /** The actor `@strutvane/auth` (or the app) resolved; `null` when anonymous. */
  readonly actor: Actor | null
  /**
   * The client address the framework reports (`clientAddress`). This is the socket peer only
   * while no proxy is trusted; with `TRUST_PROXY` > 0 it is read from forwarding headers. Don't
   * base access on it alone.
   */
  readonly ip: string | undefined
  /** The app's permission provider, when one is bound. */
  readonly permissions: PermissionProvider | undefined
  /**
   * Aborted when the caller stops waiting (the request is gone, or the admin screen's 250 ms
   * check budget ran out). A gate that does I/O should pass it on, or stop when it is aborted.
   * Absent for callers that set no deadline.
   */
  readonly signal?: AbortSignal
}

/**
 * Decides whether a caller may read the inspector. Only `true` admits.
 *
 * @example
 * const gate: InspectorGate = ({ actor }) => actor?.id === 'ops-1'
 */
export type InspectorGate = (context: InspectorAccessContext) => boolean | Promise<boolean>

/**
 * Options for {@link permissionGate}.
 *
 * @example
 * permissionGate({ permission: 'debug.view' })
 */
export interface PermissionGateOptions {
  /** The permission to require. Default `inspector.view`. */
  readonly permission?: `${string}.${string}`
}

/**
 * The usual gate: a signed-in platform actor (tenant actors are refused, because entries cross
 * tenants) whom the app's `PermissionProvider` grants the permission **exactly**. Without a
 * permission provider nobody is admitted.
 *
 * **Why exact:** an administrator role often holds `*` (or `inspector.*`, `*.view`). Debug data
 * should be granted on purpose, so the gate also asks for permissions nobody can have been
 * granted by name (a random action on the resource, the action on a random resource, and a random
 * action on a random resource) and refuses when a wildcard reaches the permission. An actor that
 * holds `*` is admitted only when `*` does not reach the resource (the app lists it in
 * `wildcardExclude`), so the grant came by name (see `grantIsExact`).
 *
 * @example
 * app.container.value(InspectorGateToken, permissionGate())
 */
export function permissionGate(options: PermissionGateOptions = {}): InspectorGate {
  const permission = options.permission ?? INSPECTOR_VIEW_PERMISSION
  const dot = permission.indexOf('.')
  const resource = permission.slice(0, dot)
  const action = permission.slice(dot + 1)
  return async ({ actor, permissions, signal }) => {
    if (actor === null || permissions === undefined) return false
    if (actor.tenantId !== undefined) return false
    if ((await permissions.can(actor, permission)).allowed !== true) return false
    // The caller gave up (for example the screen check's budget ran out): skip the probes.
    if (signal?.aborted === true) return false
    const probe = `zprobe${randomBytes(8).toString('hex')}`
    const other = `zprobe${randomBytes(8).toString('hex')}`
    const [anyAction, anyResource, anything] = await Promise.all([
      permissions.can(actor, `${resource}.${probe}`),
      permissions.can(actor, `${probe}.${action}`),
      permissions.can(actor, `${probe}.${other}`),
    ])
    return grantIsExact(
      anyAction.allowed === true,
      anyResource.allowed === true,
      anything.allowed === true,
    )
  }
}

/**
 * Read the three probes of {@link permissionGate}, for an actor already allowed the permission
 * (`<resource>.<action>`):
 *
 * - `<resource>.<random>` allowed: a wildcard reaches the resource (`*`, `<resource>.*`). Refuse.
 * - `<random>.<action>` allowed but `<random>.<random>` refused: an action wildcard over every
 *   resource (`*.view`). Refuse.
 * - `<random>.<action>` and `<random>.<random>` both allowed, while `<resource>.<random>` is
 *   refused: the actor holds `*`, and `*` does not reach this resource, so the app keeps the
 *   resource out of wildcards (`@strutvane/auth`'s `wildcardExclude`, which keeps it out of every
 *   resource wildcard, `*.view` included). The permission was then granted by name. Admit. Before
 *   0.2.2 this case was refused, so a platform admin holding `*` could never be admitted, even
 *   with `inspector.view` granted by name and `inspector` excluded from wildcards (inspector#19).
 * - Neither allowed: no wildcard is involved. Admit.
 */
function grantIsExact(anyAction: boolean, anyResource: boolean, anything: boolean): boolean {
  if (anyAction) return false
  if (anyResource && !anything) return false
  return true
}

/**
 * Is `ip` a loopback address (`127.0.0.0/8`, `::1`, or IPv4-mapped `::ffff:127.x.y.z`)?
 *
 * @example
 * isLoopback('127.0.0.1') // true
 * isLoopback('10.0.0.1') // false
 */
export function isLoopback(ip: string | undefined): boolean {
  if (ip === undefined) return false
  const address = ip.trim().toLowerCase()
  if (address === '::1' || address === '0:0:0:0:0:0:0:1') return true
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address
  const parts = v4.split('.')
  if (parts.length !== 4) return false
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false
  return parts[0] === '127'
}

/**
 * Is `host` (a URL host name, without port) a loopback name: `localhost`, `*.localhost`,
 * `127.x.y.z` or `[::1]`?
 *
 * @example
 * isLoopbackHost('localhost') // true
 * isLoopbackHost('shop.example.com') // false
 */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  if (name === '[::1]') return true
  return isLoopback(name)
}

/**
 * Did a browser send this request from another origin? (`Sec-Fetch-Site` present and not
 * `same-origin` or `none`.)
 *
 * @example
 * isCrossOrigin(new Request('http://localhost/', { headers: { 'sec-fetch-site': 'cross-site' } })) // true
 */
export function isCrossOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site === null) return false
  const value = site.trim().toLowerCase()
  return value !== 'same-origin' && value !== 'none'
}

/**
 * The host name of a `Host` header value, lowercase, without the port (`Localhost:3000` →
 * `localhost`, `[::1]:3000` → `[::1]`), or `undefined` when the header is missing or is not a
 * plain authority (userinfo, a path, spaces, garbage).
 *
 * @example
 * hostHeaderName('127.0.0.1:3000') // '127.0.0.1'
 * hostHeaderName(null) // undefined
 */
export function hostHeaderName(value: string | null): string | undefined {
  if (value === null) return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 255 || /[\s/\\?#@]/.test(trimmed)) return undefined
  if (!URL.canParse(`http://${trimmed}`)) return undefined
  return new URL(`http://${trimmed}`).hostname.toLowerCase().replace(/\.$/, '')
}

/**
 * Is the request's `Host` header a loopback name (`localhost`, `*.localhost`, `127.x.y.z`,
 * `[::1]`, with or without a port)? A missing or malformed header is not (fail closed).
 *
 * @example
 * hasLoopbackHostHeader(new Request('http://127.0.0.1:3000/', { headers: { host: 'localhost:3000' } })) // true
 */
export function hasLoopbackHostHeader(request: Request): boolean {
  const name = hostHeaderName(request.headers.get('host'))
  return name !== undefined && isLoopbackHost(name)
}

/**
 * Does the request carry any {@link FORWARDING_HEADERS}?
 *
 * @example
 * isForwarded(new Request('http://localhost/', { headers: { via: '1.1 proxy' } })) // true
 */
export function isForwarded(request: Request): boolean {
  return FORWARDING_HEADERS.some((name) => request.headers.has(name))
}

/**
 * Apply the rules in the module docs.
 *
 * @example
 * if (!(await admits({ gate, local: true, environment: 'local', trustedProxies: 0, request, context }))) return undefined
 */
export async function admits(options: {
  readonly gate: InspectorGate | undefined
  readonly local: boolean
  readonly environment: string
  /** How many proxies the app trusts (`TRUST_PROXY`); anything but 0 closes local mode. */
  readonly trustedProxies: number
  readonly request: Request
  readonly context: InspectorAccessContext
}): Promise<boolean> {
  if (isCrossOrigin(options.request)) return false
  if (options.gate === undefined) {
    return (
      options.local &&
      options.environment.trim().toLowerCase() === 'local' &&
      options.trustedProxies === 0 &&
      !isForwarded(options.request) &&
      isLoopback(options.context.ip) &&
      isLoopbackHost(new URL(options.request.url).hostname) &&
      hasLoopbackHostHeader(options.request)
    )
  }
  try {
    return (await options.gate(options.context)) === true
  } catch {
    return false
  }
}

/**
 * Read the app's trusted-proxy count from `config('app.trustProxy')` and `TRUST_PROXY`. Anything
 * that isn't a clean 0 (a positive number, a non-number) counts as "proxies trusted", so local
 * mode closes (fail closed).
 *
 * @example
 * trustedProxyCount(1, undefined) // 1
 * trustedProxyCount(undefined, 'abc') // 1
 */
export function trustedProxyCount(configured: unknown, env: string | undefined): number {
  const read = (value: unknown): number => {
    if (value === undefined || value === null || value === '' || value === false) return 0
    const n = typeof value === 'number' ? value : Number(String(value).trim())
    return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : 1
  }
  return Math.max(read(configured), read(env))
}
