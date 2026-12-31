/**
 * Activation and access rules: production refusal, loopback detection, local mode, the
 * permission gate, and fail-closed gates.
 */

import type { PermissionProvider } from '@strutvane/framework/contracts'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  admits,
  FORWARDING_HEADERS,
  hasLoopbackHostHeader,
  hostHeaderName,
  type InspectorAccessContext,
  isCrossOrigin,
  isForwarded,
  isLoopback,
  isLoopbackHost,
  permissionGate,
  trustedProxyCount,
} from '../src/access.ts'
import { decideActivation } from '../src/activation.ts'
import { ACTORS, BIND_ORIGIN, permissionsFor } from './helpers/app.ts'

describe('decideActivation', () => {
  it.each([
    [false, false, 'local', { active: false, reason: 'disabled' }],
    [false, true, 'production', { active: false, reason: 'disabled' }],
    [true, false, 'local', { active: true, reason: 'enabled' }],
    [true, false, 'staging', { active: true, reason: 'enabled' }],
    [true, false, 'production', { active: false, reason: 'production_refused' }],
    [true, true, 'production', { active: true, reason: 'production_allowed' }],
  ])('enabled=%s allowProduction=%s APP_ENV=%s', (enabled, allowProduction, env, expected) => {
    expect(decideActivation({ enabled, allowProduction }, env)).toEqual(expected)
  })

  it('refuses production however it is spelled', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
        fc.constantFrom('', ' ', '\t'),
        (upper, pad) => {
          const env = [...'production'].map((c, i) => (upper[i] ? c.toUpperCase() : c)).join('')
          expect(
            decideActivation({ enabled: true, allowProduction: false }, `${pad}${env}${pad}`)
              .active,
          ).toBe(false)
        },
      ),
    )
  })
})

describe('isLoopback / isLoopbackHost', () => {
  it.each([
    ['127.0.0.1', true],
    ['127.255.0.9', true],
    ['::1', true],
    ['0:0:0:0:0:0:0:1', true],
    ['::ffff:127.0.0.1', true],
    ['10.0.0.1', false],
    ['::ffff:10.0.0.1', false],
    ['128.0.0.1', false],
    ['127.0.0.256', false],
    ['127.0.0', false],
    ['localhost', false],
    ['', false],
    [undefined, false],
  ])('isLoopback(%s) = %s', (ip, expected) => {
    expect(isLoopback(ip)).toBe(expected)
  })

  it.each([
    ['localhost', true],
    ['LOCALHOST.', true],
    ['app.localhost', true],
    ['[::1]', true],
    ['127.0.0.1', true],
    ['shop.example.com', false],
    ['localhost.example.com', false],
  ])('isLoopbackHost(%s) = %s', (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected)
  })
})

const context = (over: Partial<InspectorAccessContext> = {}): InspectorAccessContext => ({
  actor: null,
  ip: '127.0.0.1',
  permissions: undefined,
  ...over,
})

/**
 * A request as the framework's Node server builds it: the URL from the bind address, the name the
 * client asked for only in the `Host` header (`null`: no `Host` header).
 */
const req = (host: string | null = 'localhost', headers: Record<string, string> = {}): Request =>
  new Request(`${BIND_ORIGIN}/_strutvane/inspector/api/entries`, {
    headers: host === null ? headers : { ...headers, host },
  })

