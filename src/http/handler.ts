/**
 * The read-only JSON API:
 *
 * | Method | Path | Answer |
 * |---|---|---|
 * | GET | `{path}/api/entries?type=&status=&request_id=&cursor=&limit=` | `{ data: Entry[], meta: { page: { size, hasMore, nextCursor? } }, next_cursor }`, newest first |
 * | GET | `{path}/api/entries/{id}` | `{ data: Entry }` |
 *
 * Every request under `{path}` is checked by the access rules (`src/access.ts`) **first**. A
 * caller who is not admitted gets `undefined`: the provider then lets the request through, so
 * the app's own 404 answers and a hidden inspector can't be told from a path that doesn't exist.
 * Admitted callers get JSON or an RFC 9457 problem.
 *
 * The list answers the framework's `ListResult` shape (`meta.page`, RFC-0016 §3.5), which the
 * admin screen (`table-timeline`) reads. `next_cursor` is the 0.1 member, kept (deprecated) so
 * 0.1 clients keep paging; it always equals `meta.page.nextCursor`, or `null` on the last page.
 *
 * Reads run inside `withoutRecording`, so browsing the inspector never records itself.
 *
 * @module
 */
import type { Logger } from '@strutvane/framework/contracts'
import { admits, type InspectorAccessContext, type InspectorGate } from '../access.ts'
import { isInspectorError } from '../errors.ts'
import { inspectorMessage } from '../messages.ts'
import { withoutRecording } from '../recorder.ts'
import type { InspectorSettings } from '../settings.ts'
import type { EntryStore } from '../store/store.ts'
import { ENTRY_ID, parseListQuery } from './query.ts'
import { json, problem, problemFrom } from './respond.ts'

/**
 * What the handler needs.
 *
 * @example
 * createInspectorHandler({ settings, store: () => store, gate: () => undefined, environment: 'local', trustedProxies: 0, logger })
 */
export interface InspectorHandlerOptions {
  readonly settings: Pick<InspectorSettings, 'path' | 'local'>
  readonly store: () => EntryStore
  /** The app's gate, looked up per request (so a gate bound late is used). */
  readonly gate: () => InspectorGate | undefined
  readonly environment: string
  /** How many proxies the app trusts (TRUST_PROXY); local mode needs 0. */
  readonly trustedProxies: number
  readonly logger: Logger
}

/**
 * The handler.
 *
 * @example
 * if (handler.matches(request)) return await handler.serve(request, context)
 */
export interface InspectorHandler {
  /** Is this request under the inspector's path? */
  matches(request: Request): boolean
  /** Answer it, or `undefined` when the caller may not see the inspector (hidden). */
  serve(request: Request, context: InspectorAccessContext): Promise<Response | undefined>
  /**
   * Would {@link serve} admit this caller? The access rules of `src/access.ts` with this app's
   * gate, mode and proxies. The admin screen's `visible` check uses it, so the screen is never
   * shown when the API would refuse.
   */
  admitted(request: Request, context: InspectorAccessContext): Promise<boolean>
}

/**
 * Create the handler (see the module docs).
 *
 * @example
 * const handler = createInspectorHandler(options)
 */
export function createInspectorHandler(options: InspectorHandlerOptions): InspectorHandler {
  const prefix = options.settings.path
  const entries = `${prefix}/api/entries`
  const log = options.logger.child({ module: 'inspector' })

  const matches = (request: Request): boolean => {
    const path = new URL(request.url).pathname
    return path === prefix || path.startsWith(`${prefix}/`)
  }

  const admitted = (request: Request, context: InspectorAccessContext): Promise<boolean> =>
    admits({
      gate: options.gate(),
      local: options.settings.local,
      environment: options.environment,
      trustedProxies: options.trustedProxies,
      request,
      context,
    })

  const serve = async (
    request: Request,
    context: InspectorAccessContext,
  ): Promise<Response | undefined> => {
    if (!matches(request)) return undefined
    const url = new URL(request.url)
    if (!(await admitted(request, context))) return undefined
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return problem('inspector_method_not_allowed', undefined, { allow: 'GET, HEAD' })
    try {
      if (url.pathname === entries) {
        const query = parseListQuery(url.searchParams)
        const page = await read(() => options.store().list(query))
        if (page instanceof Response) return page
        return json(200, {
          data: page.data,
          meta: {
            page: {
              size: query.limit,
              hasMore: page.nextCursor !== null,
              ...(page.nextCursor === null ? {} : { nextCursor: page.nextCursor }),
            },
          },
          next_cursor: page.nextCursor,
        })
      }
      if (url.pathname.startsWith(`${entries}/`)) {
        const id = url.pathname.slice(entries.length + 1)
        if (url.search !== '')
          return problem(
            'inspector_invalid_query',
            inspectorMessage('inspector.query.no_parameters'),
          )
        if (!ENTRY_ID.test(id)) return problem('inspector_not_found')
        const entry = await read(() => options.store().find(id))
        if (entry instanceof Response) return entry
        return entry === undefined ? problem('inspector_not_found') : json(200, { data: entry })
      }
      return problem('inspector_not_found', inspectorMessage('inspector.query.unknown_path'))
    } catch (error) {
      if (isInspectorError(error)) return problemFrom(error)
      log.error('inspector: request failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
      return problem('inspector_internal_error')
    }
  }

  /** Run a store read; a failing database answers 503 (most often: the migration wasn't run). */
  const read = async <T>(fn: () => Promise<T>): Promise<T | Response> => {
    try {
      return await withoutRecording(fn)
    } catch (error) {
      // Name only: database messages can quote data.
      log.warn('inspector: reading entries failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
      return problem('inspector_unavailable')
    }
  }

  return { matches, serve, admitted }
}
