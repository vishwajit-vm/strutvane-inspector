/**
 * The recorder: watchers hand it redacted entries, it buffers them and writes them in batches,
 * then prunes.
 *
 * Design rules, each one a failure scenario named up front:
 *
 * - **Never slow down or break the observed code.** `record()` is synchronous, allocation-light
 *   and never throws; writes happen on a timer (`flushMs`), off the request path.
 * - **Bounded memory.** At most `bufferLimit` entries wait; more are dropped and counted, and the
 *   next flush logs the count once (a request loop can't exhaust the heap).
 * - **Bounded storage.** After a flush, every `pruneEveryMs` or as soon as more than a slack
 *   (a tenth of `maxEntries`, at least 100) rows arrived, rows older than the retention are
 *   deleted, then all but the newest `maxEntries`.
 * - **No self-amplification.** Flushes and prunes run inside {@link withoutRecording}; the query
 *   watcher ignores everything that runs there, so the inspector's own SQL is never recorded.
 * - **A row the database refuses** loses only itself: a failed batch is retried row by row.
 * - **A failing database** (table missing, connection down) loses that batch, logs a warning at
 *   most once a minute (names and codes only, never messages, which can quote data) and keeps
 *   the app running.
 *
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Logger } from '@strutvane/framework/contracts'
import { uuidv7 } from '@strutvane/framework/core'
import type { NewEntry } from './entry.ts'
import type { EntryRow, EntryStore } from './store/store.ts'

const guard = new AsyncLocalStorage<true>()

/**
 * Run `fn` without recording anything it does (its SQL, its exceptions). The recorder wraps its
 * own writes in it, and so does the API handler around its reads.
 *
 * @example
 * await withoutRecording(() => store.list({ limit: 50 }))
 */
export function withoutRecording<T>(fn: () => T): T {
  return guard.run(true, fn)
}

/**
 * Is the current async call chain inside {@link withoutRecording}?
 *
 * @example
 * if (isRecordingSuppressed()) return
 */
export function isRecordingSuppressed(): boolean {
  return guard.getStore() === true
}

/**
 * What the recorder needs.
 *
 * @example
 * new Recorder({ store, logger, now: () => clock.now(), flushMs: 1000, bufferLimit: 1000, retentionMs: 86_400_000, maxEntries: 10_000, pruneEveryMs: 60_000 })
 */
export interface RecorderOptions {
  readonly store: EntryStore
  readonly logger: Logger
  /** Epoch milliseconds (the app clock). */
  readonly now: () => number
  readonly flushMs: number
  readonly bufferLimit: number
  readonly retentionMs: number
  readonly maxEntries: number
  readonly pruneEveryMs: number
  /** Entry ids. Default: the framework's UUIDv7. */
  readonly ids?: () => string
}

/** Least milliseconds between two "write failed" warnings. */
const WARN_EVERY_MS = 60_000

/**
 * The recorder (see the module docs).
 *
 * @example
 * const recorder = new Recorder(options)
 * recorder.start()
 * recorder.record({ type: 'query', summary: 'select 1', content: { sql: 'select 1' } })
 * await recorder.stop()
 */
export class Recorder {
  readonly #options: RecorderOptions
  readonly #ids: () => string
  #buffer: EntryRow[] = []
  #dropped = 0
  #timer: ReturnType<typeof setInterval> | undefined
  #flushing: Promise<void> | undefined
  #lastPrune = Number.NEGATIVE_INFINITY
  #sincePrune = 0
  #lastWarn = Number.NEGATIVE_INFINITY
  #stopped = false

  constructor(options: RecorderOptions) {
    this.#options = options
    this.#ids = options.ids ?? uuidv7
  }

  /** Entries waiting to be written. */
  get pending(): number {
    return this.#buffer.length
  }

  /** Entries dropped because the buffer was full, since the last flush. */
  get dropped(): number {
    return this.#dropped
  }

