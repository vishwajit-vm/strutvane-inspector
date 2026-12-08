/**
 * Exceptions: errors the app's exception handler reports.
 *
 * A provider can't add an exception reporter today (`ExceptionsConfig` is app-only: RFC §8,
 * framework gaps), so the app registers {@link inspectorReporter} once in `bootstrap/app.ts`:
 *
 * ```ts
 * .withExceptions((exceptions) => {
 *   exceptions.report(inspectorReporter)
 * })
 * ```
 *
 * The reporter finds the recorder through a module-level slot the provider fills at boot and
 * empties at shutdown. While the inspector is off the slot is empty and the reporter does nothing
 * (and returns `undefined`, so the framework's own logging always continues).
 *
 * Kept: class name, code, message and stack through the framework's `serializeError` (which runs
 * the secret patterns), token-like path segments masked, and then the inspector's redactor (the
 * app's keys, size bounds), the route template (or the masked path)
 * and the request id. Request bodies are never read.
 *
 * @module
 */
import type { ExceptionReporter } from '@strutvane/framework'
import { serializeError } from '@strutvane/framework/core'
import type { NewEntry } from '../entry.ts'
import type { Redactor } from '../redact.ts'
import { maskPath, maskPathsInText } from './url.ts'

/** What the exception handler tells a reporter about the request (the framework's type). */
export type ExceptionInfo = Parameters<ExceptionReporter>[1]

/** Where reported exceptions go while the inspector runs. */
type Sink = (error: unknown, info: ExceptionInfo) => void

let sink: Sink | undefined

/**
 * Point {@link inspectorReporter} at a recorder (the provider does this at boot), or detach it
 * with `undefined` (at shutdown). With `only`, the slot changes only while it still holds that
 * sink, so an app shutting down never detaches a second app's recorder in the same process.
 *
 * @example
 * setExceptionSink((error, info) => recorder.record(exceptionEntry(error, info, redactor)))
 */
export function setExceptionSink(next: Sink | undefined, only?: Sink): void {
  if (only !== undefined && sink !== only) return
  sink = next
}

/**
 * The exception reporter to add in `bootstrap/app.ts` (see the module docs). Never throws and
 * never stops the default logging.
 *
 * @example
 * .withExceptions((exceptions) => { exceptions.report(inspectorReporter) })
 */
export const inspectorReporter: ExceptionReporter = (error, info) => {
  try {
    sink?.(error, info)
  } catch {
    // Recording must never change how the app reports errors.
  }
  return undefined
}

/**
 * The entry for one reported error.
 *
 * @example
 * recorder.record(exceptionEntry(error, info, redactor))
 */
export function exceptionEntry(error: unknown, info: ExceptionInfo, redactor: Redactor): NewEntry {
  const serialized =
    error instanceof Error
      ? serializeError(error)
      : { name: typeof error, message: redactor.text(String(error), 500) }
  const name = redactor.text(serialized.name, 128)
  const message = redactor.text(maskPathsInText(serialized.message), 2_000)
  const stack =
    'stack' in serialized && typeof serialized.stack === 'string'
      ? redactor.text(maskPathsInText(serialized.stack), 8_000)
      : null
  const code =
    'code' in serialized && typeof serialized.code === 'string'
      ? redactor.text(serialized.code, 128)
      : null
  const method = info?.request.method.toUpperCase().slice(0, 16)
  // The route template when matched, else the path with token-like segments masked.
  const path =
    info === undefined
      ? undefined
      : (info.route?.uri ?? redactor.text(maskPath(new URL(info.request.url).pathname), 2_000))
  return {
    type: 'exception',
    requestId: info?.requestId,
    ...(code === null ? {} : { status: code.slice(0, 32) }),
    summary: `${name}: ${message}`,
    content: {
      name,
      message,
      code,
      stack,
      route: info?.route?.uri ?? null,
      method: method ?? null,
      path: path ?? null,
    },
  }
}
