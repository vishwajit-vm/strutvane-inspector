/**
 * The inspector's admin screen (RFC-0016 §4.1) in the framework's real manifest
 * (`/.well-known/strutvane.json`, built by the framework per request and per actor):
 *
 * - the served entry is exactly the RFC's, with labels resolved from the `inspector.*` catalog;
 * - it is served exactly when the API admits the caller: local mode (guests from loopback), or
 *   the app's gate; never to tenant actors, actors without the grant, guests outside local mode,
 *   remote or proxied callers, or cross-site browsers (attack-style);
 * - it is registered in `boot()` only, and only while the inspector is on;
 * - `uiPath` moves it, and a page already at its path stops the boot;
 * - the list endpoint answers the framework's `ListResult` paging block.
 */
import { DatabaseConnectionToken } from '@strutvane/framework'
import {
  type Actor,
  MANIFEST_PATH,
  type PermissionProvider,
  type ResourceManifest,
  type ScreenText,
} from '@strutvane/framework/contracts'
import { ScreenRegistryToken } from '@strutvane/framework/core'
import { sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { permissionGate } from '../src/access.ts'
import { INSPECTOR_MESSAGES, INSPECTOR_MESSAGES_EN } from '../src/messages.ts'
import { InspectorServiceProvider } from '../src/provider.ts'
import {
  INSPECTOR_SCREEN_ID,
  inspectorScreen,
  inspectorScreenRegistration,
  localModePossible,
} from '../src/screen.ts'
import { resolveSettings } from '../src/settings.ts'
import {
  ACTORS,
  type CallInit,
  type InspectorApp,
  inspectorApp,
  permissionsFor,
} from './helpers/app.ts'

const API = '/_strutvane/inspector/api/entries'

/** The manifest as `init`'s caller gets it. */
async function manifest(fixture: InspectorApp, init: CallInit = {}): Promise<ResourceManifest> {
  const response = await fixture.call(MANIFEST_PATH, init)
  expect(response.status).toBe(200)
  return (await response.json()) as ResourceManifest
}

/** The screen ids in the manifest `init`'s caller gets. */
async function screenIds(fixture: InspectorApp, init: CallInit = {}): Promise<string[]> {
  return ((await manifest(fixture, init)).screens ?? []).map((screen) => screen.id)
}

/** Replace every `{ key }` label with its English catalog text: what the manifest serves. */
function served(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(served)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 1 && keys[0] === 'key' && typeof record['key'] === 'string') {
    const text = INSPECTOR_MESSAGES[record['key']]
    expect(text, `catalog text for ${record['key']}`).toBeDefined()
    return text
  }
  return Object.fromEntries(keys.map((key) => [key, served(record[key])]))
}

/** A gate-based app in APP_ENV=testing (the only environment where the test client acts as an actor). */
function gated(grants: Readonly<Record<string, readonly string[]>>): Promise<InspectorApp> {
  return inspectorApp({
    env: { APP_ENV: 'testing' },
    gate: permissionGate(),
    permissions: permissionsFor(grants),
  })
}