  /**
   * Buffer one entry. Never throws; ignored after {@link stop} and inside
   * {@link withoutRecording}.
   */
  record(entry: NewEntry): void {
    if (this.#stopped || isRecordingSuppressed()) return
    if (this.#buffer.length >= this.#options.bufferLimit) {
      this.#dropped++
      return
    }
    try {
      this.#buffer.push({
        id: this.#ids(),
        type: entry.type,
        // The column holds 64 characters; the framework accepts longer request ids.
        requestId: entry.requestId === undefined ? null : entry.requestId.slice(0, 64),
        status: entry.status === undefined ? null : entry.status.slice(0, 32),
        durationMs:
          entry.durationMs === undefined || !Number.isFinite(entry.durationMs)
            ? null
            : Math.max(0, Math.round(entry.durationMs)),
        summary: entry.summary,
        content: entry.content,
        createdAt: this.#options.now(),
      })
    } catch (error) {
      this.#warn('record', error)
    }
  }

  /** Start the flush timer (unref'd: it never keeps the process alive). */
  start(): void {
    if (this.#timer !== undefined || this.#stopped) return
    this.#timer = setInterval(() => {
      void this.flush()
    }, this.#options.flushMs)
    this.#timer.unref()
  }

  /**
   * Write everything buffered now, then prune if it is due. Concurrent calls share one write.
   * Never rejects.
   */
  flush(): Promise<void> {
    if (this.#flushing !== undefined) return this.#flushing
    const run = withoutRecording(() => this.#write()).finally(() => {
      this.#flushing = undefined
    })
    this.#flushing = run
    return run
  }

  /** Stop the timer and write what is left. Later entries are ignored. */
  async stop(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
    await this.flush()
    this.#stopped = true
  }

  async #write(): Promise<void> {
    const batch = this.#buffer
    this.#buffer = []
    const dropped = this.#dropped
    this.#dropped = 0
    if (dropped > 0) {
      this.#options.logger.warn('inspector: entries dropped, the buffer was full', {
        module: 'inspector',
        dropped,
        bufferLimit: this.#options.bufferLimit,
      })
    }
    // Bounded batches keep one INSERT well under every engine's parameter limit (8 per row).
    for (let i = 0; i < batch.length; i += 100) {
      this.#sincePrune += await this.#insert(batch.slice(i, i + 100))
    }
    const now = this.#options.now()
    // Prune on the clock, and also as soon as enough rows arrived to pass maxEntries by the
    // slack (a burst can't grow the table far past its bound between two timed prunes).
    const slack = Math.max(100, Math.ceil(this.#options.maxEntries / 10))
    if (now - this.#lastPrune < this.#options.pruneEveryMs && this.#sincePrune <= slack) return
    this.#lastPrune = now
    this.#sincePrune = 0
    try {
      await this.#options.store.prune({
        before: now - this.#options.retentionMs,
        keep: this.#options.maxEntries,
      })
    } catch (error) {
      this.#warn('prune', error)
    }
  }

  /**
   * Insert one batch; returns how many rows were written. When the batch fails, the rows are
   * retried one by one so a single row the database refuses loses only itself. Three failures
   * in a row with no success mean the database itself is failing (table missing, connection
   * down): the rest of the batch is dropped instead of retried row after row.
   */
  async #insert(rows: readonly EntryRow[]): Promise<number> {
    try {
      await this.#options.store.insert(rows)
      return rows.length
    } catch (error) {
      if (rows.length === 1) {
        this.#warn('write', error)
        return 0
      }
    }
    let written = 0
    let failedInARow = 0
    let firstError: unknown
    for (const row of rows) {
      try {
        await this.#options.store.insert([row])
        written++
        failedInARow = 0
      } catch (error) {
        firstError ??= error
        failedInARow++
        if (failedInARow >= 3 && written === 0) break
      }
    }
    if (firstError !== undefined) this.#warn('write', firstError, rows.length - written)
    return written
  }

  #warn(step: string, error: unknown, droppedRows?: number): void {
    const now = this.#options.now()
    if (now - this.#lastWarn < WARN_EVERY_MS) return
    this.#lastWarn = now
    // Name and code only: database messages can quote the data being written.
    this.#options.logger.warn(`inspector: ${step} failed`, {
      module: 'inspector',
      error: error instanceof Error ? error.name : typeof error,
      ...(errorCode(error) === undefined ? {} : { code: errorCode(error) }),
      ...(droppedRows === undefined ? {} : { droppedRows }),
      hint: 'Run node strut migrate (the inspector_entries table) and check the database connection.',
    })
  }
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' || typeof code === 'number'
    ? String(code).slice(0, 64)
    : undefined
}
