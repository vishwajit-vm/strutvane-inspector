/**
 * The entry store against real engines (SQLite through `node:sqlite`, PostgreSQL through PGlite):
 * insert, filters, cursor paging, find, and both pruning bounds. No SQL mocks.
 */
import { PGlite } from '@electric-sql/pglite'
import { uuidv7 } from '@strutvane/framework/core'
import { Connection, pgliteDriver, sql, sqliteDriver } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import type { EntryType } from '../src/entry.ts'
import {
  CONTENT_BUDGET,
  DatabaseEntryStore,
  type EntryRow,
  MAX_CONTENT_BYTES,
  serializeContent,
} from '../src/store/store.ts'
import { createInspectorTables, ENTRIES_TABLE } from '../src/store/tables.ts'
import { onCleanup } from './helpers/app.ts'

const ENGINES = [
  { name: 'sqlite', open: async () => new Connection(sqliteDriver(':memory:')) },
  { name: 'pglite', open: async () => new Connection(pgliteDriver(await PGlite.create())) },
] as const

let ids: string[] = []
function row(over: Partial<EntryRow> = {}): EntryRow {
  const id = uuidv7()
  ids.push(id)
  return {
    id,
    type: 'query',
    requestId: null,
    status: null,
    durationMs: 3,
    summary: 'select 1',
    content: { sql: 'select 1' },
    createdAt: 1_000,
    ...over,
  }
}

for (const engine of ENGINES) {
  describe(engine.name, () => {
    async function open(): Promise<{ store: DatabaseEntryStore; connection: Connection }> {
      ids = []
      const connection = await engine.open()
      onCleanup(() => connection.close())
      await createInspectorTables(connection)
      await createInspectorTables(connection) // idempotent
      return { store: new DatabaseEntryStore(() => connection), connection }
    }

    it('inserts and reads back an entry exactly', async () => {
      const { store } = await open()
      const entry = row({ requestId: 'req-1', status: 'slow', summary: 's'.repeat(400) })
      await store.insert([entry])
      await store.insert([])
      const found = await store.find(entry.id)
      expect(found).toEqual({ ...entry, summary: `${'s'.repeat(254)}…` })
      expect(await store.find(uuidv7())).toBeUndefined()
    })

    it('filters by type, status and request id, newest first, paging by cursor', async () => {
      const { store } = await open()
      const types: EntryType[] = ['query', 'request', 'query', 'job', 'query']
      await store.insert(
        types.map((type, i) =>
          row({ type, requestId: i < 3 ? 'req-a' : 'req-b', status: i === 4 ? 'slow' : null }),
        ),
      )
      const queries = await store.list({ type: 'query', limit: 2 })
      expect(queries.data.map((e) => e.id)).toEqual([ids[4], ids[2]])
      expect(queries.nextCursor).toBe(ids[2])
      const rest = await store.list({ type: 'query', limit: 2, cursor: queries.nextCursor ?? '' })
      expect(rest.data.map((e) => e.id)).toEqual([ids[0]])
      expect(rest.nextCursor).toBeNull()
      expect((await store.list({ requestId: 'req-a', limit: 10 })).data).toHaveLength(3)
      expect((await store.list({ status: 'slow', limit: 10 })).data.map((e) => e.id)).toEqual([
        ids[4],
      ])
      expect((await store.list({ limit: 100 })).data).toHaveLength(5)
    })

    it('prunes by age, then keeps only the newest maxEntries', async () => {
      const { store, connection } = await open()
      await store.insert([
        row({ createdAt: 100 }),
        row({ createdAt: 200 }),
        ...Array.from({ length: 6 }, () => row({ createdAt: 5_000 })),
      ])
      expect(await store.prune({ before: 1_000, keep: 4 })).toBe(4)
      const left = await connection.run(sql`SELECT id FROM ${sql.id(ENTRIES_TABLE)} ORDER BY id`)
      expect(left.rows.map((r) => r['id'])).toEqual(ids.slice(4))
      // Under both bounds: nothing to delete.
      expect(await store.prune({ before: 0, keep: 10 })).toBe(0)
    })

    it('reads a row whose content was edited into invalid JSON as empty, never throwing', async () => {
      const { store, connection } = await open()
      const entry = row()
      await store.insert([entry])
      await connection.run(
        sql`UPDATE ${sql.id(ENTRIES_TABLE)} SET content = ${'{not json'}, type = ${'bogus'} WHERE id = ${entry.id}`,
      )
      const found = await store.find(entry.id)
      expect(found?.content).toEqual({})
      expect(found?.type).toBe('request')
      await connection.run(
        sql`UPDATE ${sql.id(ENTRIES_TABLE)} SET content = ${'[1]'} WHERE id = ${entry.id}`,
      )
      expect((await store.find(entry.id))?.content).toEqual({})
    })
  })
}

describe('serializeContent', () => {
  it('keeps content up to the size cap and replaces bigger content with a marker', () => {
    expect(serializeContent({ a: 1 })).toBe('{"a":1}')
    const big = serializeContent({ blob: 'x'.repeat(MAX_CONTENT_BYTES) })
    expect(JSON.parse(big)).toEqual({ truncated: true, bytes: expect.any(Number) })
  })

  it('never throws on unserializable content', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(JSON.parse(serializeContent(cyclic))).toEqual({ unserializable: true })
    expect(JSON.parse(serializeContent({ n: 10n }))).toEqual({ unserializable: true })
  })
})

describe('content budgets', () => {
  it('keeps each type within its budget and under the MySQL TEXT size', () => {
    expect(MAX_CONTENT_BYTES).toBeLessThan(65_535)
    for (const [type, budget] of Object.entries(CONTENT_BUDGET)) {
      const fits = serializeContent({ type, blob: 'x'.repeat(budget - 40) }, budget)
      expect(JSON.parse(fits)).toHaveProperty('blob')
      const over = serializeContent({ blob: 'x'.repeat(budget + 1) }, budget)
      expect(JSON.parse(over)).toMatchObject({ truncated: true })
    }
    expect(CONTENT_BUDGET.request).toBeLessThanOrEqual(4_096)
  })
})
