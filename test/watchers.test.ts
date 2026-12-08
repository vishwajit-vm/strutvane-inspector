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
import { MAX_SQL, queryEntry } from '../src/watchers/query.ts'
import {
  DEFAULT_HEADERS,
  headerAllowList,
  REFUSED_HEADERS,
  requestEntry,
} from '../src/watchers/request.ts'

const redactor = createRedactor({ extraKeys: ['email'] })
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
      referer: 'https://u:[REDACTED]@example.com/',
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
    const fast = queryEntry({ sql: 'select 1', params: [], durationMs: 1 }, context)
    expect(fast?.status).toBeUndefined()
  })

  it('redacts secrets written into SQL literals and cuts long SQL', () => {
    const entry = queryEntry(
      {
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
        { sql: 'INSERT INTO "inspector_entries" VALUES (?)', params: [], durationMs: 1 },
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
    expect(jobEntry(base, 'r1')).toMatchObject({
      type: 'job',
      status: 'failed',
      summary: 'failed send-mail',
      requestId: 'r1',
      durationMs: 9,
    })
    expect(jobEntry({ ...base, type: 'queue.job.queued' }, undefined)?.status).toBe('queued')
    expect(
      jobEntry(
        { type: 'queue.batch.finished', at: 1, connection: 'database', batchId: 'b1' },
        undefined,
      ),
    ).toMatchObject({ status: 'batch_finished', summary: 'batch_finished batch' })
    expect(
      jobEntry({ type: 'queue.job.processed', at: 1, connection: 'sync' }, undefined)?.summary,
    ).toBe('processed job')
  })

  it('ignores worker lifecycle events', () => {
    for (const type of [
      'queue.worker.started',
      'queue.worker.idle',
      'queue.job.processing',
    ] as const)
      expect(jobEntry({ ...base, type }, undefined)).toBeUndefined()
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
