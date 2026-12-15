/**
 * `config/inspector.ts`, validated.
 *
 * The config file is plain data read from `.env` (so `node strut config:cache` can cache it).
 * Every value has a safe default, and the defaults are the cautious ones: **off**, refused in
 * production, 24 hours of entries, at most 10,000 rows. An unknown key or a wrong type stops the
 * boot with `inspector_invalid_config` naming the setting, because a typo such as `enabeld: false`
 * silently keeping a recorder on is exactly the mistake a debugging tool must not allow.
 *
 * @module
 */
import { InspectorError } from './errors.ts'
import { readTokenConfig, type ToolTokenConfig } from './token/config.ts'

/** The config key (`config('inspector')`). */
export const CONFIG_KEY = 'inspector'

/** The default URL prefix of the inspector API. */
export const DEFAULT_PATH = '/_strutvane/inspector'

/** The default path of the inspector's admin screen in `@strutvane/ui` (RFC-0016 §4.1). */
export const DEFAULT_UI_PATH = '/inspector'

/**
 * What can be recorded, one switch each.
 *
 * @example
 * const record: RecordSettings = { requests: true, queries: true, exceptions: true, jobs: true, notifications: true }
 */
export interface RecordSettings {
  readonly requests: boolean
  readonly queries: boolean
  readonly exceptions: boolean
  readonly jobs: boolean
  readonly notifications: boolean
}

/**
 * The resolved settings.
 *
 * @example
 * const settings = resolveSettings({ enabled: true })
 */
export interface InspectorSettings {
  /** Record and serve (`INSPECTOR_ENABLED`). Default `false`. */
  readonly enabled: boolean
  /** Allow `enabled` when `APP_ENV=production` (`INSPECTOR_ALLOW_PRODUCTION`). Default `false`. */
  readonly allowProduction: boolean
  /** URL prefix of the API. Default `/_strutvane/inspector`. */
  readonly path: string
  /**
   * Where `@strutvane/ui` shows the inspector screen (RFC-0016). Default `/inspector`. Change it
   * when the app has a page there (the boot then stops with `screen_path_conflict`). It must be
   * apart from `path`: the API answers everything under `path` before the UI could.
   */
  readonly uiPath: string
  /** Open on a loopback socket while `APP_ENV=local` and no gate is bound. Default `true`. */
  readonly local: boolean
  /**
   * Token access (RFC-0026): `environments` where `INSPECTOR_TOKEN` may open the API (default
   * `['local']`), and an optional `value` set in the config file itself (normally the token comes
   * from `.env` through `app.env()`, so `config:cache` never writes it to disk).
   */
  readonly token: ToolTokenConfig
  readonly record: RecordSettings
  /** Record requests no route matched that answered 404 (scans, typos). Default false. */
  readonly recordUnmatched: boolean
  /** Queries at least this slow (ms) are flagged `slow`. Default 100. */
  readonly slowQueryMs: number
  /** Request path prefixes never recorded (the inspector's own path is always skipped). */
  readonly ignorePaths: readonly string[]
  /** Extra request headers to keep (lowercase). Credential headers are refused regardless. */
  readonly headers: readonly string[]
  /** Extra sensitive key fragments (personal data such as `email`). */
  readonly redact: readonly string[]
  /** Hours entries are kept. Default 24. */
  readonly retentionHours: number
  /** Most entries kept (the newest win). Default 10,000. */
  readonly maxEntries: number
  /** Milliseconds between buffered writes. Default 1,000. */
  readonly flushMs: number
  /** Most entries waiting in memory; more are dropped and counted. Default 1,000. */
  readonly bufferLimit: number
  /** Least milliseconds between two prunes. Default 60,000. */
  readonly pruneEveryMs: number
}

const RECORD_KEYS = ['requests', 'queries', 'exceptions', 'jobs', 'notifications'] as const

const DEFAULTS: InspectorSettings = Object.freeze({
  enabled: false,
  allowProduction: false,
  path: DEFAULT_PATH,
  uiPath: DEFAULT_UI_PATH,
  local: true,
  token: Object.freeze({ value: undefined, environments: undefined }),
  record: Object.freeze({
    requests: true,
    queries: true,
    exceptions: true,
    jobs: true,
    notifications: true,
  }),
  recordUnmatched: false,
  slowQueryMs: 100,
  ignorePaths: Object.freeze([]),
  headers: Object.freeze([]),
  redact: Object.freeze([]),
  retentionHours: 24,
  maxEntries: 10_000,
  flushMs: 1_000,
  bufferLimit: 1_000,
  pruneEveryMs: 60_000,
})

/** Integer settings and their allowed range. */
const RANGES = {
  slowQueryMs: [0, 600_000],
  retentionHours: [1, 720],
  maxEntries: [100, 1_000_000],
  flushMs: [50, 60_000],
  bufferLimit: [10, 100_000],
  pruneEveryMs: [1_000, 86_400_000],
} as const satisfies Record<string, readonly [number, number]>

