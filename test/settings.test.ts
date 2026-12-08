/**
 * Settings validation: safe defaults, every documented setting, and refusals that name the
 * setting (a typo must stop the boot, never silently keep a recorder on).
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { InspectorError, isInspectorError } from '../src/errors.ts'
import { DEFAULT_PATH, resolveSettings } from '../src/settings.ts'

describe('resolveSettings', () => {
  it('is off with cautious defaults when there is no config', () => {
    for (const raw of [undefined, null, {}]) {
      const settings = resolveSettings(raw)
      expect(settings.enabled).toBe(false)
      expect(settings.allowProduction).toBe(false)
      expect(settings.path).toBe(DEFAULT_PATH)
      expect(settings.retentionHours).toBe(24)
      expect(settings.maxEntries).toBe(10_000)
      expect(settings.record).toEqual({
        requests: true,
        queries: true,
        exceptions: true,
        jobs: true,
        notifications: true,
      })
    }
  })

  it('accepts every documented setting', () => {
    const settings = resolveSettings({
      enabled: true,
      allowProduction: true,
      path: '/debug/inspector',
      local: false,
      record: { queries: false },
      slowQueryMs: 5,
      ignorePaths: ['/health', '/'],
      headers: ['x-tenant'],
      redact: ['email', 'phone_number'],
      retentionHours: 2,
      maxEntries: 500,
      flushMs: 100,
      bufferLimit: 50,
      pruneEveryMs: 5_000,
    })
    expect(settings).toMatchObject({
      enabled: true,
      allowProduction: true,
      path: '/debug/inspector',
      local: false,
      slowQueryMs: 5,
      ignorePaths: ['/health', '/'],
      headers: ['x-tenant'],
      redact: ['email', 'phone_number'],
      retentionHours: 2,
      maxEntries: 500,
      flushMs: 100,
      bufferLimit: 50,
      pruneEveryMs: 5_000,
    })
    expect(settings.record.queries).toBe(false)
    expect(settings.record.requests).toBe(true)
    expect(Object.isFrozen(settings)).toBe(true)
  })

  it.each([
    [{ enabeld: true }, 'enabeld'],
    [{ enabled: 'yes' }, 'enabled'],
    [{ allowProduction: 1 }, 'allowProduction'],
    [{ path: 'no-slash' }, 'path'],
    [{ path: '/trailing/' }, 'path'],
    [{ path: '/a//b' }, 'path'],
    [{ path: '/bad path' }, 'path'],
    [{ retentionHours: 0 }, 'retentionHours'],
    [{ retentionHours: 1.5 }, 'retentionHours'],
    [{ maxEntries: 10 }, 'maxEntries'],
    [{ bufferLimit: '100' }, 'bufferLimit'],
    [{ record: [] }, 'record'],
    [{ record: { mail: true } }, 'record.mail'],
    [{ record: { queries: 'no' } }, 'record.queries'],
    [{ headers: 'x-a' }, 'headers'],
    [{ headers: ['X Bad'] }, 'headers'],
    [{ redact: [1] }, 'redact'],
    [{ ignorePaths: ['relative'] }, 'ignorePaths'],
  ])('refuses %j naming %s', (raw, setting) => {
    try {
      resolveSettings(raw)
      expect.unreachable()
    } catch (error) {
      expect(isInspectorError(error)).toBe(true)
      expect((error as InspectorError).code).toBe('inspector_invalid_config')
      expect((error as InspectorError).message).toContain(`"${setting}"`)
    }
  })

  it('refuses a config that is not an object', () => {
    expect(() => resolveSettings('on')).toThrow(InspectorError)
    expect(() => resolveSettings([])).toThrow(/config\/inspector\.ts/)
  })

  it('refuses lists longer than 100', () => {
    expect(() => resolveSettings({ redact: Array.from({ length: 101 }, () => 'a') })).toThrow(
      /redact/,
    )
  })

  it('never throws anything but an inspector error, whatever the input (fuzz)', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        try {
          resolveSettings(raw)
        } catch (error) {
          expect(isInspectorError(error)).toBe(true)
        }
      }),
    )
  })

  it('cuts a long unknown key in the message', () => {
    expect(() => resolveSettings({ ['x'.repeat(500)]: true })).toThrow(/"x{64}"/)
  })
})