describe('the served screen (RFC-0016 §4.1)', () => {
  it('is the RFC entry, with every label from the inspector catalog, and no access rule', async () => {
    const fixture = await inspectorApp()
    const body = await manifest(fixture)
    expect(body.screensVersion).toBe(1)
    expect(body.screens).toHaveLength(1)
    const screen = body.screens?.[0]
    expect(screen).toEqual(served(inspectorScreen(resolveSettings({ enabled: true }))))
    expect(screen).toMatchObject({
      id: 'inspector',
      type: 'table-timeline',
      typeVersion: 1,
      path: '/inspector',
      title: 'Inspector',
      nav: { group: 'Developer', icon: 'activity', order: 10 },
      list: {
        endpoint: API,
        cursorParam: 'cursor',
        limitParam: 'limit',
        pageSize: { default: 50, max: 100 },
        order: 'newest-first',
      },
      rowKey: 'id',
      timeField: 'createdAt',
      detail: { endpoint: `${API}/{id}` },
      links: [
        {
          from: 'row',
          label: 'Same request',
          screen: 'inspector',
          filters: { request_id: '{requestId}' },
          when: 'requestId',
        },
      ],
      refresh: { seconds: 10 },
    })
    // The permission, the check and the audience stay on the server.
    expect(JSON.stringify(body.screens)).not.toMatch(/visible|audience|guests|inspector\.view/)
  })

  it('every catalog key a registration names exists, and every label is a key (never plain text)', () => {
    const screen = inspectorScreen(resolveSettings(undefined))
    const keys: string[] = []
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) for (const item of value) walk(item)
      else if (value !== null && typeof value === 'object') {
        const record = value as Record<string, unknown>
        if (Object.keys(record).length === 1 && typeof record['key'] === 'string')
          keys.push(record['key'])
        else for (const item of Object.values(record)) walk(item)
      }
    }
    walk(screen)
    expect(keys.length).toBeGreaterThan(20)
    for (const key of keys) {
      expect(key.startsWith('inspector.')).toBe(true)
      expect(INSPECTOR_MESSAGES_EN.messages).toHaveProperty([key])
    }
    const labels: ScreenText[] = [screen.title, ...screen.columns.map((column) => column.label)]
    for (const label of labels) expect(typeof label).toBe('object')
  })

  it("serves the app's own wording when the app's catalog redefines a key", async () => {
    const fixture = await inspectorApp()
    const { defineMessages } = await import('@strutvane/framework/core')
    // Package catalogs only fill keys nobody else defines; a later package catalog for the same key
    // and locale wins, which is how this test stands in for the app's lang/ files.
    ;(fixture.app as unknown as { addMessages: (c: unknown) => void }).addMessages(
      defineMessages('en', { 'inspector.screen.title': 'Debug log' }),
    )
    expect((await manifest(fixture)).screens?.[0]?.title).toBe('Debug log')
  })
})

describe('who sees the screen: exactly who the API admits', () => {
  it('local mode: a loopback guest sees it, and the API answers that guest', async () => {
    const fixture = await inspectorApp()
    expect(await screenIds(fixture)).toEqual([INSPECTOR_SCREEN_ID])
    expect((await fixture.call(API)).status).toBe(200)
  })

  it.each<[string, CallInit, Parameters<typeof inspectorApp>[0]]>([
    ['a remote address', { ip: '203.0.113.9' }, {}],
    // A proxy on the same machine: loopback socket, public host name.
    [
      'a public host name',
      { host: 'shop.example.com' },
      { env: { APP_URL: 'http://shop.example.com' } },
    ],
    ['a forwarded request', { headers: { 'x-forwarded-for': '127.0.0.1' } }, {}],
    ['a cross-site browser', { headers: { 'sec-fetch-site': 'cross-site' } }, {}],
  ])('local mode: hidden from %s (as the API is)', async (_name, init, options) => {
    const fixture = await inspectorApp(options)
    expect(await screenIds(fixture, init)).toEqual([])
    expect((await manifest(fixture, init)).screens).toBeUndefined()
    expect((await fixture.call(API, init)).status).toBe(404)
  })

  it('hidden when proxies are trusted, local mode is off, or APP_ENV is not local', async () => {
    for (const options of [
      { env: { TRUST_PROXY: '1' } },
      { settings: { enabled: true, local: false } },
      { env: { APP_ENV: 'staging' } },
    ]) {
      const fixture = await inspectorApp(options)
      expect(await screenIds(fixture)).toEqual([])
    }
  })

  it('with permissionGate: only a platform actor with the exact grant', async () => {
    const fixture = await gated({ 'ops-1': ['inspector.view'], 'a-1': ['inspector.view'] })
    const remote = { ip: '203.0.113.9' }
    expect(await screenIds(fixture, { ...remote, actor: ACTORS.operator })).toEqual(['inspector'])
    // No permission.
    expect(await screenIds(fixture, { ...remote, actor: ACTORS.other })).toEqual([])
    // A tenant member, even with the grant: entries cross tenants (audience platform).
    expect(await screenIds(fixture, { ...remote, actor: ACTORS.tenantAdmin })).toEqual([])
    // A guest: not local mode, so guests never get the screen.
    expect(await screenIds(fixture, remote)).toEqual([])
    expect(await screenIds(fixture)).toEqual([])
  })

  it('with permissionGate: a wildcard grant is not enough (as for the API)', async () => {
    const fixture = await inspectorApp({
      env: { APP_ENV: 'testing' },
      gate: permissionGate(),
      permissions: {
        can: async (actor) => ({ allowed: actor !== null, reason: 'allow:*' }),
        filterFor: async () => {
          throw new Error('unused')
        },
      },
    })
    expect(await screenIds(fixture, { actor: ACTORS.operator })).toEqual([])
    expect((await fixture.call(API, { actor: ACTORS.operator })).status).toBe(404)
  })

  it('a gate that throws or hangs hides the screen only; the manifest still answers', async () => {
    const throwing = await inspectorApp({
      gate: () => {
        throw new Error('gate broke')
      },
    })
    expect(await screenIds(throwing)).toEqual([])
    const hanging = await inspectorApp({ gate: () => new Promise<boolean>(() => undefined) })
    const body = await manifest(hanging)
    expect(body.screens).toBeUndefined()
    expect(Array.isArray(body.resources)).toBe(true)
  })

  it('a gate that admits guests does not open the screen to guests outside local mode', async () => {
    const fixture = await inspectorApp({ env: { APP_ENV: 'testing' }, gate: () => true })
    expect((await fixture.call(API)).status).toBe(200)
    expect(await screenIds(fixture)).toEqual([])
    const actor: Actor = ACTORS.operator
    expect(await screenIds(fixture, { actor })).toEqual(['inspector'])
  })
})

