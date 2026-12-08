/**
 * Masking for URL paths. Apps put opaque values in paths (signed links, one-time links, ids an
 * operator shouldn't copy around), and no key name marks them, so the key-based redactor can't
 * see them. Recorders therefore prefer the matched **route template** (`/reset-password/:token`)
 * and, when there is none, mask every path segment that looks like a token.
 *
 * A segment is token-like when it is at least {@link MIN_TOKEN_LENGTH} characters of URL-safe
 * text and mixes letters and digits (hex, base64url, UUIDs, signatures), or when it is at least
 * {@link LONG_SEGMENT} characters whatever it contains. Ordinary words (`/settings/profile`) and
 * short ids (`/posts/42`) are kept, so entries stay readable.
 *
 * @module
 */
import { REDACTED } from '@strutvane/framework/core'

/** Shortest letters-and-digits segment treated as a token. */
export const MIN_TOKEN_LENGTH = 16
/** Segments this long are masked whatever they contain. */
export const LONG_SEGMENT = 40

const URL_SAFE = /^[A-Za-z0-9_~.=+%-]+$/

/**
 * Does this path segment look like a token?
 *
 * @example
 * isTokenLike('3f9a0c1e7b2d4a6f8e1c0b9a7d6e5f4a') // true
 * isTokenLike('profile') // false
 */
export function isTokenLike(segment: string): boolean {
  if (segment.length >= LONG_SEGMENT) return true
  return (
    segment.length >= MIN_TOKEN_LENGTH &&
    URL_SAFE.test(segment) &&
    /\d/.test(segment) &&
    /[A-Za-z]/.test(segment)
  )
}

/**
 * Mask the token-like segments of a path.
 *
 * @example
 * maskPath('/reset-password/3f9a0c1e7b2d4a6f8e1c0b9a7d6e5f4a') // '/reset-password/[REDACTED]'
 */
export function maskPath(path: string): string {
  return path
    .split('/')
    .map((segment) => (isTokenLike(segment) ? REDACTED : segment))
    .join('/')
}

/** A path-like run inside free text: `/` followed by URL-safe characters. */
const PATH_IN_TEXT = /\/[A-Za-z0-9_~.=+%/-]{16,}/g

/**
 * Mask token-like path segments inside free text (an error message that quotes a URL).
 *
 * @example
 * maskPathsInText('no route for /reset-password/3f9a0c1e7b2d4a6f8e1c0b9a7d6e5f4a') // 'no route for /reset-password/[REDACTED]'
 */
export function maskPathsInText(text: string): string {
  return text.replace(PATH_IN_TEXT, (run) => maskPath(run))
}

/**
 * Reduce a URL to its origin (`https://example.com`), or `undefined` when it isn't a URL. Used
 * for `Referer`: the path and query of the previous page can carry the same opaque values.
 *
 * @example
 * originOf('https://example.com/reset-password/abc?x=1') // 'https://example.com'
 */
export function originOf(value: string): string | undefined {
  try {
    const origin = new URL(value).origin
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}
