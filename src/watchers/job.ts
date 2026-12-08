/**
 * Jobs: queue job events, from `QueueManager.listen` (RFC-0006 §12). The events carry ids, names,
 * timings and error codes, never job data, so nothing here can leak a payload.
 *
 * Worker lifecycle events (`queue.worker.*`) are not recorded: they are process health, not app
 * behaviour, and an idle worker would fill the table with heartbeats.
 *
 * @module
 */
import type { QueueEvent } from '@strutvane/framework/queue'
import type { NewEntry } from '../entry.ts'
import type { Redactor } from '../redact.ts'

/** The job events recorded, and the status each one is filed under. */
const STATUS: Readonly<Partial<Record<QueueEvent['type'], string>>> = Object.freeze({
  'queue.job.queued': 'queued',
  'queue.job.skipped': 'skipped',
  'queue.job.processed': 'processed',
  'queue.job.released': 'released',
  'queue.job.failed': 'failed',
  'queue.batch.finished': 'batch_finished',
})

/**
 * The entry for one queue event, or `undefined` for events that aren't recorded.
 *
 * @example
 * manager.listen((event) => { const entry = jobEntry(event, requestId, redactor); if (entry) recorder.record(entry) })
 */
export function jobEntry(
  event: QueueEvent,
  requestId: string | undefined,
  redactor: Redactor,
): NewEntry | undefined {
  const status = STATUS[event.type]
  if (status === undefined) return undefined
  // Names, reasons and codes are strings an app or a driver chose: redacted and cut like any text.
  const text = (value: string | undefined): string | null =>
    value === undefined ? null : redactor.text(value, 128)
  const job = text(event.job)
  const name = job ?? (event.batchId === undefined ? 'job' : 'batch')
  return {
    type: 'job',
    requestId,
    status,
    durationMs: event.durationMs,
    summary: `${status} ${name}`.slice(0, 255),
    content: {
      event: event.type,
      connection: text(event.connection),
      queue: text(event.queue),
      job,
      jobId: text(event.jobId),
      batchId: text(event.batchId),
      attempt: event.attempt ?? null,
      durationMs: event.durationMs ?? null,
      delaySeconds: event.delaySeconds ?? null,
      errorCode: text(event.errorCode),
      reason: text(event.reason),
    },
  }
}