describe('registration: in boot(), only while the inspector is on', () => {
  it.each<[string, Parameters<typeof inspectorApp>[0]]>([
    ['without config/inspector.ts', { settings: null }],
    ['with enabled: false', { settings: { enabled: false } }],
    ['in production without the override', { env: { APP_ENV: 'production' } }],
    ['without a database connection', { database: false }],
  ])('no screen %s, even for a granted operator', async (_name, options) => {
    const fixture = await inspectorApp({
      ...options,
      gate: permissionGate(),
      permissions: permissionsFor({ 'ops-1': ['inspector.view'] }),
    })
    expect(await screenIds(fixture)).toEqual([])
    const body = await manifest(fixture)
    expect(body).not.toHaveProperty('screens')
    expect(body).not.toHaveProperty('screensVersion')
  })

  it('register() never touches the screen registry; it only adds the catalog', () => {
    const asked: unknown[] = []
    const catalogs: unknown[] = []
    const app = {
      addMessages: (...added: unknown[]) => catalogs.push(...added),
      configRepository: { has: () => true, get: () => ({ enabled: true }) },
      container: {
        has: (token: unknown) => {
          asked.push(token)
          return true
        },
        make: (token: unknown) => {
          asked.push(token)
          throw new Error('register() must not resolve services')
        },
      },
      make: (token: unknown) => {
        asked.push(token)
        throw new Error('register() must not resolve services')
      },
    }
    new InspectorServiceProvider().register(app as never)
    expect(asked).not.toContain(ScreenRegistryToken)
    expect(asked).toEqual([])
    expect(catalogs).toEqual([INSPECTOR_MESSAGES_EN])
  })

  it('the registry is frozen after boot: the screen set never changes with requests', async () => {
    const fixture = await inspectorApp()
    const registrar = fixture.app.make(ScreenRegistryToken).for('@strutvane/inspector')
    expect(() =>
      registrar.add(
        inspectorScreenRegistration({
          settings: { path: '/_strutvane/other', uiPath: '/other', local: true },
          environment: 'local',
          trustedProxies: 0,
          handler: { admitted: async () => true },
          permissions: () => undefined,
        }),
      ),
    ).toThrow(/after|frozen/i)
  })
})

