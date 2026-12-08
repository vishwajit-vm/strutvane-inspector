/**
 * Activation and access rules: production refusal, loopback detection, local mode, the
 * permission gate, and fail-closed gates.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  admits,
  type InspectorAccessContext,
  isLoopback,
  isLoopbackHost,
  permissionGate,
} from '../src/access.ts'
import { decideActivation } from '../src/activation.ts'
import { ACTORS, permissionsFor } from './helpers/app.ts'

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

describe('admits', () => {
  it('local mode needs all of: no gate, local on, APP_ENV=local, loopback socket and host', async () => {
    const base = { gate: undefined, local: true, environment: 'local', host: 'localhost' }
    expect(await admits({ ...base, context: context() })).toBe(true)
    expect(await admits({ ...base, local: false, context: context() })).toBe(false)
    expect(await admits({ ...base, environment: 'staging', context: context() })).toBe(false)
    expect(await admits({ ...base, context: context({ ip: '10.1.1.1' }) })).toBe(false)
    expect(await admits({ ...base, context: context({ ip: undefined }) })).toBe(false)
    expect(await admits({ ...base, host: 'shop.example.com', context: context() })).toBe(false)
  })

  it('a bound gate replaces local mode, and only `true` admits', async () => {
    const base = { local: true, environment: 'local', host: 'localhost', context: context() }
    expect(await admits({ ...base, gate: () => false })).toBe(false)
    expect(await admits({ ...base, gate: () => 'yes' as unknown as boolean })).toBe(false)
    expect(await admits({ ...base, gate: async () => true })).toBe(true)
    expect(
      await admits({
        ...base,
        gate: () => {
          throw new Error('broken')
        },
      }),
    ).toBe(false)
    expect(await admits({ ...base, gate: () => Promise.reject(new Error('broken')) })).toBe(false)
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
