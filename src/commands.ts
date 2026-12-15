/**
 * The inspector's commands (package.json `strutvane.commands`):
 *
 * - `node strut inspector:token`: write a new random `INSPECTOR_TOKEN` to `.env` (RFC-0026 §6).
 *
 * @module
 */
import type { AnyCommand } from '@strutvane/framework/console'
import { DEFAULT_PATH } from './settings.ts'
import { tokenCommand } from './token/command.ts'
import { TOKEN_ENV_COMMENT, TOKEN_ENV_KEY, TOKEN_ENV_SECTION } from './token-access.ts'

/**
 * The commands, as the framework's CLI loads them.
 *
 * @example
 * // node strut inspector:token
 */
export const commands: readonly AnyCommand[] = Object.freeze([
  tokenCommand({
    name: 'inspector:token',
    key: TOKEN_ENV_KEY,
    section: TOKEN_ENV_SECTION,
    comment: TOKEN_ENV_COMMENT,
    signIn: `${DEFAULT_PATH}/login`,
  }),
])

export default commands
