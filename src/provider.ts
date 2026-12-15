/**
 * `@strutvane/inspector/provider`: wires the inspector into an app. The installer lists
 * {@link InspectorServiceProvider} in `bootstrap/providers.ts`.
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **Hooks** `http.onRequest` (handler `inspector.serve`, after `auth.identity`: notes when the
 *   request started and who made it, and answers the inspector API for admitted callers) and
 *   `http.onResponse` (`inspector.requests`: records the request).
 * - **`DatabaseConnectionToken`**: `onQuery` for queries, and the `inspector_entries` table.
 * - **`QueueManagerToken`**: `listen` for job events (RFC-0006 §12), when the app has a queue.
 * - **`EventBusToken`**: the `notification.sent` / `notification.failed` domain events.
 * - **`PermissionProviderToken`** (when bound) for {@link permissionGate}; **`LoggerToken`**,
 *   **`ClockToken`**.
 * - **`ScreenRegistryToken`** (framework 0.5, RFC-0016): the admin screen `@strutvane/ui` draws,
 *   registered in `boot()` only while the inspector is on (`src/screen.ts`), with the API's own
 *   access rule as its `visible` check. Its labels come from the `inspector.*` catalog, added in
 *   `register()` with `app.addMessages`.
 * - Exceptions arrive through {@link inspectorReporter}, which the app adds in `bootstrap/app.ts`.
 *
 * **It stays off** unless `config/inspector.ts` has `enabled: true` (`INSPECTOR_ENABLED=true`),
 * and **refuses production** without `allowProduction` (see `src/activation.ts`). **Access is
 * closed** until the app binds a gate (or uses local mode):
 *
 * ```ts
 * import { InspectorGateToken, permissionGate } from '@strutvane/inspector/provider'
 * app.container.value(InspectorGateToken, permissionGate())
 * ```
 *
 * Failure scenarios:
 * - **Invalid `config/inspector.ts`:** with `enabled: true` the boot fails naming the setting;
 *   otherwise the inspector stays off and boot logs a warning naming it.
 * - **Enabled outside local/development/testing/staging without the override:** stays off, one
 *   warning.
 * - **No database connection:** stays off, one warning (there is nowhere to keep entries).
 * - **Table missing** (migration not run): writes fail and warn at most once a minute; the API
 *   answers `503 inspector_unavailable`.
 * - **A watcher or the gate throws:** the request is unaffected (watchers swallow their errors;
 *   a failing gate denies).
 *
 * @module
 */
import { performance } from 'node:perf_hooks'
import { type Application, DatabaseConnectionToken, ServiceProvider } from '@strutvane/framework'
import {
  HTTP_HOOKS,
  type HttpRequestHookPayload,
  type HttpResponseHookPayload,
  type Logger,
} from '@strutvane/framework/contracts'
import {
  ClockToken,
  currentContext,
  EventBusToken,
  HooksToken,
  LoggerToken,
  PermissionProviderToken,
  ScreenRegistryToken,
  type Token,
  token,
} from '@strutvane/framework/core'
import { QueueManagerToken } from '@strutvane/framework/queue'
import { type InspectorGate, isLoopbackHost, trustedProxyCount } from './access.ts'
import { decideActivation } from './activation.ts'
import { isInspectorError } from './errors.ts'
import { createInspectorHandler, type InspectorHandler } from './http/handler.ts'
import { INSPECTOR_MESSAGES_EN } from './messages.ts'
import { Recorder } from './recorder.ts'
import { createRedactor, type Redactor } from './redact.ts'
import { INSPECTOR_PACKAGE, inspectorScreenRegistration } from './screen.ts'
import { CONFIG_KEY, type InspectorSettings, resolveSettings } from './settings.ts'
import { DatabaseEntryStore } from './store/store.ts'
import {
  resolveTokenAccess,
  TOKEN_ENV_KEY,
  type TokenAccess,
  type TokenOffReason,
} from './token-access.ts'
import { exceptionEntry, inspectorReporter, setExceptionSink } from './watchers/exception.ts'
import { jobEntry } from './watchers/job.ts'
import { NOTIFICATION_EVENTS, notificationEntry } from './watchers/notification.ts'
import { queryEntry } from './watchers/query.ts'
import { headerAllowList, requestEntry } from './watchers/request.ts'