describe('admits', () => {
  const base = {
    gate: undefined,
    local: true,
    environment: 'local',
    trustedProxies: 0,
    request: req(),
  }

  it('local mode needs no gate, local on, APP_ENV=local, no proxies, a loopback client and host', async () => {
    expect(await admits({ ...base, context: context() })).toBe(true)
    expect(await admits({ ...base, local: false, context: context() })).toBe(false)
    expect(await admits({ ...base, environment: 'staging', context: context() })).toBe(false)
    expect(await admits({ ...base, context: context({ ip: '10.1.1.1' }) })).toBe(false)
    expect(await admits({ ...base, context: context({ ip: undefined }) })).toBe(false)
    expect(await admits({ ...base, request: req('shop.example.com'), context: context() })).toBe(
      false,
    )
  })

  it('local mode checks the Host header, not only the request URL (which the server builds from its bind address)', async () => {
    // A public Host from a loopback peer without forwarding headers: a reverse proxy or tunnel on
    // the same machine, or DNS rebinding. The URL host is loopback either way.
    for (const host of [
      'shop.example.com',
      'shop.example.com:443',
      '203.0.113.9',
      'localhost.example.com',
      '[2001:db8::1]:3000',
    ])
      expect(await admits({ ...base, request: req(host), context: context() })).toBe(false)
    for (const host of [
      'localhost',
      'localhost:3000',
      'LOCALHOST',
      '127.0.0.1',
      '127.0.0.1:3000',
      '127.9.8.7',
      '[::1]',
      '[::1]:3000',
      'app.localhost:5173',
    ])
      expect(await admits({ ...base, request: req(host), context: context() })).toBe(true)
    // No Host header, or garbage: denied.
    for (const host of [
      null,
      '',
      ' ',
      'user@localhost',
      'localhost/x',
      'local host',
      '[::1',
      'localhost:abc',
    ])
      expect(await admits({ ...base, request: req(host), context: context() })).toBe(false)
    // With a bound gate the gate decides (the Host rule belongs to local mode only).
    expect(
      await admits({
        ...base,
        gate: () => true,
        request: req('shop.example.com'),
        context: context(),
      }),
    ).toBe(true)
  })

  it('hostHeaderName reads the name without the port, and refuses what is not an authority', () => {
    expect(hostHeaderName('Localhost:3000')).toBe('localhost')
    expect(hostHeaderName('[::1]:3000')).toBe('[::1]')
    expect(hostHeaderName('localhost.')).toBe('localhost')
    expect(hostHeaderName(null)).toBeUndefined()
    expect(hostHeaderName('a@b')).toBeUndefined()
    expect(hostHeaderName('a b')).toBeUndefined()
    expect(hostHeaderName('x'.repeat(300))).toBeUndefined()
    expect(hasLoopbackHostHeader(req('localhost'))).toBe(true)
    expect(hasLoopbackHostHeader(req(null))).toBe(false)
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (value) => {
        const name = hostHeaderName(value)
        if (name !== undefined) expect(name).toMatch(/^[^\s/\\?#@]*$/)
      }),
    )
  })

  describe('Docker (D-07): local mode never trusts a container gateway or any non-loopback peer', () => {
    // A published port reaches a container from its network's gateway (172.17.0.1 on the default
    // bridge, 172.18+.0.1 on compose networks, 192.168.65.x/10.0.2.x on Desktop VMs and rootless
    // engines). Whether that address stands for the developer alone depends on the host-side port
    // mapping, which the app can't see, so local mode refuses it whatever else the request says.
    const gateways = ['172.17.0.1', '172.18.0.1', '172.31.0.1', '192.168.65.1', '10.0.2.2']
    const others = [
      '172.18.0.3',
      '10.0.0.7',
      '192.168.1.20',
      'fd00::1',
      'fe80::1',
      '::ffff:172.18.0.1',
    ]

    it.each([...gateways, ...others])('refuses peer %s with a loopback Host', async (ip) => {
      expect(await admits({ ...base, context: context({ ip }) })).toBe(false)
      expect(
        await admits({ ...base, request: req('localhost:3000'), context: context({ ip }) }),
      ).toBe(false)
    })

    it.each(FORWARDING_HEADERS)(
      'a spoofed %s claiming loopback never turns a gateway peer into a local one',
      async (name) => {
        for (const ip of gateways) {
          const request = req('localhost', { [name]: '127.0.0.1' })
          expect(await admits({ ...base, request, context: context({ ip }) })).toBe(false)
        }
      },
    )

    it('production, staging and local:false stay closed for a gateway peer too', async () => {
      for (const ip of gateways) {
        expect(await admits({ ...base, environment: 'production', context: context({ ip }) })).toBe(
          false,
        )
        expect(await admits({ ...base, environment: 'staging', context: context({ ip }) })).toBe(
          false,
        )
        expect(await admits({ ...base, local: false, context: context({ ip }) })).toBe(false)
      }
    })

    it('any IPv4 peer outside 127/8 is refused (property)', async () => {
      await fc.assert(
        fc.asyncProperty(fc.ipV4(), async (ip) => {
          fc.pre(!ip.startsWith('127.'))
          expect(await admits({ ...base, context: context({ ip }) })).toBe(false)
        }),
      )
    })

    it('a bound gate still admits a Docker user (the documented way in)', async () => {
      expect(
        await admits({ ...base, gate: () => true, context: context({ ip: '172.18.0.1' }) }),
      ).toBe(true)
    })
  })

  it('local mode refuses when the app trusts proxies', async () => {
    for (const trustedProxies of [1, 2, 32])
      expect(await admits({ ...base, trustedProxies, context: context() })).toBe(false)
  })

  it.each(FORWARDING_HEADERS)('local mode refuses a request carrying %s', async (name) => {
    const request = req('localhost', { [name]: '127.0.0.1' })
    expect(await admits({ ...base, request, context: context() })).toBe(false)
  })

  it.each([
    ['cross-site', false],
    ['same-site', false],
    ['CROSS-SITE', false],
    ['same-origin', true],
    ['none', true],
  ])('Sec-Fetch-Site %s → %s, with or without a gate', async (site, expected) => {
    const request = req('localhost', { 'sec-fetch-site': site })
    expect(await admits({ ...base, request, context: context() })).toBe(expected)
    expect(await admits({ ...base, request, gate: () => true, context: context() })).toBe(expected)
  })

  it('a bound gate replaces local mode, and only `true` admits', async () => {
    const withGate = { ...base, context: context() }
    expect(await admits({ ...withGate, gate: () => false })).toBe(false)
    expect(await admits({ ...withGate, gate: () => 'yes' as unknown as boolean })).toBe(false)
    expect(await admits({ ...withGate, gate: async () => true })).toBe(true)
    expect(
      await admits({
        ...withGate,
        gate: () => {
          throw new Error('broken')
        },
      }),
    ).toBe(false)
    expect(await admits({ ...withGate, gate: () => Promise.reject(new Error('broken')) })).toBe(
      false,
    )
  })
})

