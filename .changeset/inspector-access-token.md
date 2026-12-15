---
"@strutvane/inspector": minor
---

`INSPECTOR_TOKEN` (RFC-0026, draft: provisional defaults pending its acceptance). The installer generates a 32-byte token into `.env` only (`.env.example` gets the key, empty; the value is never printed). Where `token.environments` allows it (default `['local']`), while the inspector runs and no gate is bound, the token opens the API as `Authorization: Bearer <token>` or through a sign-in form at `/_strutvane/inspector/login` (offered only on loopback or `APP_URL` hosts) that sets an 8-hour `HttpOnly`, `SameSite=Strict`, path-scoped cookie. This is the way in from Docker, where local mode stays closed on purpose.

- The token is never read from the URL, is compared in constant time, and must be at least 32 characters (a shorter one from `.env` is ignored with a warning; in `config/inspector.ts` it stops the boot).
- 10 wrong tokens a minute per client address, then `429 inspector_rate_limited` with `Retry-After`, before any further compare. Every other refusal is still the app's own 404.
- New routes: `GET /api/session` (how you got in, and the CSRF token), `POST /logout` (CSRF-checked). New problem codes: `inspector_rate_limited`, `inspector_csrf_failed`, `inspector_unsupported_media_type`, `inspector_payload_too_large`.
- New command `node strut inspector:token` writes a new token (`--show` prints it to an interactive terminal only).
- New setting `token: { environments, value? }`; the installed `config/inspector.ts` writes `token: { environments: ['local'] }`.
- Docker mode: the boot logs one line with the sign-in address (never the token), or a warning naming `node strut inspector:token` when no token is set.
