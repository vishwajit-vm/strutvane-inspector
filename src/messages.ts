/**
 * The inspector's message catalog (RFC-0003: messages come from catalogs, never hard-coded).
 *
 * One place for every sentence the inspector produces:
 *
 * - `inspector.screen.*`, `inspector.column.*`, `inspector.tab.*`, `inspector.filter.*`,
 *   `inspector.type.*`, `inspector.field.*`, `inspector.link.*`: the labels of the admin screen
 *   (RFC-0016 §4.1). The screen registration names these **keys**; the framework resolves them per
 *   request in the request's locale, so an app translates or rewords the screen by defining the
 *   same keys in its own catalog (`lang/<locale>/*.ts`), which always wins over a package's.
 * - `inspector.problem.<code>.title` / `.hint`: the problem titles and fixes of the JSON API.
 * - `inspector.query.*`: the `detail` of `400 inspector_invalid_query`, one per rule.
 *
 * The provider registers {@link INSPECTOR_MESSAGES_EN} with `app.addMessages(…)`. The API's
 * problems are written in English from the same table ({@link inspectorMessage}).
 *
 * @module
 */
import { defineMessages, type MessageCatalog } from '@strutvane/framework/core'

/**
 * The English texts, key → text. `{name}` is a placeholder (see {@link inspectorMessage}).
 *
 * @example
 * INSPECTOR_MESSAGES['inspector.screen.title'] // 'Inspector'
 */
export const INSPECTOR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  // The admin screen (RFC-0016 §4.1).
  'inspector.screen.title': 'Inspector',
  'inspector.screen.description': 'Requests, queries, exceptions, jobs and notifications.',
  'inspector.screen.group': 'Developer',
  'inspector.column.time': 'Time',
  'inspector.column.type': 'Type',
  'inspector.column.summary': 'Summary',
  'inspector.column.status': 'Status',
  'inspector.column.duration': 'Duration',
  'inspector.tab.all': 'All',
  'inspector.tab.requests': 'Requests',
  'inspector.tab.queries': 'Queries',
  'inspector.tab.exceptions': 'Exceptions',
  'inspector.tab.jobs': 'Jobs',
  'inspector.tab.notifications': 'Notifications',
  'inspector.filter.type': 'Type',
  'inspector.filter.status': 'Status',
  'inspector.filter.request_id': 'Request id',
  'inspector.type.request': 'Request',
  'inspector.type.query': 'Query',
  'inspector.type.exception': 'Exception',
  'inspector.type.job': 'Job',
  'inspector.type.notification': 'Notification',
  'inspector.field.summary': 'Summary',
  'inspector.field.request_id': 'Request id',
  'inspector.field.sql': 'SQL',
  'inspector.field.stack': 'Stack',
  'inspector.field.content': 'Details',
  'inspector.link.same_request': 'Same request',
  // Problems of the JSON API (titles and how to fix them).
  'inspector.problem.inspector_invalid_config.title': 'The inspector is misconfigured',
  'inspector.problem.inspector_invalid_config.hint':
    'Fix the setting named in the message in config/inspector.ts.',
  'inspector.problem.inspector_invalid_query.title': 'Invalid query parameter',
  'inspector.problem.inspector_invalid_query.hint':
    'Use only type, status, request_id, cursor and limit, with the documented values.',
  'inspector.problem.inspector_not_found.title': 'Not found',
  'inspector.problem.inspector_not_found.hint':
    'The entry does not exist (any more): entries are pruned after retentionHours.',
  'inspector.problem.inspector_method_not_allowed.title': 'Method not allowed',
  'inspector.problem.inspector_method_not_allowed.hint': 'The inspector API is read-only: use GET.',
  'inspector.problem.inspector_unavailable.title': 'Inspector data is not available',
  'inspector.problem.inspector_unavailable.hint':
    'Run node strut migrate to create the inspector_entries table.',
  'inspector.problem.inspector_internal_error.title': 'The inspector failed',
  'inspector.problem.inspector_internal_error.hint':
    'The app log has the details (module inspector).',
  'inspector.problem.inspector_rate_limited.title': 'Too many wrong tokens',
  'inspector.problem.inspector_rate_limited.hint':
    'Wait for the time in Retry-After, then send INSPECTOR_TOKEN from .env again.',
  'inspector.problem.inspector_csrf_failed.title': 'Missing or invalid CSRF token',
  'inspector.problem.inspector_csrf_failed.hint':
    'Send the request from the app itself with the X-CSRF-Token header that GET /api/session returns.',
  'inspector.problem.inspector_unsupported_media_type.title': 'Unsupported media type',
  'inspector.problem.inspector_unsupported_media_type.hint':
    'Send application/x-www-form-urlencoded or application/json.',
  'inspector.problem.inspector_payload_too_large.title': 'Request body too large',
  'inspector.problem.inspector_payload_too_large.hint': 'Send only the token (at most 4 KB).',
  // The token sign-in form (RFC-0026 §2). Never includes the token.
  'inspector.login.title': 'Inspector: sign in with a token',
  'inspector.login.label': 'Token',
  'inspector.login.help':
    'Paste INSPECTOR_TOKEN from the .env file (node strut inspector:token makes a new one).',
  'inspector.login.submit': 'Open the inspector',
  'inspector.login.error': 'That token is not right, or it is missing.',
  // `detail` of 400 inspector_invalid_query, one per rule (never echoing the value sent).
  'inspector.query.unknown_parameter':
    'unknown parameter (use type, status, request_id, cursor, limit)',
  'inspector.query.repeated_parameter': '{parameter} may be given once',
  'inspector.query.type': 'type must be request, query, exception, job or notification',
  'inspector.query.status': 'status must be 1 to {max} of A-Z a-z 0-9 _ . -',
  'inspector.query.request_id': 'request_id must be 1 to {max} of A-Z a-z 0-9 . _ : -',
  'inspector.query.cursor': 'cursor must be an entry id',
  'inspector.query.limit': 'limit must be 1 to {max}',
  'inspector.query.no_parameters': 'this endpoint takes no parameters',
  'inspector.query.unknown_path': 'Unknown inspector path; the API is under /api/entries.',
})

/**
 * The catalog in the framework's form, for `app.addMessages(INSPECTOR_MESSAGES_EN)` (the provider
 * does this). Package catalogs only fill keys the app doesn't define.
 *
 * @example
 * app.addMessages(INSPECTOR_MESSAGES_EN)
 */
export const INSPECTOR_MESSAGES_EN: MessageCatalog = defineMessages('en', { ...INSPECTOR_MESSAGES })

/**
 * The English text of `key`, with its `{placeholders}` filled. A missing parameter stays visible as
 * `{name}` (never "undefined"); an unknown key returns the key, so a typo shows up in tests.
 *
 * @example
 * inspectorMessage('inspector.query.limit', { max: 100 }) // 'limit must be 1 to 100'
 */
export function inspectorMessage(
  key: string,
  params: Readonly<Record<string, string | number>> = {},
): string {
  const template = Object.hasOwn(INSPECTOR_MESSAGES, key) ? INSPECTOR_MESSAGES[key] : undefined
  return (template ?? key).replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  )
}
