/**
 * The watchers' entry builders, attack-style: secrets planted in every input must not survive,
 * credential headers are refused even when an app asks for them, bindings never stored.
 */
import type { QueueEvent } from '@strutvane/framework/queue'
import { describe, expect, it } from 'vitest'
import { createRedactor } from '../src/redact.ts'
import { exceptionEntry, inspectorReporter, setExceptionSink } from '../src/watchers/exception.ts'
import { jobEntry } from '../src/watchers/job.ts'
import { notificationEntry } from '../src/watchers/notification.ts'
import { MAX_SQL, queryEntry, stripLiterals } from '../src/watchers/query.ts'
import {
  DEFAULT_HEADERS,
  headerAllowList,
  REFUSED_HEADERS,
  requestEntry,
} from '../src/watchers/request.ts'
import { isTokenLike, maskPath, maskPathsInText, originOf } from '../src/watchers/url.ts'

const redactor = createRedactor({ extraKeys: ['email'] })
/**
 * The `QueryEvent` fields framework 0.7 added (RFC-0042 O1: `startedAt`, `connection`). Spread in, so
 * the fakes type-check on 0.7 and on the 0.5/0.6 dev dependency, whose `QueryEvent` lacks them.
 */
const QUERY_07 = { startedAt: 0, connection: 'default' }
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'

describe('requestEntry', () => {
  it('keeps allow-listed headers, refuses credential headers even when listed, redacts the query', () => {
    const request = new Request(
      `http://localhost/users/${JWT}?api_key=k-123456&email=a@b.c&tag=x&tag=y`,
      {
        headers: {
          authorization: 'Bearer abcdefghijklmnop',
          cookie: 'session=s3cr3t-cookie',
          'x-api-key': 'k-abcdef',
          'user-agent': 'vitest',
          'x-tenant': 'acme',
          referer: 'https://u:p4ssw0rd@example.com/',
        },
      },
    )
    const entry = requestEntry(
      { request, status: 201, durationMs: 4, route: undefined, requestId: 'req-1', actorId: 'u-1' },
      redactor,
      headerAllowList(['x-tenant', 'Authorization', 'cookie']),
    )
    const text = JSON.stringify(entry)
    for (const secret of [
      'abcdefghijklmnop',
      's3cr3t-cookie',
      'k-abcdef',
      'k-123456',
      'a@b.c',
      'p4ssw0rd',
      JWT,
    ])
      expect(text).not.toContain(secret)
    expect(entry).toMatchObject({
      type: 'request',
      status: '201',
      requestId: 'req-1',
      durationMs: 4,
    })
    expect(entry.content['headers']).toEqual({
      'user-agent': 'vitest',
      'x-tenant': 'acme',
      referer: 'https://example.com',
    })
    expect(entry.content['query']).toEqual({
      api_key: '[REDACTED]',
      email: '[REDACTED]',
      tag: ['x', 'y'],
    })
    expect(entry.summary.startsWith('GET /users/')).toBe(true)
  })

  it('prefers the route template in the summary', () => {
    const entry = requestEntry(
      {
        request: new Request('http://localhost/posts/42', { method: 'delete' }),
        status: 204,
        durationMs: undefined,
        route: '/posts/:id',
        requestId: 'r',
        actorId: undefined,
      },
      redactor,
      headerAllowList([]),
    )
    expect(entry.summary).toBe('DELETE /posts/:id')
    expect(entry.content['actorId']).toBeNull()
  })

  it('never lets a refused header into the allow-list', () => {
    const list = headerAllowList([
      ...REFUSED_HEADERS,
      ...REFUSED_HEADERS.map((h) => h.toUpperCase()),
    ])
    for (const refused of REFUSED_HEADERS) expect(list.has(refused)).toBe(false)
    for (const name of DEFAULT_HEADERS) expect(list.has(name)).toBe(true)
  })
})

describe('queryEntry', () => {
  const context = { requestId: 'req-1', slowMs: 100, redactor }

  it('keeps the SQL, never the bindings, and flags slow queries', () => {
    const entry = queryEntry(
      {
        ...QUERY_07,
        sql: 'SELECT *\n  FROM users WHERE login = ?',
        params: ['victim@example.com'],
        durationMs: 150,
      },
      context,
    )
    expect(entry).toMatchObject({
      type: 'query',
      status: 'slow',
      requestId: 'req-1',
      summary: 'SELECT * FROM users WHERE login = ?',
    })
    expect(entry?.content).toMatchObject({ bindings: 1, slow: true })
    expect(JSON.stringify(entry)).not.toContain('victim@example.com')
    const fast = queryEntry({ ...QUERY_07, sql: 'select 1', params: [], durationMs: 1 }, context)
    expect(fast?.status).toBeUndefined()
  })

  it('redacts secrets written into SQL literals and cuts long SQL', () => {
    const entry = queryEntry(
      {
        ...QUERY_07,
        sql: `UPDATE users SET password='hunter2' WHERE token = 'abc' -- ${'x'.repeat(5_000)}`,
        params: [],
        durationMs: 1,
      },
      context,
    )
    expect(JSON.stringify(entry)).not.toContain('hunter2')
    expect(String(entry?.content['sql']).length).toBeLessThan(MAX_SQL + 50)
  })

  it('skips the inspector’s own table', () => {
    expect(
      queryEntry(
        {
          ...QUERY_07,
          sql: 'INSERT INTO "inspector_entries" VALUES (?)',
          params: [],
          durationMs: 1,
        },
        context,
      ),
    ).toBeUndefined()
  })
})

