/**
 * Strict parsing of the API's query string. Every parameter has a fixed shape; anything else is
 * `400 inspector_invalid_query`, so nothing unexpected reaches SQL (which is parameterised
 * anyway) and a typo in a filter is an error, not a silently unfiltered list.
 *
 * @module
 */
import { isEntryType } from '../entry.ts'
import { InspectorError } from '../errors.ts'
import { inspectorMessage } from '../messages.ts'
import type { ListQuery } from '../store/store.ts'

/** Entries per page when `limit` is not given. */
export const DEFAULT_LIMIT = 50
/** Most entries per page. */
export const MAX_LIMIT = 100

const KNOWN = new Set(['type', 'status', 'request_id', 'cursor', 'limit'])
/** Longest `status` filter value (the screen's text filter uses the same cap). */
export const STATUS_MAX = 32
/** Longest `request_id` filter value (the screen's text filter uses the same cap). */
export const REQUEST_ID_MAX = 64
const STATUS = new RegExp(`^[A-Za-z0-9_.-]{1,${STATUS_MAX}}$`)
const REQUEST_ID = new RegExp(`^[A-Za-z0-9._:-]{1,${REQUEST_ID_MAX}}$`)
/** An entry id: a UUID (the recorder writes UUIDv7). */
export const ENTRY_ID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Parse the list endpoint's query.
 *
 * @throws InspectorError `inspector_invalid_query` naming the parameter (never echoing its value)
 *
 * @example
 * parseListQuery(new URLSearchParams('type=query&limit=20')) // { type: 'query', limit: 20 }
 */
export function parseListQuery(params: URLSearchParams): ListQuery {
  for (const key of params.keys()) {
    if (!KNOWN.has(key)) invalid('inspector.query.unknown_parameter')
  }
  for (const key of KNOWN) {
    if (params.getAll(key).length > 1)
      invalid('inspector.query.repeated_parameter', { parameter: key })
  }
  const type = params.get('type') ?? undefined
  if (type !== undefined && !isEntryType(type)) invalid('inspector.query.type')
  const status = params.get('status') ?? undefined
  if (status !== undefined && !STATUS.test(status))
    invalid('inspector.query.status', { max: STATUS_MAX })
  const requestId = params.get('request_id') ?? undefined
  if (requestId !== undefined && !REQUEST_ID.test(requestId))
    invalid('inspector.query.request_id', { max: REQUEST_ID_MAX })
  const cursor = params.get('cursor') ?? undefined
  if (cursor !== undefined && !ENTRY_ID.test(cursor)) invalid('inspector.query.cursor')
  const rawLimit = params.get('limit') ?? undefined
  let limit = DEFAULT_LIMIT
  if (rawLimit !== undefined) {
    if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > MAX_LIMIT)
      invalid('inspector.query.limit', { max: MAX_LIMIT })
    limit = Number(rawLimit)
  }
  return {
    limit,
    ...(type === undefined ? {} : { type }),
    ...(status === undefined ? {} : { status }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(cursor === undefined ? {} : { cursor }),
  }
}

/** Throw `inspector_invalid_query` with the catalog text of `key` as the detail. */
function invalid(key: string, params: Readonly<Record<string, string | number>> = {}): never {
  throw new InspectorError('inspector_invalid_query', inspectorMessage(key, params))
}
