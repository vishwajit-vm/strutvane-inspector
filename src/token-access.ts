/**
 * Token access for the inspector (RFC-0026): whether `INSPECTOR_TOKEN` can open the API in this
 * app, decided once at boot.
 *
 * Token access is **possible** only when all of these hold:
 *
 * - a token of at least 32 characters is configured: `INSPECTOR_TOKEN` in `.env` (the installer
 *   generates one), or `token.value` in `config/inspector.ts`. A shorter token set in the config
 *   file stops the boot (`inspector_invalid_config`); a shorter one from `.env` is ignored with a
 *   boot warning, and token access stays off (fail closed);
 * - `APP_ENV` is in `token.environments` (default `['local']`), so a `.env` copied to another
 *   server never opens the inspector there by accident.
 *
 * Even then, a gate the app binds (`InspectorGateToken`) is the only rule while it is bound, and a
 * token never switches the inspector on, never lets it run in production (`src/activation.ts`
 * decides that first), and never makes the caller an actor.
 *
 * @module
 */
import type { Logger } from '@strutvane/framework/contracts'
import { InspectorError } from './errors.ts'
import type { InspectorSettings } from './settings.ts'
import {
  DEFAULT_TOKEN_ENVIRONMENTS,
  MIN_TOKEN_LENGTH,
  resolveToken,
  tokenEnvironmentAllows,
} from './token/config.ts'
import { FailureLimiter } from './token/limiter.ts'
import { type ToolSession, toolSession } from './token/session.ts'

/** The `.env` key of the inspector token. */
export const TOKEN_ENV_KEY = 'INSPECTOR_TOKEN'

/** The `.env` section the installer writes the inspector's keys under. */
export const TOKEN_ENV_SECTION = 'Inspector (@strutvane/inspector)'

/** The comment above `INSPECTOR_TOKEN` in `.env` and `.env.example`. */
export const TOKEN_ENV_COMMENT =
  'Opens the inspector API without a gate (APP_ENV=local by default): Bearer header or <path>/login. Never share it; node strut inspector:token makes a new one'

/** The session cookie's name. */
export const SESSION_COOKIE = 'sv_inspector_session'

/** The tool name inside the signed cookie and its key. */
export const TOOL = 'inspector'

/**
 * Token access, when it is possible.
 *
 * @example
 * if (access !== undefined && compareSecret(bearer, access.token)) allow()
 */
export interface TokenAccess {
  /** The configured token (never logged, never echoed). */
  readonly token: string
  /** Signs and checks `sv_inspector_session` cookies and their CSRF tokens. */
  readonly sessions: ToolSession
  /** Counts wrong presentations per client address. */
  readonly limiter: FailureLimiter
}

/** Why token access is off (for the boot messages). */
export type TokenOffReason = 'empty' | 'too_short' | 'environment'

/**
 * Decide at boot whether token access is possible.
 *
 * @throws InspectorError `inspector_invalid_config` when `config/inspector.ts` sets a token
 *   shorter than 32 characters itself
 *
 * @example
 * const { access } = resolveTokenAccess(settings, 'local', app.env('INSPECTOR_TOKEN'), logger, () => clock.now())
 */
export function resolveTokenAccess(
  settings: Pick<InspectorSettings, 'token'>,
  environment: string,
  envToken: string | undefined,
  logger: Logger,
  now: () => number,
): { readonly access: TokenAccess | undefined; readonly off?: TokenOffReason } {
  const resolved = resolveToken(settings.token.value, envToken)
  if (resolved.state === 'empty' || resolved.token === undefined)
    return { access: undefined, off: 'empty' }
  if (resolved.state === 'too_short') {
    if (resolved.source === 'config')
      throw new InspectorError(
        'inspector_invalid_config',
        `config/inspector.ts: "token.value" must be at least ${MIN_TOKEN_LENGTH} characters long.`,
        'Remove token.value and let node strut inspector:token write a generated INSPECTOR_TOKEN to .env.',
      )
    logger.warn('inspector: INSPECTOR_TOKEN is too short, so token access stays off', {
      hint: `Use at least ${MIN_TOKEN_LENGTH} characters: node strut inspector:token writes a new random one to .env.`,
    })
    return { access: undefined, off: 'too_short' }
  }
  const environments = settings.token.environments ?? DEFAULT_TOKEN_ENVIRONMENTS
  if (!tokenEnvironmentAllows(environments, environment))
    return { access: undefined, off: 'environment' }
  if (resolved.source === 'config')
    logger.warn('inspector: the token is written in config/inspector.ts (token.value)', {
      hint: 'node strut config:cache writes the config tree to disk. Keep the token in .env as INSPECTOR_TOKEN and remove token.value.',
    })
  if (environment.trim().toLowerCase() === 'production') {
    logger.warn(
      'inspector: INSPECTOR_TOKEN opens the inspector in production (token.environments)',
      {
        hint: 'Anyone with the token reads every request and query. Prefer a gate (permissionGate()) and remove production from token.environments.',
      },
    )
  }
  return {
    access: {
      token: resolved.token,
      sessions: toolSession(TOOL, resolved.token),
      limiter: new FailureLimiter({ now }),
    },
  }
}
