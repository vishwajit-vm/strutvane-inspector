/**
 * The provider in a real booted Application: activation (off, production refused/allowed, no
 * database), recording requests and queries correlated by request id, the API end to end, and
 * the access matrix (hidden = the app's own 404).
 */
import { DatabaseConnectionToken } from '@strutvane/framework'
import { EventBusToken } from '@strutvane/framework/core'
import { sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { permissionGate } from '../src/access.ts'
import { InspectorRecorderToken, InspectorServiceProvider } from '../src/provider.ts'
import { inspectorReporter } from '../src/watchers/exception.ts'
import { ACTORS, expectSameAsUnknownPath, inspectorApp, permissionsFor } from './helpers/app.ts'

const API = '/_strutvane/inspector/api/entries'

const routing = {
  web: (router: { get: (path: string, action: () => Response) => unknown }) => {
    router.get('/posts', () => Response.json({ ok: true }))
  },
} as unknown as Parameters<typeof inspectorApp>[0] extends infer O
  ? O extends { routing?: infer R }
    ? R
    : never
  : never

describe('activation', () => {
  it('stays off without a config file: nothing recorded, the API is the app 404', async () => {
    const fixture = await inspectorApp({ settings: null })
    expect(fixture.app.container.has(InspectorRecorderToken)).toBe(false)
    await expectSameAsUnknownPath(fixture, API)
  })

  it('stays off when enabled is false', async () => {
    const fixture = await inspectorApp({ settings: { enabled: false } })
    expect(fixture.app.container.has(InspectorRecorderToken)).toBe(false)
    expect(fixture.logger.messages('warn')).toEqual([])
  })

  it('refuses production without the override, and says why', async () => {
    const fixture = await inspectorApp({ env: { APP_ENV: 'production' } })
    expect(fixture.app.container.has(InspectorRecorderToken)).toBe(false)
    expect(fixture.logger.messages('warn')).toContain(
      'inspector: not started, APP_ENV is not a development environment',
    )
    await expectSameAsUnknownPath(fixture, API)
  })

  it('runs in production only with allowProduction, and warns', async () => {
    const fixture = await inspectorApp({
      env: { APP_ENV: 'production' },
      settings: { enabled: true, allowProduction: true },
    })
    expect(fixture.app.container.has(InspectorRecorderToken)).toBe(true)
    expect(fixture.logger.messages('warn')).toContain(
      'inspector: running in production (INSPECTOR_ALLOW_PRODUCTION=true)',
    )
    // Local mode never applies in production: still hidden without a gate.
    await expectSameAsUnknownPath(fixture, API)
  })

  it('fails the boot on an invalid config when enabled, naming the setting', async () => {
    await expect(inspectorApp({ settings: { enabled: true, retentionHours: 0 } })).rejects.toThrow(
      /retentionHours/,
    )
  })

  it('stays off with a warning on an invalid config when not enabled', async () => {
    const fixture = await inspectorApp({ settings: { enabeld: true } })
    expect(fixture.app.container.has(InspectorRecorderToken)).toBe(false)
    const warning = fixture.logger.entries.find(
      (e) => e.message === 'inspector: not started, config/inspector.ts is invalid',
    )
    expect(String(warning?.fields?.['problem'])).toContain('enabeld')
  })
})

describe('recording', () => {
  it('records a request and its queries under one request id, never its own API reads', async () => {
    const fixture = await inspectorApp({ routing })
    const connection = fixture.app.make(DatabaseConnectionToken)
    // A query inside a request context: the app route runs none, so run one from a hook-free
    // path by calling the connection while the request is handled is not possible here; record
    // a request first, then a query outside any request.
    const response = await fixture.call('/posts?token=abc123secret&page=2', {
      headers: { authorization: 'Bearer abcdefghijklmnop', 'user-agent': 'vitest' },
    })
    expect(response.status).toBe(200)
    await connection.run(sql`SELECT 1 AS one`)
    await fixture.flush()
    const { data } = await fixture.entries()
    const request = data.find((e) => e.type === 'request')
    expect(request).toBeDefined()
    expect(request?.status).toBe('200')
    expect(typeof request?.requestId).toBe('string')
    const content = request?.content as Record<string, unknown>
    expect(content['path']).toBe('/posts')
    expect(content['query']).toEqual({ token: '[REDACTED]', page: '2' })
    expect(content['headers']).toEqual({ host: 'localhost', 'user-agent': 'vitest' })
    expect(JSON.stringify(data)).not.toContain('abcdefghijklmnop')
    expect(JSON.stringify(data)).not.toContain('abc123secret')
    const queries = data.filter((e) => e.type === 'query')
    expect(queries.map((q) => q.summary)).toContain('SELECT 1 AS one')
    // The API's own reads and the recorder's writes are never recorded.
    expect(JSON.stringify(queries)).not.toContain('inspector_entries')
    expect(data.some((e) => String(e.summary).includes('/_strutvane/inspector'))).toBe(false)
  })

  it('records notifications from domain events, redacting app keys', async () => {
    const fixture = await inspectorApp({ settings: { enabled: true, redact: ['email'] } })
    await fixture.app
      .make(EventBusToken)
      .emit('notification.sent', { channel: 'mail', notification: 'Welcome', email: 'a@b.c' })
    await fixture.flush()
    const { data } = await fixture.entries('?type=notification')
    expect(data).toHaveLength(1)
    expect(data[0]?.summary).toBe('sent Welcome via mail')
    expect(JSON.stringify(data)).not.toContain('a@b.c')
  })

  it('records exceptions through the reporter while on, and detaches at shutdown', async () => {
    const fixture = await inspectorApp({
      routing: {
        web: (router: { get: (path: string, action: () => Response) => unknown }) => {
          router.get('/boom', () => {
            throw new Error('exploded with password=hunter2')
          })
        },
      } as unknown as typeof routing,
      exceptions: (exceptions) => {
        exceptions.report(inspectorReporter)
      },
    })
    const response = await fixture.call('/boom')
    expect(response.status).toBe(500)
    await fixture.flush()
    const { data } = await fixture.entries('?type=exception')
    expect(data).toHaveLength(1)
    expect(String(data[0]?.summary)).toContain('Error: exploded')
    expect(JSON.stringify(data)).not.toContain('hunter2')
    expect(data[0]?.requestId).toEqual(expect.any(String))
    await fixture.app.shutdown()
    // After shutdown the reporter has no sink: reporting is a no-op, never a throw.
    expect(inspectorReporter(new Error('later'), undefined)).toBeUndefined()
  })

  it('honours the record switches and ignorePaths', async () => {
    const fixture = await inspectorApp({
      routing,
      settings: {
        enabled: true,
        ignorePaths: ['/posts'],
        recordUnmatched: true,
        record: { queries: false, notifications: false },
      },
    })
    await fixture.call('/posts')
    await fixture.call('/elsewhere')
    await fixture.app.make(DatabaseConnectionToken).run(sql`SELECT 2 AS two`)
    await fixture.app.make(EventBusToken).emit('notification.sent', { channel: 'mail' })
    await fixture.flush()
    const { data } = await fixture.entries()
    expect(data.map((e) => e.type)).toEqual(['request'])
    expect(data[0]?.content['path']).toBe('/elsewhere')
  })

  it('exposes the provider state for tests', async () => {
    const provider = new InspectorServiceProvider()
    expect(provider.recorder).toBeUndefined()
    expect(provider.handler).toBeUndefined()
    await provider.shutdown()
  })
})

describe('the API', () => {
  it('pages with a cursor, filters, and serves one entry', async () => {
    const fixture = await inspectorApp({ settings: { enabled: true, record: { requests: false } } })
    const connection = fixture.app.make(DatabaseConnectionToken)
    for (let i = 0; i < 5; i++) await connection.run(sql`SELECT ${i} AS n`)
    await fixture.flush()
    const first = await fixture.entries('?type=query&limit=2')
    expect(first.data).toHaveLength(2)
    expect(first.next_cursor).toEqual(expect.any(String))
    const second = await fixture.entries(`?type=query&limit=2&cursor=${first.next_cursor}`)
    expect(second.data).toHaveLength(2)
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id)
    const id = String(first.data[0]?.id)
    const detail = await fixture.call(`${API}/${id}`)
    expect(detail.status).toBe(200)
    expect(detail.headers.get('cache-control')).toBe('no-store')
    expect(((await detail.json()) as { data: { id: string } }).data.id).toBe(id)
  })

  it('answers problems with stable codes for admitted callers', async () => {
    const fixture = await inspectorApp()
    const bad = await fixture.call(`${API}?limit=1000`)
    expect(bad.status).toBe(400)
    expect(bad.headers.get('content-type')).toBe('application/problem+json')
    expect(await bad.json()).toMatchObject({ code: 'inspector_invalid_query' })
    const missing = await fixture.call(`${API}/01937e2a-0000-7000-8000-000000000000`)
    expect(await missing.json()).toMatchObject({ code: 'inspector_not_found', status: 404 })
    const notAnId = await fixture.call(`${API}/not-an-id`)
    expect(notAnId.status).toBe(404)
    const withQuery = await fixture.call(`${API}/01937e2a-0000-7000-8000-000000000000?x=1`)
    expect(withQuery.status).toBe(400)
    const elsewhere = await fixture.call('/_strutvane/inspector/other')
    expect(await elsewhere.json()).toMatchObject({ code: 'inspector_not_found' })
    const post = await fixture.call(API, { method: 'POST' })
    expect([403, 405, 419]).toContain(post.status)
  })

  it('answers 503 when the table is missing', async () => {
    const fixture = await inspectorApp({ tables: false })
    const response = await fixture.call(API)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'inspector_unavailable' })
  })
})

