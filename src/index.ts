/**
 * `@strutvane/inspector`: a request inspector for Strutvane apps, in the spirit of Laravel
 * Telescope. Most apps only need the provider (`@strutvane/inspector/provider`, listed by the
 * installer), `INSPECTOR_ENABLED=true` in `.env`, and a gate; this entry exposes the building
 * blocks for custom setups and tests: settings, the activation rule, access rules, the recorder,
 * the store, the watchers' entry builders, the HTTP handler, the redactor, the admin screen entry
 * (RFC-0016) and the `inspector.*` message catalog.
 *
 * ```ts
 * import { InspectorGateToken, permissionGate } from '@strutvane/inspector/provider'
 * app.container.value(InspectorGateToken, permissionGate())
 * ```
 *
 * @module
 */
export {
  admits,
  FORWARDING_HEADERS,
  INSPECTOR_VIEW_PERMISSION,
  type InspectorAccessContext,
  type InspectorGate,
  isCrossOrigin,
  isForwarded,
  isLoopback,
  isLoopbackHost,
  type PermissionGateOptions,
  permissionGate,
  trustedProxyCount,
} from './access.ts'
export {
  type Activation,
  type ActivationReason,
  DEVELOPMENT_ENVIRONMENTS,
  decideActivation,
} from './activation.ts'
export { ENTRY_TYPES, type Entry, type EntryType, isEntryType, type NewEntry } from './entry.ts'
export {
  InspectorError,
  type InspectorErrorCode,
  type InspectorProblem,
  isInspectorError,
  PROBLEMS,
} from './errors.ts'
export {
  createInspectorHandler,
  type InspectorHandler,
  type InspectorHandlerOptions,
} from './http/handler.ts'
export {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parseListQuery,
  REQUEST_ID_MAX,
  STATUS_MAX,
} from './http/query.ts'
export { INSPECTOR_MESSAGES, INSPECTOR_MESSAGES_EN, inspectorMessage } from './messages.ts'
export {
  isRecordingSuppressed,
  Recorder,
  type RecorderOptions,
  withoutRecording,
} from './recorder.ts'
export { createRedactor, ELIDED, type RedactOptions, type Redactor } from './redact.ts'
export {
  INSPECTOR_PACKAGE,
  INSPECTOR_REFRESH_SECONDS,
  INSPECTOR_SCREEN_ID,
  type InspectorScreenOptions,
  inspectorScreen,
  inspectorScreenRegistration,
  localModePossible,
} from './screen.ts'
export {
  CONFIG_KEY,
  DEFAULT_PATH,
  DEFAULT_UI_PATH,
  type InspectorSettings,
  type RecordSettings,
  resolveSettings,
} from './settings.ts'
export {
  CONTENT_BUDGET,
  DatabaseEntryStore,
  type EntryPage,
  type EntryRow,
  type EntryStore,
  type ListQuery,
  MAX_CONTENT_BYTES,
  type PruneBounds,
  serializeContent,
} from './store/store.ts'
export { createInspectorTables, ENTRIES_TABLE } from './store/tables.ts'
export {
  type ExceptionInfo,
  exceptionEntry,
  inspectorReporter,
} from './watchers/exception.ts'
export { jobEntry } from './watchers/job.ts'
export {
  NOTIFICATION_EVENTS,
  type NotificationEventType,
  notificationEntry,
} from './watchers/notification.ts'
export { MAX_SQL, queryEntry, stripLiterals } from './watchers/query.ts'
export {
  DEFAULT_HEADERS,
  headerAllowList,
  REFUSED_HEADERS,
  requestEntry,
  type SeenRequest,
} from './watchers/request.ts'
export { isTokenLike, maskPath, maskPathsInText, originOf } from './watchers/url.ts'
