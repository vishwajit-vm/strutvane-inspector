/**
 * Shared test setup: a memory logger, a stepping clock, real SQLite connections, and a real
 * booted Application with the inspector provider.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Application,
  DatabaseConnectionToken,
  defineConfig,
  type ExceptionsConfig,
} from '@strutvane/framework'
import type {
  Actor,
  LogFields,
  Logger,
  LogLevel,
  PermissionProvider,
} from '@strutvane/framework/contracts'
import {
  type Clock,
  ClockToken,
  LoggerToken,
  PermissionProviderToken,
} from '@strutvane/framework/core'
import {
  type Connection,
  Connection as SqlConnection,
  sqliteDriver,
} from '@strutvane/framework/database'
import { afterEach, expect } from 'vitest'
import type { InspectorGate } from '../../src/access.ts'
import type { Entry } from '../../src/entry.ts'
import {
  InspectorGateToken,
  InspectorRecorderToken,
  InspectorServiceProvider,
} from '../../src/provider.ts'
import { createInspectorTables } from '../../src/store/tables.ts'

/** A generated 32-byte key (never a fixed test value). */
export const APP_KEY: string = `base64:${randomBytes(32).toString('base64')}`

/** A logger that keeps every entry. */
export class MemoryLogger implements Logger {
  readonly entries: { level: LogLevel; message: string; fields: LogFields | undefined }[] = []
  trace(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'trace', message, fields })
  }
  debug(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'debug', message, fields })
  }
  info(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'info', message, fields })
  }
  warn(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'warn', message, fields })
  }
  error(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'error', message, fields })
  }
  fatal(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'fatal', message, fields })
  }
  child(): Logger {
    return this
  }
  isLevelEnabled(): boolean {
    return true
  }
  async flush(): Promise<void> {}
  /** Messages at one level. */
  messages(level: LogLevel): string[] {
    return this.entries.filter((e) => e.level === level).map((e) => e.message)
  }
}

/** A clock that only moves when told to. */
export class StepClock implements Clock {
  #now: number
  constructor(start: number = Date.UTC(2026, 11, 8, 10, 0, 0)) {
    this.#now = start
  }
  now(): number {
    return this.#now
  }
  advance(ms: number): void {
    this.#now += ms
  }
}

const temps: string[] = []
const cleanups: (() => Promise<void>)[] = []