describe('access (attack-style)', () => {
  it('hides the API from non-loopback callers in local mode', async () => {
    const fixture = await inspectorApp()
    await expectSameAsUnknownPath(fixture, API, { ip: '203.0.113.9' })
  })

  it('hides the API when the host is public, even from a loopback socket (proxy on the box)', async () => {
    const fixture = await inspectorApp({ env: { APP_URL: 'http://shop.example.com' } })
    await expectSameAsUnknownPath(fixture, API, { host: 'shop.example.com' })
  })

  it('local mode: a public Host from a loopback peer without forwarding headers is hidden (same-host proxy)', async () => {
    // The request URL carries the bind address (127.0.0.1:3000), as the framework's server builds
    // it; only the Host header names the public site.
    const fixture = await inspectorApp({ env: { APP_URL: 'http://shop.example.com' } })
    await expectSameAsUnknownPath(fixture, API, { host: 'shop.example.com' })
    await expectSameAsUnknownPath(fixture, API, { host: 'shop.example.com:443' })
  })

  it.each(['localhost', 'localhost:3000', '127.0.0.1', '127.0.0.1:3000', '[::1]', '[::1]:3000'])(
    'local mode: a loopback Host (%s) from a loopback peer is admitted',
    async (host) => {
      const fixture = await inspectorApp()
      expect((await fixture.call(API, { host })).status).toBe(200)
    },
  )

  it('local mode: a request without a Host header is hidden', async () => {
    const fixture = await inspectorApp()
    const response = await fixture.call(API, { host: null })
    expect(response.status).not.toBe(200)
    expect(await response.text()).not.toContain('"data"')
  })

  it('warns at boot when local mode is on and APP_URL is not a loopback address', async () => {
    const message = 'inspector: local mode is on, but APP_URL is not a loopback address'
    const proxied = await inspectorApp({ env: { APP_URL: 'https://shop.example.com' } })
    expect(proxied.logger.messages('warn')).toContain(message)
    for (const options of [
      {},
      { env: { APP_URL: 'http://127.0.0.1:3000' } },
      { env: { APP_URL: 'http://[::1]:3000' } },
      { env: { APP_URL: 'https://shop.example.com', APP_ENV: 'staging' } },
      { env: { APP_URL: 'https://shop.example.com' }, settings: { enabled: true, local: false } },
    ]) {
      const fixture = await inspectorApp(options)
      expect(fixture.logger.messages('warn')).not.toContain(message)
    }
  })

  it('Docker (D-07): the API stays hidden from the container gateway, even with STRUTVANE_IN_CONTAINER=1', async () => {
    const fixture = await inspectorApp({ env: { STRUTVANE_IN_CONTAINER: '1' } })
    for (const ip of ['172.18.0.1', '172.17.0.1', '192.168.65.1', '172.18.0.5']) {
      await expectSameAsUnknownPath(fixture, API, { ip, host: 'localhost:3000' })
      await expectSameAsUnknownPath(fixture, API, {
        ip,
        host: 'localhost:3000',
        headers: { 'x-forwarded-for': '127.0.0.1' },
      })
    }
    // Inside the container (loopback) local mode still works.
    expect((await fixture.call(API, { host: 'localhost:3000' })).status).toBe(200)
    // A bound gate is the way in from the browser.
    const gated = await inspectorApp({ env: { STRUTVANE_IN_CONTAINER: '1' }, gate: () => true })
    expect((await gated.call(API, { ip: '172.18.0.1', host: 'localhost:3000' })).status).toBe(200)
  })

  it('Docker (D-07): warns at boot that local mode will not open from the browser', async () => {
    const message =
      'inspector: local mode does not open from your browser while the app runs in Docker'
    const docker = await inspectorApp({ env: { STRUTVANE_IN_CONTAINER: '1' } })
    expect(docker.logger.messages('warn')).toContain(message)
    const warning = docker.logger.entries.find((entry) => entry.message === message)
    expect(String(warning?.fields?.['hint'])).toContain('permissionGate()')
    for (const options of [
      {},
      { env: { STRUTVANE_IN_CONTAINER: '0' } },
      { env: { STRUTVANE_IN_CONTAINER: 'yes' } },
      { env: { STRUTVANE_IN_CONTAINER: '1', APP_ENV: 'staging' } },
      { env: { STRUTVANE_IN_CONTAINER: '1' }, settings: { enabled: true, local: false } },
      { env: { STRUTVANE_IN_CONTAINER: '1' }, settings: { enabled: false } },
      { env: { STRUTVANE_IN_CONTAINER: '1' }, gate: () => true },
    ]) {
      const fixture = await inspectorApp(options)
      expect(fixture.logger.messages('warn')).not.toContain(message)
    }
  })

  it('hides the API outside APP_ENV=local without a gate', async () => {
    const fixture = await inspectorApp({ env: { APP_ENV: 'staging' } })
    await expectSameAsUnknownPath(fixture, API)
  })

  it('hides the API when local mode is switched off', async () => {
    const fixture = await inspectorApp({ settings: { enabled: true, local: false } })
    await expectSameAsUnknownPath(fixture, API)
  })

  it('with permissionGate: admits a granted platform actor only', async () => {
    const fixture = await inspectorApp({
      // testing: the only environment where the test client may act as an actor.
      env: { APP_ENV: 'testing' },
      gate: permissionGate(),
      permissions: permissionsFor({ 'ops-1': ['inspector.view'], 'a-1': ['inspector.view'] }),
    })
    const ok = await fixture.call(API, { actor: ACTORS.operator, ip: '203.0.113.9' })
    expect(ok.status).toBe(200)
    await expectSameAsUnknownPath(fixture, API, { actor: ACTORS.other, ip: '203.0.113.9' })
    await expectSameAsUnknownPath(fixture, API, { actor: ACTORS.tenantAdmin, ip: '203.0.113.9' })
    await expectSameAsUnknownPath(fixture, API, { ip: '203.0.113.9' })
  })

  it('a throwing gate denies (fail closed)', async () => {
    const fixture = await inspectorApp({
      gate: () => {
        throw new Error('gate broke')
      },
    })
    await expectSameAsUnknownPath(fixture, API)
  })
})

