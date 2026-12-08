/**
 * The recorder: batching, the bounded buffer, suppression of its own work, pruning cadence, and
 * failing stores (the app must keep running, warnings rate-limited, no data in logs).
 */
import { Connection, sql, sqliteDriver } from '@strutvane/framework/database'
import { describe, expect, it, vi } from 'vitest'
import type { NewEntry } from '../src/entry.ts'
import { isRecordingSuppressed, Recorder, withoutRecording } from '../src/recorder.ts'
import {
  DatabaseEntryStore,
  type EntryPage,
  type EntryRow,
  type EntryStore,
  type PruneBounds,
} from '../src/store/store.ts'
import { createInspectorTables } from '../src/store/tables.ts'
import { MemoryLogger, onCleanup, StepClock } from './helpers/app.ts'

class FakeStore implements EntryStore {
  readonly rows: EntryRow[] = []
  readonly prunes: PruneBounds[] = []
  failInsert: unknown = undefined
  failPrune: unknown = undefined
  async insert(rows: readonly EntryRow[]): Promise<void> {
    if (this.failInsert !== undefined) throw this.failInsert
    this.rows.push(...rows)
  }
  async list(): Promise<EntryPage> {
    return { data: [], nextCursor: null }
  }
  async find(): Promise<undefined> {
    return undefined
  }
  async prune(bounds: PruneBounds): Promise<number> {
    if (this.failPrune !== undefined) throw this.failPrune
    this.prunes.push(bounds)
    return 0
  }
}

const entry = (summary = 'select 1'): NewEntry => ({ type: 'query', summary, content: { summary } })

function make(over: Partial<ConstructorParameters<typeof Recorder>[0]> = {}) {
  const store = new FakeStore()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  const recorder = new Recorder({
    store,
    logger,
    now: () => clock.now(),
    flushMs: 50,
    bufferLimit: 3,
    retentionMs: 3_600_000,
    maxEntries: 100,
    pruneEveryMs: 60_000,
    ...over,
  })
  onCleanup(() => recorder.stop())
  return { store, logger, clock, recorder }
}

describe('Recorder', () => {
  it('buffers entries and writes them in one flush, with ids and app-clock times', async () => {
    const { store, recorder, clock } = make()
    recorder.record({ ...entry(), requestId: 'r1', status: 'slow', durationMs: 2.6 })
    recorder.record({ ...entry('b'), durationMs: Number.NaN })
    expect(recorder.pending).toBe(2)
    await recorder.flush()
    expect(recorder.pending).toBe(0)
    expect(store.rows).toHaveLength(2)
    expect(store.rows[0]).toMatchObject({
      requestId: 'r1',
      status: 'slow',
      durationMs: 3,
      createdAt: clock.now(),
    })
    expect(store.rows[1]).toMatchObject({ requestId: null, status: null, durationMs: null })
    expect(store.rows[0]?.id).not.toBe(store.rows[1]?.id)
  })

  it('drops entries beyond the buffer limit, counts them and warns once at the next flush', async () => {
    const { store, recorder, logger } = make()
    for (let i = 0; i < 10; i++) recorder.record(entry(String(i)))
    expect(recorder.pending).toBe(3)
    expect(recorder.dropped).toBe(7)
    await recorder.flush()
    expect(store.rows).toHaveLength(3)
    expect(recorder.dropped).toBe(0)
    expect(logger.entries.find((e) => e.message.includes('dropped'))?.fields).toMatchObject({
      dropped: 7,
    })
  })

  it('records nothing inside withoutRecording', async () => {
    const { recorder } = make()
    expect(isRecordingSuppressed()).toBe(false)
    withoutRecording(() => {
      expect(isRecordingSuppressed()).toBe(true)
      recorder.record(entry())
    })
    await withoutRecording(async () => {
      await Promise.resolve()
      recorder.record(entry())
    })
    expect(recorder.pending).toBe(0)
  })

  it('prunes after a flush at most every pruneEveryMs, with both bounds', async () => {
    const { store, recorder, clock } = make()
    await recorder.flush()
    expect(store.prunes).toEqual([{ before: clock.now() - 3_600_000, keep: 100 }])
    clock.advance(1_000)
    await recorder.flush()
    expect(store.prunes).toHaveLength(1)
    clock.advance(60_000)
    await recorder.flush()
    expect(store.prunes).toHaveLength(2)
  })

  it('survives a failing store: warns at most once a minute, names and codes only', async () => {
    const { store, recorder, logger, clock } = make()
    store.failInsert = Object.assign(new Error('insert failed for password=hunter2'), {
      code: 'SQLITE_ERROR',
    })
    recorder.record(entry())
    await expect(recorder.flush()).resolves.toBeUndefined()
    recorder.record(entry())
    await recorder.flush()
    const warnings = logger.entries.filter((e) => e.message === 'inspector: write failed')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.fields).toMatchObject({ error: 'Error', code: 'SQLITE_ERROR' })
    expect(JSON.stringify(logger.entries)).not.toContain('hunter2')
    store.failInsert = undefined
    store.failPrune = 'boom'
    clock.advance(61_000)
    await recorder.flush()
    expect(logger.entries.at(-1)).toMatchObject({
      message: 'inspector: prune failed',
      fields: { error: 'string' },
    })
  })

  it('shares one write between concurrent flushes', async () => {
    const { store, recorder } = make()
    recorder.record(entry())
    await Promise.all([recorder.flush(), recorder.flush()])
    expect(store.rows).toHaveLength(1)
  })

  it('flushes on its timer, and ignores entries after stop', async () => {
    vi.useFakeTimers()
    try {
      const { store, recorder } = make()
      recorder.start()
      recorder.start() // idempotent
      recorder.record(entry())
      await vi.advanceTimersByTimeAsync(60)
      expect(store.rows).toHaveLength(1)
      await recorder.stop()
      recorder.record(entry())
      recorder.start()
      expect(recorder.pending).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes in batches of 100 and never records its own SQL', async () => {
    const connection = new Connection(sqliteDriver(':memory:'))
    onCleanup(() => connection.close())
    await createInspectorTables(connection)
    const seen: string[] = []
    connection.onQuery((event) => {
      if (!isRecordingSuppressed()) seen.push(event.sql)
    })
    const { recorder } = make({
      store: new DatabaseEntryStore(() => connection),
      bufferLimit: 1_000,
      maxEntries: 1_000,
    })
    for (let i = 0; i < 250; i++) recorder.record(entry(String(i)))
    await recorder.flush()
    const count = await connection.run(sql`SELECT COUNT(*) AS n FROM inspector_entries`)
    expect(Number(count.rows[0]?.['n'])).toBe(250)
    expect(
      seen.filter((s) => s.includes('inspector_entries') && !s.startsWith('SELECT COUNT')),
    ).toEqual([])
  })
})

