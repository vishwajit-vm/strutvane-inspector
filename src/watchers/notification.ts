/**
 * Notifications: the framework's `notification.sent` and `notification.failed` domain events
 * (integration map: domain events). This is how 0.1 sees mail sent as notifications; direct
 * `Mail.send` has no event yet (RFC §8, framework gaps).
 *
 * The event's fields are already metadata (channel, notification name, notifiable reference,
 * status code); they still go through the redactor, so an app key such as `email` is hidden.
 *
 * @module
 */
import type { NewEntry } from '../entry.ts'
import type { Redactor } from '../redact.ts'

/** The domain events recorded. */
export const NOTIFICATION_EVENTS = ['notification.sent', 'notification.failed'] as const

/**
 * One recorded notification event type.
 *
 * @example
 * const type: NotificationEventType = 'notification.sent'
 */
export type NotificationEventType = (typeof NOTIFICATION_EVENTS)[number]

/**
 * The entry for one notification event.
 *
 * @example
 * bus.on('notification.sent', (event) => recorder.record(notificationEntry('notification.sent', event.payload, requestId, redactor)))
 */
export function notificationEntry(
  type: NotificationEventType,
  payload: unknown,
  requestId: string | undefined,
  redactor: Redactor,
): NewEntry {
  const fields =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const status = type === 'notification.sent' ? 'sent' : 'failed'
  const name = typeof fields['notification'] === 'string' ? fields['notification'] : 'notification'
  const channel = typeof fields['channel'] === 'string' ? ` via ${fields['channel']}` : ''
  return {
    type: 'notification',
    requestId,
    status,
    summary: redactor.text(`${status} ${name}${channel}`, 255),
    content: { event: type, fields: redactor.value(fields) },
  }
}