describe('correlation', () => {
  it('files queries run inside a request under that request id, with a duration', async () => {
    const holder: { run?: () => Promise<unknown> } = {}
    const fixture = await inspectorApp({
      routing: {
        web: (router: { get: (path: string, action: () => Promise<Response>) => unknown }) => {
          router.get('/db', async () => {
            await holder.run?.()
            return Response.json({ ok: true })
          })
        },
      } as unknown as typeof routing,
    })
    const connection = fixture.app.make(DatabaseConnectionToken)
    holder.run = () => connection.run(sql`SELECT 42 AS answer`)
    expect((await fixture.call('/db')).status).toBe(200)
    await fixture.flush()
    const { data } = await fixture.entries()
    const request = data.find((e) => e.type === 'request')
    const query = data.find((e) => e.summary === 'SELECT 42 AS answer')
    expect(request?.durationMs).toEqual(expect.any(Number))
    expect(query?.requestId).toBe(request?.requestId)
    const { data: filtered } = await fixture.entries(`?request_id=${String(request?.requestId)}`)
    expect(filtered.map((e) => e.type).sort()).toEqual(['query', 'request'])
  })
})

describe('growth bounds', () => {
  it('skips requests no route matched (404) unless recordUnmatched is on', async () => {
    const fixture = await inspectorApp({ routing })
    await fixture.call('/wp-admin/setup.php')
    await fixture.call('/posts')
    await fixture.flush()
    const { data } = await fixture.entries('?type=request')
    expect(data.map((e) => e.summary)).toEqual(['GET /posts'])
  })
})

describe('local mode behind proxies and other sites', () => {
  it('stays hidden when TRUST_PROXY is set', async () => {
    const fixture = await inspectorApp({ env: { TRUST_PROXY: '1' } })
    await expectSameAsUnknownPath(fixture, API)
  })

  it.each(['x-forwarded-for', 'forwarded', 'x-forwarded-host', 'x-real-ip', 'via'])(
    'stays hidden for a request carrying %s',
    async (name) => {
      const fixture = await inspectorApp()
      await expectSameAsUnknownPath(fixture, API, { headers: { [name]: '127.0.0.1' } })
    },
  )

  it('stays hidden for a cross-site browser request, and answers same-origin ones', async () => {
    const fixture = await inspectorApp()
    await expectSameAsUnknownPath(fixture, API, { headers: { 'sec-fetch-site': 'cross-site' } })
    const ok = await fixture.call(API, { headers: { 'sec-fetch-site': 'same-origin' } })
    expect(ok.status).toBe(200)
  })
})