describe('Recorder: one bad row, bursts and long ids', () => {
  it('cuts request ids to the column size and statuses to 32', async () => {
    const { store, recorder } = make()
    recorder.record({ ...entry(), requestId: 'r'.repeat(128), status: 's'.repeat(80) })
    await recorder.flush()
    expect(store.rows[0]?.requestId).toHaveLength(64)
    expect(store.rows[0]?.status).toHaveLength(32)
  })

  it('a row the store refuses loses only itself; the rest of the batch is written', async () => {
    const { store, recorder, logger } = make({ bufferLimit: 50 })
    const insert = store.insert.bind(store)
    store.insert = async (rows) => {
      if (rows.some((row) => row.summary === 'bad'))
        throw Object.assign(new Error('too long'), { code: '22001' })
      await insert(rows)
    }
    for (const summary of ['a', 'bad', 'b', 'c']) recorder.record(entry(summary))
    await recorder.flush()
    expect(store.rows.map((row) => row.summary)).toEqual(['a', 'b', 'c'])
    expect(
      logger.entries.find((e) => e.message === 'inspector: write failed')?.fields,
    ).toMatchObject({ code: '22001', droppedRows: 1 })
  })

  it('stops retrying row by row when the database itself is failing', async () => {
    const { store, recorder } = make({ bufferLimit: 50 })
    let calls = 0
    store.insert = async () => {
      calls++
      throw new Error('no such table')
    }
    for (let i = 0; i < 40; i++) recorder.record(entry(String(i)))
    await recorder.flush()
    expect(calls).toBe(4) // the batch, then three rows
  })

  it('prunes early once a burst passes the slack, without pruning on every flush', async () => {
    const { store, recorder, clock } = make({ bufferLimit: 1_000, maxEntries: 100 })
    await recorder.flush() // first prune (time)
    clock.advance(1_000)
    for (let i = 0; i < 100; i++) recorder.record(entry(String(i)))
    await recorder.flush()
    expect(store.prunes).toHaveLength(1) // 100 rows: not past the slack (100)
    recorder.record(entry('one more'))
    await recorder.flush()
    expect(store.prunes).toHaveLength(2) // 101 since the last prune
    recorder.record(entry('next'))
    await recorder.flush()
    expect(store.prunes).toHaveLength(2)
  })
})
