/**
 * The files the installer (`node strut add inspector`) writes into an app: `config/inspector.ts`
 * and the migration for `inspector_entries`. The app owns both afterwards (the Laravel way).
 *
 * The migration's file name carries a fixed timestamp, so installing twice (or in any order with
 * other packages) never creates a second copy: the installer only writes it when it is missing.
 *
 * @module
 */

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/inspector.ts'

/** The migration's file name (without folder). */
export const MIGRATION_FILE_NAME = '2026_12_08_000000_create_inspector_entries_table.ts'

/** Where the installer writes the migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source: plain data read from `.env`, so it can be cached with
 * `node strut config:cache`. The gate is code and lives in a provider (see the README).
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// The inspector (@strutvane/inspector): records requests, queries, exceptions, jobs and
// notifications while you develop. Every value has a safe default; delete what you don't change.
//
// It is OFF unless INSPECTOR_ENABLED=true, and it refuses to run with APP_ENV=production unless
// INSPECTOR_ALLOW_PRODUCTION=true as well. The API at /_strutvane/inspector/api/entries is CLOSED
// until your app grants access: bind a gate in a provider
// (app.container.value(InspectorGateToken, permissionGate())) and grant inspector.view by name
// (a role holding '*' also needs 'inspector' in wildcardExclude in config/auth.ts), or open it
// on your own machine with APP_ENV=local (loopback only).
//
// To record exceptions too, add the reporter in bootstrap/app.ts:
//   .withExceptions((exceptions) => { exceptions.report(inspectorReporter) })
import { defineConfig } from '@strutvane/framework'

export default defineConfig((env) => ({
  enabled: env.boolean('INSPECTOR_ENABLED', false),
  /** Allow it when APP_ENV=production. Keep this false unless you know why you need it. */
  allowProduction: env.boolean('INSPECTOR_ALLOW_PRODUCTION', false),
  path: '/_strutvane/inspector',
  /** Where @strutvane/ui shows the inspector screen (framework 0.5+). Move it if the app has a page there. */
  uiPath: '/inspector',
  /** Open on localhost, without a gate, while APP_ENV=local (never in production, never behind a proxy or tunnel). */
  local: true,
  record: { requests: true, queries: true, exceptions: true, jobs: true, notifications: true },
  /** Queries at least this slow (ms) are flagged "slow". */
  slowQueryMs: 100,
  /** Request path prefixes never recorded, e.g. ['/health']. */
  ignorePaths: [],
  /** More request headers to keep. Credential headers (authorization, cookie…) are never kept. */
  headers: [],
  /** More keys to hide (personal data). Secrets (password, token, …) are always hidden. */
  redact: ['email', 'phone'],
  /** Hours entries are kept, and the most entries kept (the newest win). */
  retentionHours: 24,
  maxEntries: 10000,
}))
`

/**
 * The migration's source (the same table as `createInspectorTables`, through the schema builder,
 * so `migrate`, rollbacks and drift checks treat it like any other table).
 *
 * The table is created `{ internal: true, global: true }`, as the framework creates its own
 * bookkeeping tables (cache, scheduler locks):
 *
 * - `internal`: `migrate` lists it under `internal` in `.strutvane/resources.json`, never as an app
 *   resource with an API, a screen or a sidebar entry (acceptance run 2026-12-12, J-11). The
 *   inspector serves its entries only through its own gated endpoints.
 * - `global`: in a teams app the ORM refuses every statement on a table that has neither the
 *   tenant column nor this flag (`tenant_scope_missing`). The inspector writes from inside team
 *   requests and prunes from a timer with no team, and its entries cover every tenant on purpose
 *   (only platform actors may read them), so it is shared bookkeeping, not tenant data. Without the
 *   flag a teams app recorded nothing and pruning failed every minute (inspector#19).
 *
 * @example
 * await fs.write(MIGRATION_PATH, MIGRATION_SOURCE)
 */
export const MIGRATION_SOURCE: string = `import { migration } from '@strutvane/framework/schema'

// The inspector's table (@strutvane/inspector): redacted entries for requests, queries,
// exceptions, jobs and notifications. Times are epoch milliseconds. The inspector prunes it itself
// (retentionHours and maxEntries in config/inspector.ts). Internal: no generated API, screen or
// sidebar entry; the inspector serves it through its own gated endpoints. Global: shared
// bookkeeping across every team (only platform actors may read it), so teams apps can use it.
export default migration({
  up(schema) {
    schema.create('inspector_entries', (t) => {
      t.string('id', 36).primary()
      t.string('type', 16)
      t.string('request_id', 64).nullable()
      t.string('status', 32).nullable()
      t.bigInteger('duration_ms').nullable()
      t.string('summary', 255)
      t.text('content')
      t.bigInteger('created_at')
      t.index(['created_at'])
      t.index(['type', 'id'])
      t.index(['request_id'])
    }, { internal: true, global: true })
  },
  down(schema) {
    schema.dropIfExists('inspector_entries')
  },
})
`