/** A fresh temp folder, removed after the test. */
export function tempDir(prefix = 'inspector-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** A real in-memory SQLite connection, closed after the test. */
export function sqliteConnection(): Connection {
  const connection = new SqlConnection(sqliteDriver(':memory:'))
  cleanups.push(() => connection.close())
  return connection
}

/** Run `fn` after the current test. */
export function onCleanup(fn: () => Promise<void>): void {
  cleanups.push(fn)
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Tenant id (the framework requires UUIDs). */
export const TENANT_A = '01937e2a-0000-7000-8000-00000000000a'

/** Actors for the access matrix. */
export const ACTORS: {
  readonly operator: Actor
  readonly other: Actor
  readonly tenantAdmin: Actor
} = {
  operator: { id: 'ops-1', type: 'user', roles: ['admin'], attrs: {} },
  other: { id: 'ops-2', type: 'user', roles: ['support'], attrs: {} },
  tenantAdmin: { id: 'a-1', type: 'user', roles: ['admin'], tenantId: TENANT_A, attrs: {} },
}

/** A PermissionProvider granting each actor id exactly the listed permissions. */
export function permissionsFor(
  grants: Readonly<Record<string, readonly string[]>>,
): PermissionProvider {
  return {
    async can(actor, permission) {
      const allowed = actor !== null && (grants[actor.id] ?? []).includes(permission)
      return allowed
        ? { allowed: true, reason: 'allow:test' }
        : { allowed: false, reason: 'default-deny' }
    },
    async filterFor() {
      throw new Error('not used by the inspector')
    },
  }
}

/**
 * How {@link InspectorApp.call} is called. `host` is the `Host` header (default `localhost`;
 * `null` sends none). The request URL always uses {@link BIND_ORIGIN}, like the framework's
 * server, which builds it from its bind address, never from `Host`.
 */
export type CallInit = RequestInit & { actor?: Actor | null; ip?: string; host?: string | null }

/** The origin request URLs carry, as the framework's Node server builds them (bind address). */
export const BIND_ORIGIN = 'http://127.0.0.1:3000'

/** What {@link inspectorApp} returns. */
export interface InspectorApp {
  readonly app: Application
  readonly logger: MemoryLogger
  readonly clock: StepClock
  readonly connection: Connection
  /** Call the app as `actor` (default: anonymous) from `ip` (default loopback). */
  call(path: string, init?: CallInit): Promise<Response>
  /** Write the recorder's buffer now. */
  flush(): Promise<void>
  /** The API's list answer (as a loopback caller in local mode unless `init` says otherwise). */
  entries(query?: string, init?: CallInit): Promise<{ data: Entry[]; next_cursor: string | null }>
}

/** Options for {@link inspectorApp}. */
export interface InspectorAppOptions {
  /** `config/inspector.ts` (default `{ enabled: true }`); `null` for no config file at all. */
  readonly settings?: Readonly<Record<string, unknown>> | null
  readonly env?: Readonly<Record<string, string>>
  readonly gate?: InspectorGate
  readonly permissions?: PermissionProvider
  /** Bind a database connection (default true). */
  readonly database?: boolean
  /** Create the inspector table (default true). */
  readonly tables?: boolean
  /** Configure exceptions (`withExceptions`). */
  readonly exceptions?: (exceptions: ExceptionsConfig) => void
  /** The app's routes (withRouting). */
  readonly routing?: Parameters<ReturnType<typeof Application.configure>['withRouting']>[0]
}

/** A real Application with the inspector provider, booted (APP_ENV=local by default). */
export async function inspectorApp(options: InspectorAppOptions = {}): Promise<InspectorApp> {
  const basePath = tempDir('inspector-app-')
  mkdirSync(join(basePath, 'storage', 'framework'), { recursive: true })
  mkdirSync(join(basePath, 'storage', 'logs'), { recursive: true })
  const env = {
    APP_NAME: 'Inspector Test',
    APP_ENV: 'local',
    APP_DEBUG: 'false',
    APP_URL: 'http://localhost',
    APP_KEY,
    ...options.env,
  }
  const settings = options.settings === undefined ? { enabled: true } : options.settings
  let builder = Application.configure({ basePath, env })
    .withConfig({
      app: defineConfig((reader) => ({
        name: reader.string('APP_NAME', 'app'),
        env: reader.string('APP_ENV', 'production'),
        debug: reader.boolean('APP_DEBUG', false),
        url: reader.string('APP_URL', 'http://localhost'),
        key: reader.string('APP_KEY', ''),
      })),
      ...(settings === null ? {} : { inspector: defineConfig(() => settings) }),
    })
    .withProviders([InspectorServiceProvider])
  if (options.exceptions !== undefined) builder = builder.withExceptions(options.exceptions)
  if (options.routing !== undefined) builder = builder.withRouting(options.routing)
  const app = builder.create()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  const connection = sqliteConnection()
  app.container.value(LoggerToken, logger)
  app.container.value(ClockToken, clock)
  if (options.database !== false) app.container.value(DatabaseConnectionToken, connection)
  if (options.gate !== undefined) app.container.value(InspectorGateToken, options.gate)
  if (options.permissions !== undefined)
    app.container.value(PermissionProviderToken, options.permissions)
  if (options.tables !== false) await createInspectorTables(connection)
  await app.boot()
  cleanups.push(async () => {
    await app.shutdown()
  })
  const call: InspectorApp['call'] = (path, init = {}) => {
    const { actor = null, ip = '127.0.0.1', host = 'localhost', ...rest } = init
    const headers = new Headers(rest.headers)
    if (host === null) headers.delete('host')
    else headers.set('host', host)
    return app.handle(new Request(`${BIND_ORIGIN}${path}`, { ...rest, headers }), {
      ip,
      testing: { ...(actor === null ? {} : { actor }) },
    })
  }
  return {
    app,
    logger,
    clock,
    connection,
    call,
    async flush() {
      await app.make(InspectorRecorderToken).flush()
    },
    async entries(query = '', init = {}) {
      const response = await call(`/_strutvane/inspector/api/entries${query}`, init)
      expect(response.status).toBe(200)
      return (await response.json()) as {
        data: Entry[]
        next_cursor: string | null
      }
    },
  }
}

/** A response reduced to what doesn't change per request (request id, nonces left out). */
export async function comparable(response: Response): Promise<{
  status: number
  headers: readonly (readonly [string, string])[]
  body: unknown
}> {
  const text = await response.text()
  let body: unknown = text
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const { traceId: _trace, instance: _instance, ...rest } = parsed as Record<string, unknown>
      body = rest
    }
  } catch {
    // Not JSON: compared as text.
  }
  const headers = [...response.headers]
    .filter(([name]) => name !== 'x-request-id')
    .map(([name, value]) => [name, value.replace(/'nonce-[^']+'/g, "'nonce-*'")] as const)
  return { status: response.status, headers, body }
}

/** Assert that `path` answers exactly like a path the app doesn't have. */
export async function expectSameAsUnknownPath(
  fixture: InspectorApp,
  path: string,
  init: CallInit = {},
): Promise<void> {
  const answer = await comparable(await fixture.call(path, init))
  const unknown = await comparable(await fixture.call('/no-such-path-in-this-app', init))
  expect(answer).toEqual(unknown)
}
