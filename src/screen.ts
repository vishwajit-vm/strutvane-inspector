/**
 * The inspector's admin screen (RFC-0016 §4.1): one `table-timeline` screen that `@strutvane/ui`
 * draws from the JSON API, registered with the framework's screen registry. The inspector ships
 * no UI code of its own.
 *
 * **Who sees it.** Never anyone the API would refuse:
 * - `audience: 'platform'`: entries cross tenants (RFC-0012 §6), so an actor acting in a tenant
 *   never gets the screen;
 * - `visible` runs the API's own access rules ({@link InspectorHandler.admitted}: same-origin
 *   only, then the app's gate, else local mode), so the screen is never shown when the API would
 *   refuse. The check gets the framework's 250 ms budget and its abort signal (passed on to the
 *   gate), and fails closed: a slow gate hides the screen for that request even if the API would
 *   have answered;
 * - `guests: true` only while **local mode can apply** (`local` on, `APP_ENV=local`, no trusted
 *   proxies), because local mode admits a loopback visitor without signing in. Everywhere else
 *   guests never see the screen, even if a custom gate would admit them.
 *
 * The permission and the check are never served; the API still checks every request itself.
 *
 * **Labels** are `inspector.*` catalog keys (`src/messages.ts`), resolved by the framework per
 * request in the request's locale. An app rewords them by defining the same keys.
 *
 * @module
 */
import type {
  PermissionProvider,
  ScreenRegistration,
  ScreenText,
  ScreenVisibilityContext,
  TableTimelineScreen,
} from '@strutvane/framework/contracts'
import { ENTRY_TYPES } from './entry.ts'
import type { InspectorHandler } from './http/handler.ts'
import { DEFAULT_LIMIT, MAX_LIMIT, REQUEST_ID_MAX, STATUS_MAX } from './http/query.ts'
import type { InspectorSettings } from './settings.ts'

/** The package name the screen is registered for (it owns the screen id prefix `inspector`). */
export const INSPECTOR_PACKAGE = '@strutvane/inspector'

/** The screen's id. */
export const INSPECTOR_SCREEN_ID = 'inspector'

/** Seconds between polls of the first page while the screen is visible (the RFC minimum is 10). */
export const INSPECTOR_REFRESH_SECONDS = 10

/** The tab id and its `type` filter, in display order (`all` has no filter). */
const TABS: readonly (readonly [id: string, type: string | undefined])[] = [
  ['all', undefined],
  ['requests', 'request'],
  ['queries', 'query'],
  ['exceptions', 'exception'],
  ['jobs', 'job'],
  ['notifications', 'notification'],
]

/** A catalog key as a screen label (the inspector registers every key, so no fallback). */
function t(key: string): ScreenText {
  return { key }
}

/**
 * The screen entry, built from the settings (endpoints under `settings.path`, the page at
 * `settings.uiPath`). Pure: the same settings always give the same entry.
 *
 * @example
 * inspectorScreen(resolveSettings({ enabled: true })).list.endpoint // '/_strutvane/inspector/api/entries'
 */
export function inspectorScreen(
  settings: Pick<InspectorSettings, 'path' | 'uiPath'>,
): TableTimelineScreen<ScreenText> {
  const entries = `${settings.path}/api/entries`
  return {
    id: INSPECTOR_SCREEN_ID,
    type: 'table-timeline',
    typeVersion: 1,
    path: settings.uiPath,
    title: t('inspector.screen.title'),
    description: t('inspector.screen.description'),
    nav: { group: t('inspector.screen.group'), icon: 'activity', order: 10 },
    list: {
      endpoint: entries,
      cursorParam: 'cursor',
      limitParam: 'limit',
      pageSize: { default: DEFAULT_LIMIT, max: MAX_LIMIT },
      order: 'newest-first',
    },
    rowKey: 'id',
    timeField: 'createdAt',
    columns: [
      { key: 'createdAt', label: t('inspector.column.time'), format: 'datetime' },
      { key: 'type', label: t('inspector.column.type'), format: 'badge' },
      { key: 'summary', label: t('inspector.column.summary'), format: 'text' },
      { key: 'status', label: t('inspector.column.status'), format: 'badge' },
      { key: 'durationMs', label: t('inspector.column.duration'), format: 'duration-ms' },
    ],
    tabs: TABS.map(([id, type]) => ({
      id,
      label: t(`inspector.tab.${id}`),
      filters: type === undefined ? {} : { type },
    })),
    filters: [
      {
        kind: 'enum',
        param: 'type',
        label: t('inspector.filter.type'),
        options: ENTRY_TYPES.map((type) => ({ value: type, label: t(`inspector.type.${type}`) })),
      },
      { kind: 'text', param: 'status', label: t('inspector.filter.status'), maxLength: STATUS_MAX },
      {
        kind: 'text',
        param: 'request_id',
        label: t('inspector.filter.request_id'),
        maxLength: REQUEST_ID_MAX,
      },
    ],
    detail: {
      endpoint: `${entries}/{id}`,
      fields: [
        { key: 'summary', label: t('inspector.field.summary'), format: 'text' },
        { key: 'requestId', label: t('inspector.field.request_id'), format: 'id' },
        {
          key: 'content.sql',
          label: t('inspector.field.sql'),
          format: 'code',
          showIf: { key: 'type', equals: 'query' },
        },
        {
          key: 'content.stack',
          label: t('inspector.field.stack'),
          format: 'code',
          showIf: { key: 'type', equals: 'exception' },
        },
        { key: 'content', label: t('inspector.field.content'), format: 'json' },
      ],
    },
    links: [
      {
        from: 'row',
        label: t('inspector.link.same_request'),
        screen: INSPECTOR_SCREEN_ID,
        filters: { request_id: '{requestId}' },
        when: 'requestId',
      },
    ],
    refresh: { seconds: INSPECTOR_REFRESH_SECONDS },
  }
}

/** What {@link inspectorScreenRegistration} needs from the running inspector. */
export interface InspectorScreenOptions {
  readonly settings: Pick<InspectorSettings, 'path' | 'uiPath' | 'local'>
  /** `APP_ENV`. */
  readonly environment: string
  /** How many proxies the app trusts (`TRUST_PROXY`). */
  readonly trustedProxies: number
  /** The API handler: its access rule is the screen's `visible` check. */
  readonly handler: Pick<InspectorHandler, 'admitted'>
  /** The app's permission provider, looked up per check (so one bound late is used). */
  readonly permissions: () => PermissionProvider | undefined
}

/**
 * Could local mode admit a visitor without signing in? Only then may guests see the screen.
 *
 * @example
 * localModePossible({ local: true }, 'local', 0) // true
 */
export function localModePossible(
  settings: Pick<InspectorSettings, 'local'>,
  environment: string,
  trustedProxies: number,
): boolean {
  return settings.local && environment.trim().toLowerCase() === 'local' && trustedProxies === 0
}

/**
 * The registration the provider adds (see the module docs).
 *
 * @example
 * app.make(ScreenRegistryToken).for(INSPECTOR_PACKAGE).add(inspectorScreenRegistration(options))
 */
export function inspectorScreenRegistration(options: InspectorScreenOptions): ScreenRegistration {
  const guests = localModePossible(options.settings, options.environment, options.trustedProxies)
  return {
    audience: 'platform',
    ...(guests ? { guests: true } : {}),
    visible: (context: ScreenVisibilityContext) =>
      options.handler.admitted(context.request, {
        actor: context.actor,
        ip: context.clientAddress,
        permissions: options.permissions(),
        signal: context.signal,
      }),
    screen: inspectorScreen(options.settings),
  }
}
