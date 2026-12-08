/**
 * Should the inspector run in this process? One pure function, so the rule that keeps a debugging
 * recorder out of production is easy to read and fully tested.
 *
 * @module
 */
import type { InspectorSettings } from './settings.ts'

/**
 * Why the inspector is on or off.
 *
 * - `disabled`: `INSPECTOR_ENABLED` is not `true`.
 * - `production_refused`: enabled, but `APP_ENV=production` without `INSPECTOR_ALLOW_PRODUCTION`.
 * - `production_allowed`: enabled in production because the override is set (warned at boot).
 * - `enabled`: enabled outside production.
 *
 * @example
 * const reason: ActivationReason = 'production_refused'
 */
export type ActivationReason = 'disabled' | 'production_refused' | 'production_allowed' | 'enabled'

/**
 * The decision.
 *
 * @example
 * const decision: Activation = { active: false, reason: 'disabled' }
 */
export interface Activation {
  readonly active: boolean
  readonly reason: ActivationReason
}

/**
 * Decide whether to record and serve.
 *
 * **Why off rather than a failed boot in production:** a recorder switched on by mistake must
 * never take production down; off is the safe state, and the provider logs a warning naming both
 * keys so the mistake is visible.
 *
 * @example
 * decideActivation({ ...settings, enabled: true }, 'production') // { active: false, reason: 'production_refused' }
 */
export function decideActivation(
  settings: Pick<InspectorSettings, 'enabled' | 'allowProduction'>,
  environment: string,
): Activation {
  if (!settings.enabled) return { active: false, reason: 'disabled' }
  // Compared case-insensitively and trimmed: `Production` must not slip past the check.
  if (environment.trim().toLowerCase() === 'production') {
    return settings.allowProduction
      ? { active: true, reason: 'production_allowed' }
      : { active: false, reason: 'production_refused' }
  }
  return { active: true, reason: 'enabled' }
}