describe('jobEntry', () => {
  const base: QueueEvent = {
    type: 'queue.job.failed',
    at: 1,
    connection: 'database',
    queue: 'default',
    job: 'send-mail',
    jobId: 'j1',
    attempt: 2,
    durationMs: 9,
    errorCode: 'timeout',
  }

  it('maps job events to statuses with ids and codes only', () => {
    expect(jobEntry(base, 'r1', redactor)).toMatchObject({
      type: 'job',
      status: 'failed',
      summary: 'failed send-mail',
      requestId: 'r1',
      durationMs: 9,
    })
    expect(jobEntry({ ...base, type: 'queue.job.queued' }, undefined, redactor)?.status).toBe(
      'queued',
    )
    expect(
      jobEntry(
        { type: 'queue.batch.finished', at: 1, connection: 'database', batchId: 'b1' },
        undefined,
        redactor,
      ),
    ).toMatchObject({ status: 'batch_finished', summary: 'batch_finished batch' })
    expect(
      jobEntry({ type: 'queue.job.processed', at: 1, connection: 'sync' }, undefined, redactor)
        ?.summary,
    ).toBe('processed job')
  })

  it('ignores worker lifecycle events', () => {
    for (const type of [
      'queue.worker.started',
      'queue.worker.idle',
      'queue.job.processing',
    ] as const)
      expect(jobEntry({ ...base, type }, undefined, redactor)).toBeUndefined()
  })
})

describe('notificationEntry', () => {
  it('summarises and redacts the event fields', () => {
    const entry = notificationEntry(
      'notification.failed',
      { channel: 'mail', notification: 'Invoice', email: 'a@b.c', token: 't' },
      undefined,
      redactor,
    )
    expect(entry).toMatchObject({
      type: 'notification',
      status: 'failed',
      summary: 'failed Invoice via mail',
    })
    expect(JSON.stringify(entry)).not.toContain('a@b.c')
    expect(notificationEntry('notification.sent', 'odd', undefined, redactor).summary).toBe(
      'sent notification',
    )
  })
})

describe('exceptionEntry and the reporter', () => {
  it('redacts message and stack, keeps class, code and route', () => {
    const error = Object.assign(new TypeError(`bad token ${JWT} for password=hunter2`), {
      code: 'E_BAD',
    })
    const request = new Request('http://localhost/pay?card=4111111111111111', { method: 'post' })
    const entry = exceptionEntry(
      error,
      {
        request,
        nonce: 'n',
        requestId: 'req-9',
        locale: 'en',
        wantsJson: true,
        route: { uri: '/pay', action: 'pay' },
      },
      redactor,
    )
    expect(entry).toMatchObject({ type: 'exception', requestId: 'req-9', status: 'E_BAD' })
    expect(entry.content).toMatchObject({
      name: 'TypeError',
      code: 'E_BAD',
      route: '/pay',
      method: 'POST',
      path: '/pay',
    })
    const text = JSON.stringify(entry)
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain(JWT)
    expect(text).not.toContain('4111111111111111')
  })

  it('records non-Error throws without a stack', () => {
    const entry = exceptionEntry('plain failure password=x', undefined, redactor)
    expect(entry.content).toMatchObject({ name: 'string', stack: null, path: null })
    expect(JSON.stringify(entry)).not.toContain('password=x')
  })

  it('the reporter is a no-op without a sink, survives a throwing sink, never stops logging', () => {
    setExceptionSink(undefined)
    expect(inspectorReporter(new Error('x'), undefined)).toBeUndefined()
    const seen: unknown[] = []
    const sink = (error: unknown) => {
      seen.push(error)
    }
    setExceptionSink(sink)
    inspectorReporter('e1', undefined)
    // Another app's shutdown must not detach this sink.
    setExceptionSink(undefined, () => undefined)
    inspectorReporter('e2', undefined)
    expect(seen).toEqual(['e1', 'e2'])
    setExceptionSink(() => {
      throw new Error('sink broke')
    })
    expect(inspectorReporter('e3', undefined)).toBeUndefined()
    setExceptionSink(undefined)
  })
})