describe('trustedProxyCount / isForwarded / isCrossOrigin', () => {
  it.each([
    [undefined, undefined, 0],
    [0, '0', 0],
    [undefined, '', 0],
    [1, undefined, 1],
    [undefined, '2', 2],
    [0, '3', 3],
    [undefined, 'abc', 1],
    ['x', undefined, 1],
    [-1, undefined, 1],
    [0.5, undefined, 1],
  ])('trustedProxyCount(%j, %j) = %d', (configured, env, expected) => {
    expect(trustedProxyCount(configured, env)).toBe(expected)
  })

  it('reads the forwarding and fetch-metadata headers', () => {
    expect(isForwarded(req())).toBe(false)
    expect(isForwarded(req('localhost', { Forwarded: 'for=1.2.3.4' }))).toBe(true)
    expect(isCrossOrigin(req())).toBe(false)
    expect(isCrossOrigin(req('localhost', { 'sec-fetch-site': ' same-origin ' }))).toBe(false)
  })
})

describe('permissionGate', () => {
  const permissions = permissionsFor({
    'ops-1': ['inspector.view'],
    'ops-2': ['debug.view'],
    'a-1': ['inspector.view'],
  })

  it('admits a platform actor granted inspector.view', async () => {
    expect(await permissionGate()(context({ actor: ACTORS.operator, permissions }))).toBe(true)
  })

  it('refuses anonymous callers, missing providers, tenant actors and ungranted actors', async () => {
    const gate = permissionGate()
    expect(await gate(context({ permissions }))).toBe(false)
    expect(await gate(context({ actor: ACTORS.operator }))).toBe(false)
    expect(await gate(context({ actor: ACTORS.tenantAdmin, permissions }))).toBe(false)
    expect(await gate(context({ actor: ACTORS.other, permissions }))).toBe(false)
  })

  it('asks for a custom permission when told to', async () => {
    const gate = permissionGate({ permission: 'debug.view' })
    expect(await gate(context({ actor: ACTORS.other, permissions }))).toBe(true)
    expect(await gate(context({ actor: ACTORS.operator, permissions }))).toBe(false)
  })
})

