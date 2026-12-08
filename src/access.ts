/**
 * Who may read the inspector. **Closed by default.**
 *
 * Entries describe every request, query and error of every tenant, so the rules are strict:
 *
 * 1. If the app bound a gate ({@link InspectorGate}), the gate decides. {@link permissionGate}
 *    is the usual one: a signed-in **platform** actor (no tenant) whom the `PermissionProvider`
 *    grants `inspector.view`.
 * 2. With no gate, the inspector is closed, except in *local mode*: `APP_ENV=local`, the `local`
 *    setting on, the directly connected peer (the socket address the framework reports, never
 *    `X-Forwarded-For`) is a loopback address, **and** the request was addressed to a loopback
 *    host (`localhost`, `127.x.y.z`, `[::1]`). The second check keeps a reverse proxy or tunnel
 *    on the same machine (whose connections all come from loopback) from opening local mode to
 *    everyone it forwards for a public host name.
 * 3. A gate that throws or returns anything but `true` denies (fail closed).
 *
 * @module
 */
import type { Actor, PermissionProvider } from '@strutvane/framework/contracts'

/** The permission {@link permissionGate} asks for by default. */
export const INSPECTOR_VIEW_PERMISSION = 'inspector.view'

/**
 * What a gate is told about the caller.
 *
 * @example
 * const context: InspectorAccessContext = { actor, ip: '10.0.0.5', permissions }
 */
export interface InspectorAccessContext {
  /** The actor `@strutvane/auth` (or the app) resolved; `null` when anonymous. */
  readonly actor: Actor | null
  /** The socket peer address, when known (never from headers). */
  readonly ip: string | undefined
  /** The app's permission provider, when one is bound. */
  readonly permissions: PermissionProvider | undefined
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
 * tenants) whom the app's `PermissionProvider` grants `inspector.view`. Without a permission
 * provider nobody is admitted.
 *
 * @example
 * app.container.value(InspectorGateToken, permissionGate())
 */
export function permissionGate(options: PermissionGateOptions = {}): InspectorGate {
  const permission = options.permission ?? INSPECTOR_VIEW_PERMISSION
  return async ({ actor, permissions }) => {
    if (actor === null || permissions === undefined) return false
    if (actor.tenantId !== undefined) return false
    const decision = await permissions.can(actor, permission)
    return decision.allowed === true
  }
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
 * Apply the rules in the module docs.
 *
 * @example
 * if (!(await admits({ gate, local: true, environment: 'local', context, host: url.hostname }))) return undefined
 */
export async function admits(options: {
  readonly gate: InspectorGate | undefined
  readonly local: boolean
  readonly environment: string
  readonly context: InspectorAccessContext
  /** The request URL's host name (local mode needs a loopback host). */
  readonly host: string
}): Promise<boolean> {
  if (options.gate === undefined) {
    return (
      options.local &&
      options.environment.trim().toLowerCase() === 'local' &&
      isLoopback(options.context.ip) &&
      isLoopbackHost(options.host)
    )
  }
  try {
    return (await options.gate(options.context)) === true
  } catch {
    return false
  }
}
