/**
 * Type-level tests: misuse of the public API fails to compile.
 */
import { describe, expectTypeOf, it } from 'vitest'
import type { InspectorGate, PermissionGateOptions } from '../src/access.ts'
import type { ActivationReason } from '../src/activation.ts'
import type { EntryType, NewEntry } from '../src/entry.ts'
import { InspectorError, type InspectorErrorCode } from '../src/errors.ts'

describe('public types', () => {
  it('entry types and codes are closed unions', () => {
    expectTypeOf<EntryType>().toEqualTypeOf<
      'request' | 'query' | 'exception' | 'job' | 'notification'
    >()
    expectTypeOf<ActivationReason>().toEqualTypeOf<
      'disabled' | 'production_refused' | 'production_allowed' | 'enabled'
    >()
    // @ts-expect-error: not an entry type
    const wrong: NewEntry = { type: 'mail', summary: 's', content: {} }
    expectTypeOf(wrong).not.toBeAny()
    // @ts-expect-error: not an error code
    const bad = new InspectorError('inspector_whatever')
    expectTypeOf(bad.code).toEqualTypeOf<InspectorErrorCode>()
  })

  it('gates return booleans; permissions must be resource.action', () => {
    const ok: InspectorGate = async ({ actor }) => actor !== null
    expectTypeOf(ok).toMatchTypeOf<InspectorGate>()
    // @ts-expect-error: a gate that returns a string is not a gate
    const notGate: InspectorGate = () => 'yes'
    expectTypeOf(notGate).not.toBeAny()
    // @ts-expect-error: a permission without a dot
    const options: PermissionGateOptions = { permission: 'inspector' }
    expectTypeOf(options).not.toBeAny()
  })

  it('entries are read-only', () => {
    const entry: NewEntry = { type: 'query', summary: 's', content: {} }
    // @ts-expect-error: readonly
    entry.summary = 'changed'
  })
})

describe('the admin screen (RFC-0016)', () => {
  it('is a table-timeline screen whose labels are catalog keys', async () => {
    const { inspectorScreen } = await import('../src/screen.ts')
    type Screen = ReturnType<typeof inspectorScreen>
    expectTypeOf<Screen['type']>().toEqualTypeOf<'table-timeline'>()
    expectTypeOf<Screen['title']>().toEqualTypeOf<
      import('@strutvane/framework/contracts').ScreenText
    >()
    // @ts-expect-error: labels are catalog keys, never plain text
    const plain: Screen['title'] = 'Inspector'
    expectTypeOf(plain).not.toBeAny()
  })
})