describe('uiPath', () => {
  it('moves the screen', async () => {
    const fixture = await inspectorApp({ settings: { enabled: true, uiPath: '/tools/inspector' } })
    expect((await manifest(fixture)).screens?.[0]?.path).toBe('/tools/inspector')
  })

  it('a GET route at the screen path stops the boot, naming the setting to change', async () => {
    const routing = {
      web: (router: { get: (path: string, action: () => Response) => unknown }) => {
        router.get('/inspector', () => Response.json({ mine: true }))
      },
    } as unknown as Parameters<typeof inspectorApp>[0] extends infer O
      ? O extends { routing?: infer R }
        ? R
        : never
      : never
    await expect(inspectorApp({ routing })).rejects.toMatchObject({ code: 'screen_path_conflict' })
    const moved = await inspectorApp({
      routing,
      settings: { enabled: true, uiPath: '/debug/inspector' },
    })
    expect(await screenIds(moved)).toEqual(['inspector'])
  })

  it('is refused inside (or around) the API path, and when malformed', () => {
    for (const uiPath of [
      '/_strutvane/inspector',
      '/_strutvane/inspector/ui',
      '/_STRUTVANE/Inspector/x',
      '/_strutvane',
      'inspector',
      '/inspector/',
      '//inspector',
      '/in spector',
      '/in.spector',
      7,
    ])
      expect(() => resolveSettings({ enabled: true, uiPath })).toThrow(/uiPath/)
    expect(resolveSettings({ enabled: true }).uiPath).toBe('/inspector')
  })
})

describe('guests and local mode', () => {
  it('guests: true only while local mode can apply', () => {
    expect(localModePossible({ local: true }, 'local', 0)).toBe(true)
    expect(localModePossible({ local: true }, ' Local ', 0)).toBe(true)
    expect(localModePossible({ local: false }, 'local', 0)).toBe(false)
    expect(localModePossible({ local: true }, 'staging', 0)).toBe(false)
    expect(localModePossible({ local: true }, 'local', 1)).toBe(false)
    const base = {
      settings: { path: '/_strutvane/inspector', uiPath: '/inspector', local: true },
      trustedProxies: 0,
      handler: { admitted: async () => true },
      permissions: () => undefined,
    }
    expect(inspectorScreenRegistration({ ...base, environment: 'local' }).guests).toBe(true)
    expect(inspectorScreenRegistration({ ...base, environment: 'testing' })).not.toHaveProperty(
      'guests',
    )
  })

  it('visible passes the request, actor, client address and permissions to the access rule', async () => {
    const seen: unknown[] = []
    const permissions = permissionsFor({})
    const registration = inspectorScreenRegistration({
      settings: { path: '/_strutvane/inspector', uiPath: '/inspector', local: true },
      environment: 'local',
      trustedProxies: 0,
      handler: {
        admitted: async (request, context) => {
          seen.push(request.url, context)
          return false
        },
      },
      permissions: () => permissions,
    })
    const request = new Request('http://localhost/.well-known/strutvane.json')
    const signal = new AbortController().signal
    const visible = await registration.visible?.({
      actor: ACTORS.operator,
      tenant: undefined,
      request,
      clientAddress: '127.0.0.1',
      signal,
    })
    expect(visible).toBe(false)
    expect(seen).toEqual([
      'http://localhost/.well-known/strutvane.json',
      { actor: ACTORS.operator, ip: '127.0.0.1', permissions, signal },
    ])
  })
})

describe('the gate gets an abort signal', () => {
  it('in the API (the request signal) and in the screen check (its budget signal)', async () => {
    const signals: unknown[] = []
    const fixture = await inspectorApp({
      env: { APP_ENV: 'testing' },
      gate: ({ signal }) => {
        signals.push(signal)
        return true
      },
    })
    expect((await fixture.call(API, { actor: ACTORS.operator })).status).toBe(200)
    expect(await screenIds(fixture, { actor: ACTORS.operator })).toEqual(['inspector'])
    expect(signals).toHaveLength(2)
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal)
  })

  it('a slow gate hides the screen, and permissionGate skips its probes once aborted', async () => {
    const calls: string[] = []
    const slow: PermissionProvider = {
      can: async (_actor, permission) => {
        calls.push(permission)
        await new Promise((resolve) => setTimeout(resolve, 400))
        return { allowed: true, reason: 'allow:test' }
      },
      filterFor: async () => {
        throw new Error('unused')
      },
    }
    const fixture = await inspectorApp({
      env: { APP_ENV: 'testing' },
      gate: permissionGate(),
      permissions: slow,
    })
    expect(await screenIds(fixture, { actor: ACTORS.operator })).toEqual([])
    // Let the first can() finish after the 250 ms budget: the probes never run.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(calls).toEqual(['inspector.view'])
    const aborted = AbortSignal.abort()
    const direct = await permissionGate()({
      actor: ACTORS.operator,
      ip: undefined,
      permissions: permissionsFor({ 'ops-1': ['inspector.view'] }),
      signal: aborted,
    })
    expect(direct).toBe(false)
  })
})

