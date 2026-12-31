/**
 * Teams apps (inspector#19). With tenancy on, the framework's ORM refuses every statement on a
 * table that has neither the tenant column nor `{ global: true }`. The inspector writes from inside
 * team requests and prunes from a timer with no team, so its table must be global: these tests run
 * the store against the schema the installer's migration really produces, with tenancy on.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  Connection,
  configureOrm,
  registerSchema,
  replayInSandbox,
  runWithTenant,
  type SchemaSnapshot,
  sqliteDriver,
} from '@strutvane/framework/database'
import { afterEach, describe, expect, it } from 'vitest'
import { MIGRATION_FILE_NAME, MIGRATION_SOURCE } from '../src/install/stubs.ts'
import { DatabaseEntryStore } from '../src/store/store.ts'
import { createInspectorTables } from '../src/store/tables.ts'
import { onCleanup } from './helpers/app.ts'

const TEAM = '0190a3c4-5b6d-7e8f-9a0b-1c2d3e4f5a6b'

/** The runtime schema `node strut migrate` writes for the installer's migration (`source`). */
async function snapshotOf(source: string): Promise<SchemaSnapshot> {
  const repo = resolve(import.meta.dirname, '..')
  mkdirSync(join(repo, '.vitest'), { recursive: true })
  const dir = mkdtempSync(join(repo, '.vitest', 'tenancy-'))
  try {
    writeFileSync(join(dir, MIGRATION_FILE_NAME), source)
    const replay = await replayInSandbox(dir)
    return {
      version: 1,
      tables: Object.fromEntries(replay.state.tables.map((table) => [table.name, table])),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A teams app's store: tenancy on, the given schema registered, the table created. */
async function teamsStore(source: string): Promise<DatabaseEntryStore> {
  // The table first (as `migrate` does, before the app runs), then the app's tenancy and schema.
  const connection = new Connection(sqliteDriver(':memory:'))
  onCleanup(() => connection.close())
  await createInspectorTables(connection)
  registerSchema(await snapshotOf(source))
  configureOrm({ tenancy: { column: 'tenant_id' } })
  return new DatabaseEntryStore(() => connection)
}

const entry = (id: string) => ({
  id,
  type: 'request' as const,
  requestId: 'req-1',
  status: '200',
  durationMs: 3,
  summary: 'GET /api/orders',
  content: { method: 'GET' },
  createdAt: Date.now(),
})

afterEach(() => {
  configureOrm({ tenancy: false })
  registerSchema({ version: 1, tables: {} })
})

describe('teams apps', () => {
  it('records inside a team request, prunes with no team, and lists for a platform reader', async () => {
    const store = await teamsStore(MIGRATION_SOURCE)
    const id = '0190a3c4-0000-7000-8000-000000000001'
    await runWithTenant(TEAM, () => store.insert([entry(id)]))
    expect(await store.prune({ before: 0, keep: 100 })).toBe(0)
    expect((await store.list({ limit: 10 })).data.map((e) => e.id)).toEqual([id])
    expect((await store.find(id))?.id).toBe(id)
  })

  it('without { global: true } (0.2.1 and earlier) the ORM refuses the same work', async () => {
    const before = MIGRATION_SOURCE.replace(
      '{ internal: true, global: true }',
      '{ internal: true }',
    )
    expect(before).not.toBe(MIGRATION_SOURCE)
    const store = await teamsStore(before)
    await expect(
      runWithTenant(TEAM, () => store.insert([entry('0190a3c4-0000-7000-8000-000000000002')])),
    ).rejects.toMatchObject({ name: 'TenantScopeMissingError' })
    await expect(store.prune({ before: 0, keep: 100 })).rejects.toMatchObject({
      name: 'TenantScopeMissingError',
    })
  })
})
