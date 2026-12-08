/**
 * Strict parsing of the API's query string. Every parameter has a fixed shape; anything else is
 * `400 inspector_invalid_query`, so nothing unexpected reaches SQL (which is parameterised
 * anyway) and a typo in a filter is an error, not a silently unfiltered list.
 *
 * @module
 */
import { isEntryType } from '../entry.ts'
import { InspectorError } from '../errors.ts'
import type { ListQuery } from '../store/store.ts'

/** Entries per page when `limit` is not given. */
export const DEFAULT_LIMIT = 50
/** Most entries per page. */
export const MAX_LIMIT = 100

const KNOWN = new Set(['type', 'status', 'request_id', 'cursor', 'limit'])
const STATUS = /^[A-Za-z0-9_.-]{1,32}$/
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/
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
    if (!KNOWN.has(key)) invalid('unknown parameter (use type, status, request_id, cursor, limit)')
  }
  for (const key of KNOWN) {
    if (params.getAll(key).length > 1) invalid(`${key} may be given once`)
  }
  const type = params.get('type') ?? undefined
  if (type !== undefined && !isEntryType(type))
    invalid('type must be request, query, exception, job or notification')
  const status = params.get('status') ?? undefined
  if (status !== undefined && !STATUS.test(status))
    invalid('status must be 1 to 32 of A-Z a-z 0-9 _ . -')
  const requestId = params.get('request_id') ?? undefined
  if (requestId !== undefined && !REQUEST_ID.test(requestId))
    invalid('request_id must be 1 to 64 of A-Z a-z 0-9 . _ : -')
  const cursor = params.get('cursor') ?? undefined
  if (cursor !== undefined && !ENTRY_ID.test(cursor)) invalid('cursor must be an entry id')
  const rawLimit = params.get('limit') ?? undefined
  let limit = DEFAULT_LIMIT
  if (rawLimit !== undefined) {
    if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > MAX_LIMIT)
      invalid(`limit must be 1 to ${MAX_LIMIT}`)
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

function invalid(message: string): never {
  throw new InspectorError('inspector_invalid_query', message)
}