describe('permissionGate: exact grants only', () => {
  /** A provider that allows whatever matches one of the actor's grant patterns (`*`, `a.*`, `*.b`). */
  const wildcard = (patterns: readonly string[]): PermissionProvider => ({
    async can(_actor, permission) {
      const [resource, action] = permission.split('.')
      const allowed = patterns.some((pattern) => {
        if (pattern === '*') return true
        const [r, a] = pattern.split('.')
        return (r === '*' || r === resource) && (a === '*' || a === action)
      })
      return { allowed, reason: allowed ? 'allow:test' : 'default-deny' }
    },
    async filterFor() {
      throw new Error('not used')
    },
  })

  it.each([['*'], ['inspector.*'], ['*.view'], ['*.*']])(
    'refuses the wildcard grant %s',
    async (pattern) => {
      const gate = permissionGate()
      expect(
        await gate(context({ actor: ACTORS.operator, permissions: wildcard([pattern]) })),
      ).toBe(false)
    },
  )

  it('admits the exact grant', async () => {
    const gate = permissionGate()
    expect(
      await gate(
        context({
          actor: ACTORS.operator,
          permissions: wildcard(['inspector.view', 'posts.view']),
        }),
      ),
    ).toBe(true)
  })

  /**
   * `@strutvane/auth`'s semantics: resources in `wildcardExclude` are reached by no resource
   * wildcard (`*`, `*.view`), only by exact grants (its `roles.ts` `wildcardReaches`).
   */
  const withExclusions = (
    patterns: readonly string[],
    excluded: readonly string[],
  ): PermissionProvider => ({
    async can(_actor, permission) {
      const [resource = '', action = ''] = permission.split('.')
      const allowed = patterns.some((pattern) => {
        const [r, a] = pattern === '*' ? ['*', '*'] : pattern.split('.')
        if (a !== '*' && a !== action) return false
        return r === '*' ? !excluded.includes(resource) : r === resource
      })
      return { allowed, reason: allowed ? 'allow:test' : 'default-deny' }
    },
    async filterFor() {
      throw new Error('not used')
    },
  })

  it('admits a platform admin holding * when inspector is excluded from wildcards and granted by name (#19)', async () => {
    // The generated app's admin role holds '*'; before 0.2.2 the random-resource probe matched
    // that '*' and the gate refused the admin whatever was granted by name.
    const gate = permissionGate()
    expect(
      await gate(
        context({
          actor: ACTORS.operator,
          permissions: withExclusions(['*', 'inspector.view'], ['inspector']),
        }),
      ),
    ).toBe(true)
  })

  it.each([
    ['* with inspector not excluded (the grant may come from *)', ['*', 'inspector.view'], []],
    ['*.view with inspector not excluded', ['*.view'], []],
    ['* excluded, inspector not granted by name', ['*'], ['inspector']],
    ['*.view excluded, inspector not granted by name', ['*.view'], ['inspector']],
    ['*.view and an exact grant (can not be told apart)', ['*.view', 'inspector.view'], []],
  ] as const)('still refuses %s', async (_name, patterns, excluded) => {
    const gate = permissionGate()
    expect(
      await gate(
        context({ actor: ACTORS.operator, permissions: withExclusions(patterns, excluded) }),
      ),
    ).toBe(false)
  })
})

describe('decideActivation: development environments only', () => {
  it.each(['local', 'development', 'testing', 'staging', ' Staging '])('runs in %s', (env) => {
    expect(decideActivation({ enabled: true, allowProduction: false }, env).active).toBe(true)
  })

  it.each(['production', 'prod', 'live', 'qa-prod', ''])('treats %j like production', (env) => {
    expect(decideActivation({ enabled: true, allowProduction: false }, env)).toEqual({
      active: false,
      reason: 'production_refused',
    })
    expect(decideActivation({ enabled: true, allowProduction: true }, env).reason).toBe(
      'production_allowed',
    )
  })
})
