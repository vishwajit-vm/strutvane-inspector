/**
 * RFC-0026 against a real booted app: `INSPECTOR_TOKEN` opens the API from a Docker-shaped request
 * (the gateway address, `Host: localhost:3002`), and every attack is refused the way a path the
 * app doesn't have is refused (the app's own 404):
 *
 * missing / wrong / short token, `?token=` in the URL, an expired, rotated or foreign cookie, a
 * cross-site request, missing CSRF on logout, login CSRF, brute force (the failure limit), APP_ENV
 * outside `token.environments`, a bound gate, the inspector switched off. The token never appears
 * in a log line, an entry or a response.
 */
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { MAX_FAILURES } from '../src/token/limiter.ts'
import { SESSION_TTL_MS, toolSession } from '../src/token/session.ts'
import { TOKEN_ENV_KEY } from '../src/token-access.ts'
import {
  type CallInit,
  comparable,
  expectSameAsUnknownPath,
  type InspectorApp,
  type InspectorAppOptions,
  inspectorApp,
} from './helpers/app.ts'

const PATH = '/_strutvane/inspector'
const ENTRIES = `${PATH}/api/entries`
/** A Docker-shaped caller: the bridge gateway, the published port in `Host`. */
const DOCKER: CallInit = { ip: '172.18.0.1', host: 'localhost:3002' }

function newToken(): string {
  return randomBytes(32).toString('base64url')
}

async function app(
  token: string | undefined,
  options: InspectorAppOptions = {},
): Promise<InspectorApp> {
  return inspectorApp({
    ...options,
    env: {
      STRUTVANE_IN_CONTAINER: '1',
      ...(token === undefined ? {} : { [TOKEN_ENV_KEY]: token }),
      ...options.env,
    },
  })
}

const bearer = (token: string, init: CallInit = DOCKER): CallInit => ({
  ...init,
  headers: { authorization: `Bearer ${token}` },
})

/** Sign in through the form; returns the cookie pair (`name=value`). */
async function signIn(fixture: InspectorApp, token: string, init: CallInit = DOCKER) {
  const response = await fixture.call(`${PATH}/login`, {
    ...init,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'http://localhost:3002',
      'sec-fetch-site': 'same-origin',
    },
    body: new URLSearchParams({ token }).toString(),
  })
  return { response, cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }
}

describe('INSPECTOR_TOKEN from a Docker-shaped request', () => {
  it('without the token: the app 404, exactly like a path that does not exist', async () => {
    const fixture = await app(newToken())
    await expectSameAsUnknownPath(fixture, ENTRIES, DOCKER)
    await expectSameAsUnknownPath(fixture, `${PATH}/api/session`, DOCKER)
  })

  it('Bearer token: the JSON API', async () => {
    const token = newToken()
    const fixture = await app(token)
    const response = await fixture.call(ENTRIES, bearer(token))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: [] })
    const session = await fixture.call(`${PATH}/api/session`, bearer(token))
    expect(await session.json()).toEqual({ data: { mode: 'bearer', csrfToken: null } })
  })

  it.each([
    ['wrong', () => newToken()],
    ['short', () => 'abc'],
    ['empty', () => ''],
    ['the token with one extra character', (t: string) => `${t}x`],
    ['a prefix of the token', (t: string) => t.slice(0, 32)],
  ])('%s token: the app 404', async (_name, make) => {
    const token = newToken()
    const fixture = await app(token)
    await expectSameAsUnknownPath(fixture, ENTRIES, bearer(make(token)))
  })

  it('?token= in the URL is ignored (never read)', async () => {
    const token = newToken()
    const fixture = await app(token)
    await expectSameAsUnknownPath(fixture, `${ENTRIES}?token=${token}`, DOCKER)
    await expectSameAsUnknownPath(fixture, `${PATH}/login?token=${token}`, {
      ...DOCKER,
      host: '172.18.0.2:3002',
    })
  })

  it('a cross-site browser request is refused even with the right token', async () => {
    const token = newToken()
    const fixture = await app(token)
    await expectSameAsUnknownPath(fixture, ENTRIES, {
      ...DOCKER,
      headers: { authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site' },
    })
  })

  it('no token configured: nothing opens, the form is not offered', async () => {
    const fixture = await app(undefined)
    await expectSameAsUnknownPath(fixture, ENTRIES, bearer(newToken()))
    await expectSameAsUnknownPath(fixture, `${PATH}/login`, DOCKER)
  })
})

