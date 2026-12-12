/**
 * The `inspector.*` catalog (RFC-0003): one table for the screen labels, the problem texts and the
 * query details, in the framework's catalog form.
 */
import { describe, expect, it } from 'vitest'
import { PROBLEMS } from '../src/errors.ts'
import { parseListQuery } from '../src/http/query.ts'
import { INSPECTOR_MESSAGES, INSPECTOR_MESSAGES_EN, inspectorMessage } from '../src/messages.ts'

describe('the inspector catalog', () => {
  it('is a framework catalog in English whose keys are all inspector.*', () => {
    expect(INSPECTOR_MESSAGES_EN.locale).toBe('en')
    expect(INSPECTOR_MESSAGES_EN.messages).toEqual(INSPECTOR_MESSAGES)
    for (const [key, text] of Object.entries(INSPECTOR_MESSAGES)) {
      expect(key).toMatch(/^inspector\.[a-z_.]+$/)
      expect(text.trim()).not.toBe('')
    }
    expect(Object.isFrozen(INSPECTOR_MESSAGES)).toBe(true)
  })

  it('fills placeholders, keeps a missing one visible, and returns an unknown key as is', () => {
    expect(inspectorMessage('inspector.query.limit', { max: 100 })).toBe('limit must be 1 to 100')
    expect(inspectorMessage('inspector.query.limit')).toBe('limit must be 1 to {max}')
    expect(inspectorMessage('inspector.nope')).toBe('inspector.nope')
    // Own keys only: inherited names are not messages.
    expect(inspectorMessage('constructor')).toBe('constructor')
    expect(inspectorMessage('inspector.query.repeated_parameter', { toString: 'x' })).toBe(
      '{parameter} may be given once',
    )
  })

  it('problem titles and hints come from the catalog', () => {
    for (const [code, problem] of Object.entries(PROBLEMS)) {
      expect(problem.title).toBe(INSPECTOR_MESSAGES[`inspector.problem.${code}.title`])
      expect(problem.hint).toBe(INSPECTOR_MESSAGES[`inspector.problem.${code}.hint`])
    }
    expect(PROBLEMS.inspector_not_found.status).toBe(404)
    expect(PROBLEMS.inspector_unavailable.status).toBe(503)
  })

  it('query details come from the catalog and never echo the value sent', () => {
    const detail = (query: string): string => {
      try {
        parseListQuery(new URLSearchParams(query))
      } catch (error) {
        return (error as Error).message
      }
      throw new Error('expected a refusal')
    }
    expect(detail('limit=1000')).toBe('limit must be 1 to 100')
    expect(detail('status=<script>')).toBe('status must be 1 to 32 of A-Z a-z 0-9 _ . -')
    expect(detail('request_id=%00')).toBe('request_id must be 1 to 64 of A-Z a-z 0-9 . _ : -')
    expect(detail('type=a&type=b')).toBe('type may be given once')
    expect(detail('evil=<b>')).not.toContain('<b>')
  })
})
