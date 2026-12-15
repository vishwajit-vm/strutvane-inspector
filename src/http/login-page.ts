/**
 * The token sign-in form (RFC-0026 §2): a plain HTML form, no scripts, a strict CSP with a style
 * nonce, `form-action 'self'` and `frame-ancestors 'none'`. It posts the token in the body to
 * `<path>/login`; it never puts the token in a URL, and it never shows a token.
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import { inspectorMessage } from '../messages.ts'
import { BASE_HEADERS } from './respond.ts'

/** Escape text for HTML (the path is validated already; this is defence in depth). */
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  )
}

/**
 * The sign-in page.
 *
 * @param status 200 to offer it, 400/401 to show it again with the error line
 * @param extra extra headers (for example a `Set-Cookie` that clears a stale session)
 *
 * @example
 * loginPage('/_strutvane/inspector', 200, false)
 */
export function loginPage(
  path: string,
  status: number,
  error: boolean,
  extra: Readonly<Record<string, string>> = {},
): Response {
  const nonce = randomBytes(18).toString('base64')
  const text = (key: string): string => escapeHtml(inspectorMessage(key))
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${text('inspector.login.title')}</title>
<style nonce="${nonce}">body{font:15px/1.5 system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}
label,input,button{display:block;width:100%;box-sizing:border-box}input{padding:.5rem;margin:.25rem 0 1rem;font:inherit}
button{padding:.6rem;font:inherit;cursor:pointer}.error{color:#b00020}.help{color:#555;font-size:13px}</style></head>
<body><main><h1>${text('inspector.login.title')}</h1>
${error ? `<p class="error" role="alert">${text('inspector.login.error')}</p>` : ''}
<form method="post" action="${escapeHtml(path)}/login" autocomplete="off">
<label for="token">${text('inspector.login.label')}</label>
<input id="token" name="token" type="password" required minlength="32" maxlength="512" autocomplete="off" autofocus>
<p class="help">${text('inspector.login.help')}</p>
<button type="submit">${text('inspector.login.submit')}</button>
</form></main></body></html>
`
  return new Response(html, {
    status,
    headers: {
      ...BASE_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': [
        "default-src 'none'",
        `style-src 'nonce-${nonce}'`,
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
      ...extra,
    },
  })
}