describe('the list endpoint answers the ListResult paging block (RFC-0016 §3.5)', () => {
  it('meta.page has size, hasMore and nextCursor; next_cursor stays for 0.1 clients', async () => {
    const fixture = await inspectorApp({ settings: { enabled: true, record: { requests: false } } })
    const connection = fixture.app.make(DatabaseConnectionToken)
    for (let i = 0; i < 3; i++) await connection.run(sql`SELECT ${i} AS n`)
    await fixture.flush()
    type Page = {
      data: { id: string }[]
      meta: { page: { size: number; hasMore: boolean; nextCursor?: string } }
      next_cursor: string | null
    }
    const read = async (query: string): Promise<Page> => {
      const response = await fixture.call(`${API}${query}`)
      expect(response.status).toBe(200)
      return (await response.json()) as Page
    }
    const first = await read('?type=query&limit=2')
    expect(first.meta.page).toEqual({ size: 2, hasMore: true, nextCursor: first.next_cursor })
    expect(first.meta.page.nextCursor).toBe(first.data[1]?.id)
    const last = await read(`?type=query&limit=2&cursor=${String(first.next_cursor)}`)
    expect(last.data).toHaveLength(1)
    expect(last.meta.page).toEqual({ size: 2, hasMore: false })
    expect(last.next_cursor).toBeNull()
    const defaults = await read('?type=query')
    expect(defaults.meta.page).toEqual({ size: 50, hasMore: false })
  })
})

describe('local mode needs APP_ENV=local AND a loopback client, never loopback alone', () => {
  it.each<[string, Parameters<typeof inspectorApp>[0], CallInit, boolean]>([
    ['local + loopback', {}, {}, true],
    ['local + a remote client', {}, { ip: '198.51.100.7' }, false],
    [
      'production (allowed to run) + loopback',
      { env: { APP_ENV: 'production' }, settings: { enabled: true, allowProduction: true } },
      {},
      false,
    ],
    ['staging + loopback', { env: { APP_ENV: 'staging' } }, {}, false],
    ['development + loopback', { env: { APP_ENV: 'development' } }, {}, false],
    // A reverse proxy on the same host connects from loopback; without TRUST_PROXY its
    // forwarding headers or the public Host name still close local mode.
    [
      'local + loopback through a same-host proxy (Via)',
      {},
      { headers: { via: '1.1 nginx' } },
      false,
    ],
  ])('%s: API and screen agree (%s)', async (_name, options, init, open) => {
    const fixture = await inspectorApp(options)
    expect((await fixture.call(API, init)).status).toBe(open ? 200 : 404)
    expect(await screenIds(fixture, init)).toEqual(open ? ['inspector'] : [])
  })
})

describe('entry ids are validated strictly (the screen fills {id} from rows)', () => {
  it.each([
    '',
    '.',
    '..',
    '%2e%2e',
    '%2E',
    '%2F',
    'not-an-id',
    '01937E2A-0000-7000-8000-000000000000',
    '01937e2a-0000-7000-8000-00000000000g',
    '01937e2a-0000-7000-8000-000000000000/x',
    '01937e2a-0000-7000-8000-000000000000%00',
    `${'a'.repeat(300)}`,
  ])('the detail endpoint answers 404 inspector_not_found for "%s"', async (id) => {
    const fixture = await inspectorApp()
    const response = await fixture.call(`${API}/${id}`)
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'inspector_not_found' })
  })

  it.each(['', '.', '..', '%2e%2e', 'x', '01937E2A-0000-7000-8000-000000000000'])(
    'the list refuses the cursor "%s" with 400 inspector_invalid_query (never a query)',
    async (cursor) => {
      const fixture = await inspectorApp()
      const response = await fixture.call(`${API}?cursor=${cursor}`)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        code: 'inspector_invalid_query',
        detail: 'cursor must be an entry id',
      })
    },
  )
})