export {
  INSPECTOR_VIEW_PERMISSION,
  type InspectorAccessContext,
  type InspectorGate,
  type PermissionGateOptions,
  permissionGate,
} from './access.ts'
export { inspectorReporter }

/**
 * The gate the app grants: bind it in a service provider to decide who may read the inspector.
 *
 * @example
 * app.container.value(InspectorGateToken, permissionGate())
 */
export const InspectorGateToken: Token<InspectorGate> = token<InspectorGate>(
  'strutvane.inspector.gate',
)

/**
 * The recorder this process runs (bound at boot when the inspector is on). Tests and scripts call
 * `flush()` on it to write buffered entries now.
 *
 * @example
 * await app.make(InspectorRecorderToken).flush()
 */
export const InspectorRecorderToken: Token<Recorder> = token<Recorder>(
  'strutvane.inspector.recorder',
)

/** Name of the `http.onRequest` handler, for other packages' ordering hints. */
export const HOOK_NAME = 'inspector.serve'

/** What the request hook notes for the response hook. */
interface Started {
  readonly at: number
  readonly actorId: string | undefined
}

/**
 * The service provider (see the module docs).
 *
 * @example
 * // bootstrap/providers.ts
 * const providers: readonly AnyProvider[] = [AppServiceProvider, InspectorServiceProvider]
 */
export class InspectorServiceProvider extends ServiceProvider {
  #settings: InspectorSettings | undefined
  #recorder: Recorder | undefined
  #handler: InspectorHandler | undefined
  #sink: Parameters<typeof setExceptionSink>[0]
  #configProblem: string | undefined
  readonly #stops: (() => void)[] = []

  /** The recorder this provider started, when the inspector is on. */
  get recorder(): Recorder | undefined {
    return this.#recorder
  }

  /** The API handler this provider mounted, when the inspector is on. */
  get handler(): InspectorHandler | undefined {
    return this.#handler
  }

  override register(app: Application): void {
    // The catalog is added whether or not the inspector runs: it only fills `inspector.*` keys.
    app.addMessages(INSPECTOR_MESSAGES_EN)
    const repository = app.configRepository
    const raw: unknown = repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined
    try {
      this.#settings = resolveSettings(raw)
    } catch (error) {
      // Enabled with a bad config: stop the boot naming the setting. Not enabled: a bad config
      // must not break an app that doesn't run the inspector; it stays off and boot warns.
      if (!isInspectorError(error) || explicitlyEnabled(raw)) throw error
      this.#configProblem = error.message
      this.#settings = resolveSettings(undefined)
    }
  }

