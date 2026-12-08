/**
 * The API's query parser: every documented parameter, every refusal, and a fuzz proving it only
 * ever returns a valid query or throws `inspector_invalid_query` (never echoing the value).
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { isInspectorError } from '../src/errors.ts'
import { DEFAULT_LIMIT, MAX_LIMIT, parseListQuery } from '../src/http/query.ts'

const parse = (query: string) => parseListQuery(new URLSearchParams(query))
const ID = '01937e2a-0000-7000-8000-00000000000a'

describe('parseListQuery', () => {
  it('defaults to the first page of everything', () => {
    expect(parse('')).toEqual({ limit: DEFAULT_LIMIT })
  })

  it('reads every parameter', () => {
    expect(
      parse(`type=query&status=slow&request_id=req-1:a.b&cursor=${ID}&limit=${MAX_LIMIT}`),
    ).toEqual({
      type: 'query',
      status: 'slow',
      requestId: 'req-1:a.b',
      cursor: ID,
      limit: MAX_LIMIT,
    })
  })

  it.each([
    'type=mail',
    'status=a%20b',
    `status=${'x'.repeat(33)}`,
    'request_id=a/b',
    'cursor=1',
    `cursor=${ID.toUpperCase()}`,
    'limit=0',
    'limit=101',
    'limit=-1',
    'limit=1e2',
    'limit=',
    'order=asc',
    'type=query&type=job',
    "status=' OR 1=1 --",
  ])('refuses %s', (query) => {
    try {
      parse(query)
      expect.unreachable()
    } catch (error) {
      expect(isInspectorError(error)).toBe(true)
      expect((error as Error & { code: string }).code).toBe('inspector_invalid_query')
    }
  })

  it('only ever returns a valid query or an inspector error, never echoing input (fuzz)', () => {
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.constantFrom('type', 'status', 'request_id', 'cursor', 'limit', 'x'),
          fc.string({ maxLength: 40 }),
        ),
        (params) => {
          const search = new URLSearchParams(params)
          try {
            const query = parseListQuery(search)
            expect(query.limit).toBeGreaterThanOrEqual(1)
            expect(query.limit).toBeLessThanOrEqual(MAX_LIMIT)
          } catch (error) {
            expect(isInspectorError(error)).toBe(true)
            for (const value of Object.values(params)) {
              if (value.length > 12) expect((error as Error).message).not.toContain(value)
            }
          }
        },
      ),
    )
  })
})