describe('the sign-in form and the session cookie', () => {
  it('GET /login shows a script-free form on loopback hosts only', async () => {
    const fixture = await app(newToken())
    const form = await fixture.call(`${PATH}/login`, DOCKER)
    expect(form.status).toBe(200)
    const csp = form.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("form-action 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('script-src')
    const html = await form.text()
    expect(html).toContain(`action="${PATH}/login"`)
    expect(html).not.toContain('<script')
    // The bare IP (a scanner) and a rebinding name never see it.
    await expectSameAsUnknownPath(fixture, `${PATH}/login`, { ...DOCKER, host: '172.18.0.2:3002' })
    await expectSameAsUnknownPath(fixture, `${PATH}/login`, { ...DOCKER, host: 'evil.test:3002' })
  })

  it('the APP_URL host is offered the form too', async () => {
    const fixture = await app(newToken(), { env: { APP_URL: 'https://shop.test' } })
    expect((await fixture.call(`${PATH}/login`, { ...DOCKER, host: 'shop.test' })).status).toBe(200)
  })

  it('POST /login with the right token: an HttpOnly, SameSite=Strict, path-scoped cookie that opens the API', async () => {
    const token = newToken()
    const fixture = await app(token)
    const { response, cookie } = await signIn(fixture, token)
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(ENTRIES)
    const set = response.headers.get('set-cookie') ?? ''
    expect(set).toMatch(
      /^sv_inspector_session=[^;]+; Path=\/_strutvane\/inspector; Max-Age=28800; HttpOnly; SameSite=Strict$/,
    )
    expect(set).not.toContain(token)
    const entries = await fixture.call(ENTRIES, { ...DOCKER, headers: { cookie } })
    expect(entries.status).toBe(200)
    const session = await fixture.call(`${PATH}/api/session`, { ...DOCKER, headers: { cookie } })
    const body = (await session.json()) as { data: { mode: string; csrfToken: string } }
    expect(body.data.mode).toBe('session')
    expect(body.data.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('the cookie gets Secure over https', async () => {
    const token = newToken()
    const fixture = await app(token)
    const response = await fixture.app.handle(
      new Request(`https://localhost:3002${PATH}/login`, {
        method: 'POST',
        headers: {
          host: 'localhost:3002',
          'content-type': 'application/json',
          origin: 'https://localhost:3002',
        },
        body: JSON.stringify({ token }),
      }),
      { ip: '172.18.0.1' },
    )
    expect(response.status).toBe(303)
    expect(response.headers.get('set-cookie')).toMatch(/; Secure$/)
  })

  it('POST /login with a wrong token: the form again with 401, no cookie', async () => {
    const fixture = await app(newToken())
    const { response } = await signIn(fixture, newToken())
    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(await response.text()).toContain('role="alert"')
  })

  it('login CSRF: a sign-in posted from another origin is refused', async () => {
    const token = newToken()
    const fixture = await app(token)
    const response = await fixture.call(`${PATH}/login`, {
      ...DOCKER,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.test' },
      body: new URLSearchParams({ token }).toString(),
    })
    expect(response.status).toBe(403)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(((await response.json()) as { code: string }).code).toBe('inspector_csrf_failed')
  })

  it('refuses other content types and large bodies', async () => {
    const token = newToken()
    const fixture = await app(token)
    const post = (headers: Record<string, string>, body: string) =>
      fixture.call(`${PATH}/login`, { ...DOCKER, method: 'POST', headers, body })
    expect((await post({ 'content-type': 'text/plain' }, `token=${token}`)).status).toBe(415)
    expect(
      (
        await post(
          { 'content-type': 'application/x-www-form-urlencoded' },
          `token=${'a'.repeat(5000)}`,
        )
      ).status,
    ).toBe(413)
    expect((await post({ 'content-type': 'application/json' }, '{}')).status).toBe(400)
    const put = await fixture.call(`${PATH}/login`, { ...DOCKER, method: 'PUT' })
    expect(put.status).toBe(405)
  })

  it('an expired cookie, a rotated token and another tool’s cookie are all the app 404', async () => {
    const token = newToken()
    const fixture = await app(token)
    const { cookie } = await signIn(fixture, token)
    fixture.clock.advance(SESSION_TTL_MS + 1)
    await expectSameAsUnknownPath(fixture, ENTRIES, { ...DOCKER, headers: { cookie } })

    const rotated = await app(newToken())
    const old = toolSession('inspector', token).issue(rotated.clock.now())
    await expectSameAsUnknownPath(rotated, ENTRIES, {
      ...DOCKER,
      headers: { cookie: `sv_inspector_session=${old}` },
    })

    const viewer = toolSession('log-viewer', token).issue(fixture.clock.now())
    await expectSameAsUnknownPath(fixture, ENTRIES, {
      ...DOCKER,
      headers: { cookie: `sv_inspector_session=${viewer}; sv_log_viewer_session=${viewer}` },
    })
  })

  it('a stale cookie is not a failed attempt, and the form clears it', async () => {
    const token = newToken()
    const fixture = await app(token)
    const stale = `sv_inspector_session=${toolSession('inspector', newToken()).issue(fixture.clock.now())}`
    for (let i = 0; i < MAX_FAILURES + 5; i++)
      await fixture.call(ENTRIES, { ...DOCKER, headers: { cookie: stale } })
    expect((await fixture.call(ENTRIES, bearer(token))).status).toBe(200)
    const form = await fixture.call(`${PATH}/login`, { ...DOCKER, headers: { cookie: stale } })
    expect(form.headers.get('set-cookie')).toMatch(/^sv_inspector_session=; .*Max-Age=0/)
  })

  it('a valid cookie next to a bogus same-named one (another path) still works', async () => {
    const token = newToken()
    const fixture = await app(token)
    const { cookie } = await signIn(fixture, token)
    const response = await fixture.call(ENTRIES, {
      ...DOCKER,
      headers: { cookie: `${cookie}; sv_inspector_session=bogus` },
    })
    expect(response.status).toBe(200)
  })
})

describe('CSRF on logout', () => {
  async function signedIn() {
    const token = newToken()
    const fixture = await app(token)
    const { cookie } = await signIn(fixture, token)
    const session = await fixture.call(`${PATH}/api/session`, { ...DOCKER, headers: { cookie } })
    const csrf = ((await session.json()) as { data: { csrfToken: string } }).data.csrfToken
    return { fixture, cookie, csrf, token }
  }

  it('refuses a cookie session without, or with a wrong, X-CSRF-Token', async () => {
    const { fixture, cookie } = await signedIn()
    for (const extra of [{}, { 'x-csrf-token': 'nope' }]) {
      const response = await fixture.call(`${PATH}/logout`, {
        ...DOCKER,
        method: 'POST',
        headers: { cookie, ...extra },
      })
      expect(response.status).toBe(403)
      expect(response.headers.get('set-cookie')).toBeNull()
    }
  })

  it("refuses another session's CSRF token", async () => {
    const first = await signedIn()
    const { cookie: second } = await signIn(first.fixture, first.token)
    const response = await first.fixture.call(`${PATH}/logout`, {
      ...DOCKER,
      method: 'POST',
      headers: { cookie: second, 'x-csrf-token': first.csrf },
    })
    expect(response.status).toBe(403)
  })

  it('refuses a cross-origin logout even with the CSRF token', async () => {
    const { fixture, cookie, csrf } = await signedIn()
    const response = await fixture.call(`${PATH}/logout`, {
      ...DOCKER,
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, origin: 'http://evil.test' },
    })
    expect(response.status).toBe(403)
  })

  it('signs out with the right CSRF token (the cookie is cleared)', async () => {
    const { fixture, cookie, csrf } = await signedIn()
    const response = await fixture.call(`${PATH}/logout`, {
      ...DOCKER,
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, origin: 'http://localhost:3002' },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('set-cookie')).toMatch(
      /^sv_inspector_session=; Path=\/_strutvane\/inspector; Max-Age=0; HttpOnly; SameSite=Strict$/,
    )
  })

  it('a bearer client needs no CSRF token; local mode uses the per-process one', async () => {
    const token = newToken()
    const fixture = await app(token)
    const viaBearer = await fixture.call(`${PATH}/logout`, { ...bearer(token), method: 'POST' })
    expect(viaBearer.status).toBe(204)
    const local = await fixture.call(`${PATH}/api/session`)
    const csrf = ((await local.json()) as { data: { mode: string; csrfToken: string } }).data
    expect(csrf.mode).toBe('local')
    expect((await fixture.call(`${PATH}/logout`, { method: 'POST' })).status).toBe(403)
    const ok = await fixture.call(`${PATH}/logout`, {
      method: 'POST',
      headers: { 'x-csrf-token': csrf.csrfToken },
    })
    expect(ok.status).toBe(204)
  })

  it('other unsafe methods on the API stay 405', async () => {
    const token = newToken()
    const fixture = await app(token)
    const response = await fixture.call(ENTRIES, { ...bearer(token), method: 'DELETE' })
    expect(response.status).toBe(405)
  })
})

describe('brute force: the failure limit', () => {
  it(`${MAX_FAILURES} wrong bearers a minute per address, then 429 before any compare`, async () => {
    const token = newToken()
    const fixture = await app(token)
    for (let i = 0; i < MAX_FAILURES; i++)
      expect((await fixture.call(ENTRIES, bearer(newToken()))).status).toBe(404)
    const limited = await fixture.call(ENTRIES, bearer(newToken()))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
    expect(((await limited.json()) as { code: string }).code).toBe('inspector_rate_limited')
    // Over the limit even the right token is not compared (guessing stops being evaluated)...
    expect((await fixture.call(ENTRIES, bearer(token))).status).toBe(429)
    // ...and the sign-in form too.
    expect((await signIn(fixture, token)).response.status).toBe(429)
    // Another address is not affected; the window passes.
    expect(
      (await fixture.call(ENTRIES, bearer(token, { ...DOCKER, ip: '172.18.0.9' }))).status,
    ).toBe(200)
    fixture.clock.advance(60_000)
    expect((await fixture.call(ENTRIES, bearer(token))).status).toBe(200)
  })

  it('wrong sign-in form tokens count too; requests without a credential do not', async () => {
    const token = newToken()
    const fixture = await app(token)
    for (let i = 0; i < 50; i++) await fixture.call(ENTRIES, DOCKER)
    expect((await fixture.call(ENTRIES, bearer(token))).status).toBe(200)
    for (let i = 0; i < MAX_FAILURES; i++)
      expect((await signIn(fixture, newToken())).response.status).toBe(401)
    expect((await signIn(fixture, newToken())).response.status).toBe(429)
  })

  it('an existing cookie session keeps working while the address is limited', async () => {
    const token = newToken()
    const fixture = await app(token)
    const { cookie } = await signIn(fixture, token)
    for (let i = 0; i <= MAX_FAILURES; i++) await fixture.call(ENTRIES, bearer(newToken()))
    expect((await fixture.call(ENTRIES, { ...DOCKER, headers: { cookie } })).status).toBe(200)
  })
})

describe('where a token never applies', () => {
  it('APP_ENV outside token.environments (default local only): refused, even when the inspector runs', async () => {
    const token = newToken()
    const staging = await app(token, { env: { APP_ENV: 'staging' } })
    await expectSameAsUnknownPath(staging, ENTRIES, bearer(token))
    await expectSameAsUnknownPath(staging, `${PATH}/login`, DOCKER)
    const listed = await app(token, {
      env: { APP_ENV: 'staging' },
      settings: { enabled: true, token: { environments: ['local', 'staging'] } },
    })
    expect((await listed.call(ENTRIES, bearer(token))).status).toBe(200)
  })

  it('production: INSPECTOR_ALLOW_PRODUCTION alone never makes the token valid', async () => {
    const token = newToken()
    const fixture = await app(token, {
      env: { APP_ENV: 'production' },
      settings: { enabled: true, allowProduction: true },
    })
    await expectSameAsUnknownPath(fixture, ENTRIES, bearer(token))
    const listed = await app(token, {
      env: { APP_ENV: 'production' },
      settings: { enabled: true, allowProduction: true, token: { environments: ['production'] } },
    })
    expect((await listed.call(ENTRIES, bearer(token))).status).toBe(200)
    expect(listed.logger.messages('warn').join('\n')).toContain('opens the inspector in production')
  })

  it('a token never switches the inspector on (disabled, or production without the override)', async () => {
    const token = newToken()
    const off = await app(token, { settings: { enabled: false } })
    await expectSameAsUnknownPath(off, ENTRIES, bearer(token))
    await expectSameAsUnknownPath(off, `${PATH}/login`, DOCKER)
    const refused = await app(token, {
      env: { APP_ENV: 'production' },
      settings: { enabled: true, token: { environments: ['production'] } },
    })
    await expectSameAsUnknownPath(refused, ENTRIES, bearer(token))
  })

  it('a bound gate is the only rule: the token is ignored and the form not offered', async () => {
    const token = newToken()
    const fixture = await app(token, { gate: () => false })
    await expectSameAsUnknownPath(fixture, ENTRIES, bearer(token))
    await expectSameAsUnknownPath(fixture, `${PATH}/login`, DOCKER)
    const open = await app(token, { gate: () => true })
    const session = await open.call(`${PATH}/api/session`, DOCKER)
    expect(((await session.json()) as { data: { mode: string } }).data.mode).toBe('gate')
  })

  it('local mode is unchanged and still refuses the Docker gateway without a token', async () => {
    const token = newToken()
    const fixture = await app(token)
    expect((await fixture.call(ENTRIES)).status).toBe(200)
    await expectSameAsUnknownPath(fixture, ENTRIES, DOCKER)
  })
})

describe('token length (RFC-0026 §1)', () => {
  it('a short INSPECTOR_TOKEN from .env is ignored with one warning (fail closed)', async () => {
    const short = 'x'.repeat(31)
    const fixture = await app(short)
    await expectSameAsUnknownPath(fixture, ENTRIES, bearer(short))
    const warnings = fixture.logger.messages('warn').join('\n')
    expect(warnings).toContain('INSPECTOR_TOKEN is too short')
    expect(warnings).not.toContain(short)
  })

  it('a short token written in config/inspector.ts stops the boot', async () => {
    await expect(
      app(undefined, { settings: { enabled: true, token: { value: 'x'.repeat(20) } } }),
    ).rejects.toThrow(/token.value" must be at least 32 characters/)
  })

  it('a long enough token written in config/inspector.ts works', async () => {
    const token = newToken()
    const fixture = await app(undefined, { settings: { enabled: true, token: { value: token } } })
    expect((await fixture.call(ENTRIES, bearer(token))).status).toBe(200)
    expect(fixture.logger.messages('warn').join('\n')).toContain('written in config/inspector.ts')
  })
})

describe('the token is never logged, recorded or echoed', () => {
  it('scans every log line, entry and response of a full session', async () => {
    const token = newToken()
    const fixture = await app(token, {
      env: { APP_URL: 'http://localhost:3002' },
      routing: {
        web: (router: { get: (path: string, action: () => Response) => unknown }) => {
          router.get('/hello', () => Response.json({ ok: true }))
        },
      } as unknown as NonNullable<InspectorAppOptions['routing']>,
    })
    const bodies: string[] = []
    const keep = async (response: Response) => {
      bodies.push(JSON.stringify([...response.headers]), await response.text())
    }
    await keep(await fixture.call('/hello', bearer(token)))
    await keep(await fixture.call(`/hello?token=${token}`, DOCKER))
    await keep(await fixture.call(ENTRIES, bearer(token)))
    await keep(await fixture.call(ENTRIES, bearer(`${token}x`)))
    await keep(await fixture.call(`${PATH}/login`, DOCKER))
    const { response } = await signIn(fixture, token)
    await keep(response)
    await keep((await signIn(fixture, `${token}x`)).response)
    // A malformed JSON body (V8 quotes part of the input in its parse error).
    await keep(
      await fixture.call(`${PATH}/login`, {
        ...DOCKER,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: `{"token":"${token}`,
      }),
    )
    await fixture.flush()
    const entries = await fixture.call(`${ENTRIES}?limit=100`)
    const recorded = await entries.text()
    expect(recorded).toContain('/hello')
    const everything = [JSON.stringify(fixture.logger.entries), recorded, ...bodies].join('\n')
    expect(everything).not.toContain(token)
    expect(everything).not.toContain(token.slice(0, 16))
  })

  it('Docker boot: one info line with the sign-in address, never the value', async () => {
    const token = newToken()
    const fixture = await app(token, { env: { APP_URL: 'http://localhost:3002' } })
    const info = fixture.logger.messages('info').join('\n')
    expect(info).toContain(
      'inspector: open http://localhost:3002/_strutvane/inspector/login and paste INSPECTOR_TOKEN from .env',
    )
    expect(JSON.stringify(fixture.logger.entries)).not.toContain(token)
    expect(fixture.logger.messages('warn').join('\n')).not.toContain(
      'does not open from your browser',
    )
  })

  it('Docker boot without a token: the warning names node strut inspector:token', async () => {
    const fixture = await app(undefined)
    const warn = fixture.logger.entries.find((entry) =>
      entry.message.includes('does not open from your browser'),
    )
    expect(JSON.stringify(warn?.fields)).toContain('node strut inspector:token')
  })

  it('a refused answer is byte-for-byte the unknown-path answer', async () => {
    const token = newToken()
    const fixture = await app(token)
    const refused = await comparable(await fixture.call(ENTRIES, bearer(newToken())))
    const unknown = await comparable(await fixture.call('/nothing-here', bearer(newToken())))
    expect(refused).toEqual(unknown)
  })
})