describe('opaque values in paths', () => {
  const TOKEN = 'a3f9c0e17b2d4a6f8e1c0b9a7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e'
  const resetUrl = `http://localhost/reset-password/${TOKEN}?email=user%40example.com&token=${TOKEN}`

  it('records the route template when one matched', () => {
    const entry = requestEntry(
      {
        request: new Request(resetUrl),
        status: 200,
        durationMs: 1,
        route: '/reset-password/:token',
        requestId: 'r',
        actorId: undefined,
      },
      redactor,
      headerAllowList([]),
    )
    expect(entry.summary).toBe('GET /reset-password/:token')
    expect(JSON.stringify(entry)).not.toContain(TOKEN)
  })

  it('masks token-like segments when no route matched, and keeps only the referer origin', () => {
    const entry = requestEntry(
      {
        request: new Request(resetUrl, {
          headers: {
            referer: `https://mail.example.com/open/${TOKEN}?t=${TOKEN}`,
            origin: 'https://mail.example.com',
          },
        }),
        status: 404,
        durationMs: 1,
        route: undefined,
        requestId: 'r',
        actorId: undefined,
      },
      redactor,
      headerAllowList(['origin']),
    )
    expect(entry.summary).toBe('GET /reset-password/[REDACTED]')
    expect(entry.content['headers']).toEqual({
      referer: 'https://mail.example.com',
      origin: 'https://mail.example.com',
    })
    expect(JSON.stringify(entry)).not.toContain(TOKEN)
    expect(JSON.stringify(entry)).not.toContain('user@example.com')
  })

  it('drops a referer that is not a URL', () => {
    const entry = requestEntry(
      {
        request: new Request('http://localhost/', { headers: { referer: 'not a url' } }),
        status: 200,
        durationMs: 1,
        route: undefined,
        requestId: 'r',
        actorId: undefined,
      },
      redactor,
      headerAllowList([]),
    )
    expect(entry.content['headers']).toEqual({})
  })

  it('masks paths in exception records, their messages and stacks', () => {
    const error = new Error(`no handler for /reset-password/${TOKEN}`)
    error.stack = `Error: no handler for /verify/${TOKEN}\n    at handle (/app/src/routes.ts:10:5)`
    const entry = exceptionEntry(
      error,
      { request: new Request(resetUrl), nonce: 'n', requestId: 'r', locale: 'en', wantsJson: true },
      redactor,
    )
    expect(JSON.stringify(entry)).not.toContain(TOKEN)
    expect(entry.content['path']).toBe('/reset-password/[REDACTED]')
    expect(String(entry.content['stack'])).toContain('/app/src/routes.ts')
  })

  it.each([
    ['3f9a0c1e7b2d4a6f8e1c', true],
    ['0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b', true],
    ['x'.repeat(40), true],
    ['abcdefghijklmnopqrst', false],
    ['dGhpcyBpcyBhIHRva2Vu1', true],
    ['profile', false],
    ['42', false],
    ['getting-started-guide', false],
  ])('isTokenLike(%s) = %s', (segment, expected) => {
    expect(isTokenLike(segment)).toBe(expected)
  })

  it('maskPath and maskPathsInText keep ordinary paths', () => {
    expect(maskPath('/settings/profile/42')).toBe('/settings/profile/42')
    expect(maskPathsInText('see /docs/getting-started-guide now')).toBe(
      'see /docs/getting-started-guide now',
    )
    expect(originOf('mailto:x@y.z')).toBeUndefined()
  })
})

describe('job fields and SQL literals', () => {
  it('redacts and bounds job names, reasons and codes', () => {
    const entry = jobEntry(
      {
        type: 'queue.job.failed',
        at: 1,
        connection: 'database',
        job: 'x'.repeat(500),
        reason: 'failed: password=hunter2',
        errorCode: 'Bearer abcdefghijklmnop',
      },
      undefined,
      redactor,
    )
    const text = JSON.stringify(entry)
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('abcdefghijklmnop')
    expect(String(entry?.content['job']).length).toBeLessThan(200)
  })

  it.each([
    "CREATE USER app IDENTIFIED BY 's3cret-literal'",
    "ALTER ROLE app PASSWORD 's3cret-literal'",
    "SELECT * FROM t WHERE note = 'it''s s3cret-literal'",
    "SELECT E's3cret-literal', N's3cret-literal'",
    "SELECT 's3cret-literal",
  ])('replaces quoted literals in %s', (text) => {
    const entry = queryEntry(
      { ...QUERY_07, sql: text, params: [], durationMs: 1 },
      { requestId: undefined, slowMs: 100, redactor },
    )
    expect(JSON.stringify(entry)).not.toContain('s3cret-literal')
    expect(stripLiterals(text)).toContain('?')
  })
})