const KNOWN = new Set<string>([
  'enabled',
  'allowProduction',
  'path',
  'uiPath',
  'local',
  'token',
  'record',
  'recordUnmatched',
  'ignorePaths',
  'headers',
  'redact',
  ...Object.keys(RANGES),
])

const PATH = /^\/[A-Za-z0-9_\-/]{1,120}$/
const HEADER = /^[a-z0-9-]{1,64}$/
const KEY_FRAGMENT = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Validate `config('inspector')` (or `undefined` when the app has no config file: the
 * inspector stays off).
 *
 * @throws InspectorError `inspector_invalid_config` naming the first bad setting
 *
 * @example
 * resolveSettings({ enabled: true, retentionHours: 6 }).maxEntries // 10000
 */
export function resolveSettings(raw: unknown): InspectorSettings {
  if (raw === undefined || raw === null) return DEFAULTS
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('config/inspector.ts', 'an object')
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!KNOWN.has(key)) fail(key, `one of the documented settings (${[...KNOWN].join(', ')})`)
  }
  const path = input['path'] === undefined ? DEFAULTS.path : input['path']
  if (typeof path !== 'string' || !PATH.test(path) || path.endsWith('/') || path.includes('//'))
    fail('path', 'a path such as /_strutvane/inspector (letters, digits, _ - /; no trailing /)')
  const uiPath = input['uiPath'] === undefined ? DEFAULTS.uiPath : input['uiPath']
  if (
    typeof uiPath !== 'string' ||
    !PATH.test(uiPath) ||
    uiPath.endsWith('/') ||
    uiPath.includes('//')
  )
    fail('uiPath', 'a path such as /inspector (letters, digits, _ - /; no trailing /)')
  if (within(path, uiPath) || within(uiPath, path))
    fail('uiPath', `a path apart from path "${path}" (the API answers everything under it)`)
  const ranges = {} as Record<keyof typeof RANGES, number>
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    keyof typeof RANGES,
    readonly [number, number],
  ][]) {
    const value = input[key] ?? DEFAULTS[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      fail(key, `a whole number from ${min} to ${max}`)
    ranges[key] = value
  }
  return Object.freeze({
    enabled: bool(input, 'enabled', DEFAULTS.enabled),
    allowProduction: bool(input, 'allowProduction', DEFAULTS.allowProduction),
    path,
    uiPath,
    local: bool(input, 'local', DEFAULTS.local),
    token: Object.freeze(readTokenConfig(input['token'], fail)),
    record: record(input['record']),
    recordUnmatched: bool(input, 'recordUnmatched', DEFAULTS.recordUnmatched),
    ...ranges,
    ignorePaths: list(input, 'ignorePaths', (v) => PATH.test(v) || v === '/'),
    headers: list(input, 'headers', (v) => HEADER.test(v)),
    redact: list(input, 'redact', (v) => KEY_FRAGMENT.test(v)),
  })
}

function record(raw: unknown): RecordSettings {
  if (raw === undefined) return DEFAULTS.record
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    fail('record', `an object with ${RECORD_KEYS.join(', ')}`)
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!(RECORD_KEYS as readonly string[]).includes(key))
      fail(`record.${key}`, `one of ${RECORD_KEYS.join(', ')}`)
  }
  const out = {} as Record<(typeof RECORD_KEYS)[number], boolean>
  for (const key of RECORD_KEYS) out[key] = bool(input, key, DEFAULTS.record[key], 'record.')
  return Object.freeze(out)
}

function bool(
  input: Record<string, unknown>,
  key: string,
  fallback: boolean,
  prefix = '',
): boolean {
  const value = input[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') fail(`${prefix}${key}`, 'true or false')
  return value
}

function list(
  input: Record<string, unknown>,
  key: string,
  valid: (value: string) => boolean,
): readonly string[] {
  const value = input[key]
  if (value === undefined) return Object.freeze([])
  if (!Array.isArray(value) || value.length > 100) fail(key, 'a list of at most 100 strings')
  for (const item of value) {
    if (typeof item !== 'string' || !valid(item)) fail(key, 'a list of valid names (see the docs)')
  }
  return Object.freeze([...(value as string[])])
}

/** Is `inner` the path `outer` or below it (case-insensitive, as URL routing may be)? */
function within(outer: string, inner: string): boolean {
  const a = outer.toLowerCase()
  const b = inner.toLowerCase()
  return a === b || b.startsWith(`${a}/`)
}

function fail(setting: string, expected: string): never {
  throw new InspectorError(
    'inspector_invalid_config',
    `config/inspector.ts: "${setting.slice(0, 64)}" must be ${expected}.`,
  )
}