  override boot(app: Application): void {
    const settings = this.#settings ?? resolveSettings(undefined)
    const container = app.container
    const logger = container.make(LoggerToken).child({ module: 'inspector' })
    if (this.#configProblem !== undefined) {
      logger.warn('inspector: not started, config/inspector.ts is invalid', {
        problem: this.#configProblem,
        hint: 'Fix the setting named in problem; the inspector stays off until then.',
      })
    }
    const activation = decideActivation(settings, app.environment)
    if (activation.reason === 'production_refused') {
      logger.warn('inspector: not started, APP_ENV is not a development environment', {
        hint: 'The inspector runs with APP_ENV local, development, testing or staging. To run it anywhere else (production), set INSPECTOR_ALLOW_PRODUCTION=true as well as INSPECTOR_ENABLED=true.',
      })
    }
    if (!activation.active) return
    if (activation.reason === 'production_allowed') {
      logger.warn('inspector: running in production (INSPECTOR_ALLOW_PRODUCTION=true)', {
        hint: 'Entries hold redacted request and query data; switch it off when you are done.',
      })
    }
    // A missing binding and a binding whose factory throws (no database configured) both mean
    // "nowhere to keep entries".
    const connection = container.has(DatabaseConnectionToken)
      ? optional(() => container.make(DatabaseConnectionToken))
      : undefined
    if (connection === undefined) {
      logger.warn('inspector: not started, the app has no database connection', {
        hint: 'Configure a database (config/database.ts) and run node strut migrate.',
      })
      return
    }
    const clock = container.make(ClockToken)
    // Token access (RFC-0026) is decided once: a short token set in config/inspector.ts stops the
    // boot here, a short one from .env is ignored with a warning (fail closed).
    const token = resolveTokenAccess(
      settings,
      app.environment,
      app.env(TOKEN_ENV_KEY),
      logger,
      () => clock.now(),
    )
    const appUrl = readAppUrl(app)
    warnIfLocalModeLooksProxied(app, settings, logger)
    explainDockerAccess(app, settings, logger, token, appUrl)
    const store = new DatabaseEntryStore(() => connection)
    const redactor = createRedactor({ extraKeys: settings.redact })
    // High-volume entries (requests, queries, jobs, notifications) get tight shape bounds, so a
    // flood of them stays small; exceptions keep the default bounds for their stacks.
    const compact = createRedactor({
      extraKeys: settings.redact,
      maxString: 256,
      maxItems: 20,
      maxDepth: 4,
      maxChars: 2_000,
    })
    const recorder = new Recorder({
      store,
      logger,
      now: () => clock.now(),
      flushMs: settings.flushMs,
      bufferLimit: settings.bufferLimit,
      retentionMs: settings.retentionHours * 3_600_000,
      maxEntries: settings.maxEntries,
      pruneEveryMs: settings.pruneEveryMs,
    })
    this.#recorder = recorder
    container.value(InspectorRecorderToken, recorder)
    recorder.start()

    const trustedProxies = trustedProxyCount(
      app.configRepository.has('app.trustProxy')
        ? app.configRepository.get('app.trustProxy')
        : undefined,
      app.env('TRUST_PROXY'),
    )
    const handler = createInspectorHandler({
      settings,
      store: () => store,
      gate: () =>
        container.has(InspectorGateToken) ? container.make(InspectorGateToken) : undefined,
      environment: app.environment,
      trustedProxies,
      logger,
      ...(token.access === undefined ? {} : { token: token.access }),
      ...(appUrl === undefined ? {} : { appUrl }),
      now: () => clock.now(),
    })
    this.#handler = handler
    this.#registerScreen(app, settings, handler, trustedProxies, logger)
    this.#watchRequests(app, settings, recorder, compact, handler)
    const safely = guarded(logger)
    if (settings.record.queries) {
      this.#stops.push(
        connection.onQuery((event) =>
          safely(() => {
            const entry = queryEntry(event, {
              requestId: currentContext()?.requestId,
              slowMs: settings.slowQueryMs,
              redactor: compact,
            })
            if (entry !== undefined) recorder.record(entry)
          }),
        ),
      )
    }
    if (settings.record.jobs) {
      const manager = optional(() => container.make(QueueManagerToken))
      if (manager !== undefined) {
        this.#stops.push(
          manager.listen((event) =>
            safely(() => {
              const entry = jobEntry(event, currentContext()?.requestId, compact)
              if (entry !== undefined) recorder.record(entry)
            }),
          ),
        )
      }
    }
    if (settings.record.notifications && container.has(EventBusToken)) {
      const bus = container.make(EventBusToken)
      for (const type of NOTIFICATION_EVENTS) {
        this.#stops.push(
          bus.on(type, (event) =>
            safely(() =>
              recorder.record(
                notificationEntry(type, event.payload, currentContext()?.requestId, compact),
              ),
            ),
          ),
        )
      }
    }
    if (settings.record.exceptions) {
      const sink: Parameters<typeof setExceptionSink>[0] = (error, info) =>
        recorder.record(exceptionEntry(error, info, redactor))
      this.#sink = sink
      setExceptionSink(sink)
    }
  }

  /**
   * Register the admin screen (RFC-0016 §4.1). Without a screen registry (a framework older than
   * 0.5, or a container without the v2 Application) there is nothing to register: the JSON API
   * works as before, and a debug line says why no screen appears.
   */
  #registerScreen(
    app: Application,
    settings: InspectorSettings,
    handler: InspectorHandler,
    trustedProxies: number,
    logger: Logger,
  ): void {
    const container = app.container
    if (!container.has(ScreenRegistryToken)) {
      logger.debug('inspector: no screen registry (framework older than 0.5); no admin screen', {
        hint: 'Upgrade @strutvane/framework to 0.5 or later to see the inspector in @strutvane/ui.',
      })
      return
    }
    container
      .make(ScreenRegistryToken)
      .for(INSPECTOR_PACKAGE)
      .add(
        inspectorScreenRegistration({
          settings,
          environment: app.environment,
          trustedProxies,
          handler,
          permissions: () =>
            container.has(PermissionProviderToken)
              ? container.make(PermissionProviderToken)
              : undefined,
        }),
      )
  }

  #watchRequests(
    app: Application,
    settings: InspectorSettings,
    recorder: Recorder,
    redactor: Redactor,
    handler: InspectorHandler,
  ): void {
    const container = app.container
    const hooks = container.make(HooksToken)
    const started = new WeakMap<Request, Started>()
    const headers = headerAllowList(settings.headers)
    const ignored = (request: Request): boolean => {
      if (handler.matches(request)) return true
      const path = new URL(request.url).pathname
      return settings.ignorePaths.some(
        (prefix) =>
          path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
      )
    }
    this.#stops.push(
      hooks.on(
        HTTP_HOOKS.request,
        async (payload, control) => {
          const p = payload as HttpRequestHookPayload
          if (settings.record.requests && !ignored(p.request))
            started.set(p.request, { at: performance.now(), actorId: p.actor?.id })
          if (!handler.matches(p.request)) return undefined
          // Resolved per request, so a PermissionProvider bound late (or rebound in tests) is used.
          const permissions = container.has(PermissionProviderToken)
            ? container.make(PermissionProviderToken)
            : undefined
          const response = await handler.serve(p.request, {
            actor: p.actor,
            ip: p.clientAddress,
            permissions,
            signal: p.request.signal,
          })
          // Hidden: don't answer and don't stop the chain, so the app's router gives its normal
          // 404, the same as for any path that doesn't exist.
          if (response === undefined) return undefined
          control.stop()
          const answered: HttpRequestHookPayload = { ...p, response }
          return answered
        },
        // failSoft: a failure here must never fail the app's request; an error before the gate
        // answered means no answer, so the app's 404 (fail closed).
        { name: HOOK_NAME, after: ['auth.identity'], failSoft: true },
      ),
    )
    if (!settings.record.requests) return
    const safely = guarded(container.make(LoggerToken).child({ module: 'inspector' }))
    this.#stops.push(
      hooks.on(
        HTTP_HOOKS.response,
        (payload) => {
          const p = payload as HttpResponseHookPayload
          safely(() => {
            if (ignored(p.request)) return
            // Requests no route matched that answered 404 (scans, typos) unless asked for.
            if (!settings.recordUnmatched && p.route === undefined && p.status === 404) return
            const start = started.get(p.request)
            recorder.record(
              requestEntry(
                {
                  request: p.request,
                  status: p.status,
                  durationMs: start === undefined ? undefined : performance.now() - start.at,
                  route: p.route,
                  requestId: p.requestId,
                  actorId: start?.actorId,
                },
                redactor,
                headers,
              ),
            )
          })
          return undefined
        },
        { name: 'inspector.requests', failSoft: true },
      ),
    )
  }

  override async shutdown(): Promise<void> {
    for (const stop of this.#stops.splice(0)) stop()
    if (this.#sink !== undefined) {
      // Only detach our own sink: a second app in the same process may have replaced it.
      setExceptionSink(undefined, this.#sink)
      this.#sink = undefined
    }
    await this.#recorder?.stop()
  }
}

export default InspectorServiceProvider

/** Run a watcher body; errors are logged (name only, at most once a minute) and swallowed. */
function guarded(logger: Logger): (fn: () => void) => void {
  let last = Number.NEGATIVE_INFINITY
  return (fn) => {
    try {
      fn()
    } catch (error) {
      const now = Date.now()
      if (now - last < 60_000) return
      last = now
      logger.warn('inspector: a watcher failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
    }
  }
}

/**
 * Local mode is for the developer's own machine. When it could apply (`local` on,
 * `APP_ENV=local`) but `APP_URL` names a host that isn't loopback, the app is probably reached
 * through a reverse proxy or tunnel: warn once at boot. Access stays decided per request (the
 * `Host` header must be loopback too), so this is advice, not the guard.
 */
function warnIfLocalModeLooksProxied(
  app: Application,
  settings: InspectorSettings,
  logger: Logger,
): void {
  if (!settings.local || app.environment.trim().toLowerCase() !== 'local') return
  const configured: unknown = app.configRepository.has('app.url')
    ? app.configRepository.get('app.url')
    : app.env('APP_URL')
  if (typeof configured !== 'string' || configured.trim() === '') return
  let host: string | undefined
  try {
    host = new URL(configured.trim()).hostname
  } catch {
    host = undefined
  }
  if (host !== undefined && isLoopbackHost(host)) return
  logger.warn('inspector: local mode is on, but APP_URL is not a loopback address', {
    hint: 'Local mode opens the inspector without signing in on your own machine only. Never use it behind a reverse proxy or tunnel: set local: false in config/inspector.ts and bind a gate (permissionGate()).',
  })
}

/** The variable the generated `docker/compose.yaml` sets in the app container. */
const IN_CONTAINER_ENV = 'STRUTVANE_IN_CONTAINER'

/** `APP_URL` from `config('app.url')` or the environment, when set. */
function readAppUrl(app: Application): string | undefined {
  const configured: unknown = app.configRepository.has('app.url')
    ? app.configRepository.get('app.url')
    : app.env('APP_URL')
  return typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : undefined
}

/**
 * In Docker mode (the generated `docker/compose.yaml` sets `STRUTVANE_IN_CONTAINER=1`), local
 * mode can't open from the developer's browser, and that is on purpose: say once at boot how to
 * get in, so the 404 isn't a mystery (RFC-0026 §7).
 *
 * **Why local mode stays closed in a container.** A published port reaches the app from the
 * container network's gateway address, not from loopback. Accepting the gateway would hinge on
 * how the port is published on the host, which the container can't see: with `127.0.0.1:3000:3000`
 * (what the generated compose file writes) only the developer's machine connects, but after a
 * one-word edit to `3000:3000`, Docker Desktop, rootless Docker and Podman deliver every
 * client on the network from the same gateway address (they don't keep the client's address),
 * and a `Host: localhost` header is the client's to choose. Local mode would then fail open. The
 * token (RFC-0026) and a gate fail closed whatever the port mapping, so the message points there.
 *
 * - Token access possible (a token, `APP_ENV` listed, no gate bound at boot): one `info` line
 *   with the sign-in address. The value is never printed.
 * - Otherwise: the warning, naming `node strut inspector:token` when the token is the missing
 *   piece.
 *
 * Skipped when a gate is already bound at boot (it decides instead). `local: false` silences the
 * warning.
 */
function explainDockerAccess(
  app: Application,
  settings: InspectorSettings,
  logger: Logger,
  token: { readonly access: TokenAccess | undefined; readonly off?: TokenOffReason },
  appUrl: string | undefined,
): void {
  if (app.environment.trim().toLowerCase() !== 'local') return
  if (app.env(IN_CONTAINER_ENV)?.trim() !== '1') return
  if (app.container.has(InspectorGateToken)) return
  if (token.access !== undefined) {
    const origin =
      appUrl !== undefined && URL.canParse(appUrl)
        ? new URL(appUrl).origin
        : 'http://localhost:<port>'
    logger.info(
      `inspector: open ${origin}${settings.path}/login and paste ${TOKEN_ENV_KEY} from .env`,
      {
        hint: 'Scripts send it as "Authorization: Bearer <token>". node strut inspector:token makes a new one.',
      },
    )
    return
  }
  if (!settings.local) return
  const tokenHint =
    token.off === 'environment'
      ? ` ${TOKEN_ENV_KEY} is set, but token.environments in config/inspector.ts does not list APP_ENV.`
      : ` Or set ${TOKEN_ENV_KEY} (node strut inspector:token writes one to .env) and sign in at ${settings.path}/login.`
  logger.warn(
    'inspector: local mode does not open from your browser while the app runs in Docker',
    {
      hint: `Docker delivers requests to a published port from its gateway address, not loopback, so local mode refuses them (the container cannot tell whether the port is published on 127.0.0.1 only or to your whole network). Bind a gate and sign in: app.container.value(InspectorGateToken, permissionGate()) in a provider, plus the inspector.view permission.${tokenHint} To silence this, set local: false in config/inspector.ts.`,
    },
  )
}

function explicitlyEnabled(raw: unknown): boolean {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>)['enabled'] === true
  )
}

function optional<T>(make: () => T): T | undefined {
  try {
    return make()
  } catch {
    return undefined
  }
}
