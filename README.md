# @strutvane/inspector

> **Status:** released as plain 0.x on npm. 0.2 goes with `@strutvane/framework` 0.5 and adds the admin screen that `@strutvane/ui` draws; changes are listed in the [CHANGELOG](CHANGELOG.md).

**Request inspector** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of Laravel Telescope: while you develop (or on a staging server), see each request, the SQL it ran, the exceptions it reported, the queue jobs and the notifications it sent.

| | |
|---|---|
| Package | [`@strutvane/inspector`](https://www.npmjs.com/package/@strutvane/inspector) |
| Needs | `@strutvane/framework` `^0.5.0` (peer) and a database connection |
| Docs | https://strutvane-docs.vercel.app/ |
| License | MIT |

## Safe by default

- **Off** unless `INSPECTOR_ENABLED=true`.
- **Refuses production:** it runs only when `APP_ENV` is `local`, `development`, `testing` or `staging`. Anywhere else (`production`, but also `prod`, `live` or a typo) it stays off and logs a warning, unless `INSPECTOR_ALLOW_PRODUCTION=true` is set as well.
- **Closed:** nobody can read entries until your app binds a gate, except with `INSPECTOR_TOKEN` (see [the token](#the-token-inspector_token-docker-and-scripts)) or on your own machine (*local mode*): `APP_ENV=local`, a direct loopback connection, a loopback `Host` header (`localhost`, `127.0.0.1`, `[::1]`, with any port; a request without `Host` is refused), no trusted proxies (`TRUST_PROXY` 0) and no forwarding headers (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `Via`). Browser requests from another site are refused in every mode. A caller who isn't allowed gets your app's normal 404.

> **Never use local mode behind a reverse proxy or a tunnel** (nginx, Caddy, ngrok, Cloudflare Tunnel, a dev container port forward published to others): to the app, such a proxy is a loopback client. The checks above refuse the requests it forwards in the usual setups, but local mode is meant for a browser on the same machine only. Anywhere else, set `local: false` and bind a gate. When local mode is on and `APP_URL` is not a loopback address, the inspector logs a warning at boot.

> **Docker mode: use the token, or bind a gate.** When the app runs in the generated `docker/compose.yaml`, local mode does not open from your browser, and that is deliberate. Docker delivers requests to a published port from the container network's gateway address, not from loopback. Whether that gateway stands for your machine alone or for anyone on your network depends on how the port is published on the host (`127.0.0.1:3000:3000` or `3000:3000`), and the app inside the container can't see that: Docker Desktop, rootless Docker and Podman deliver every network client from the same gateway address, and the `Host` header is the client's to choose. Trusting the gateway would therefore open the inspector to your whole network after a one-word edit of the compose file. Instead, open `http://localhost:<port>/_strutvane/inspector/login` and paste `INSPECTOR_TOKEN` from `.env` ([the token](#the-token-inspector_token-docker-and-scripts)), or [grant access with a gate](#grant-access-staging-shared-servers-docker) and sign in. Inside the container local mode doesn't open either: the framework builds the request URL from the bind address (`0.0.0.0`). `node strut add inspector` says so in Docker mode, and at boot (`STRUTVANE_IN_CONTAINER=1`, no gate bound) the inspector logs one line with the sign-in address, or a warning when no token is set.
- **Keeps paths generic:** requests are stored under their route template (`/reset-password/:token`); for unmatched paths and error messages, segments that look like opaque values are masked, and `Referer` / `Origin` keep only the origin. Hand-written SQL string literals become `?`.
- **Redacted at record time:** sensitive keys (`password`, `token`, …, plus your `redact` list), secrets in free text (Bearer tokens, URL credentials, JWTs), credential headers (`authorization`, `cookie`, …: never kept), no request or response bodies, no SQL bindings, no client IPs.
- **Bounded:** entries are kept `retentionHours` (24) and at most `maxEntries` (10,000); memory is bounded too.

## Install

```bash
node strut add inspector
node strut migrate
```

`node strut add` installs the npm package and runs its installer in one step. On framework 0.5, `npm install @strutvane/inspector` followed by `node strut install:inspector` does the same. The inspector 0.2 needs `@strutvane/framework` `^0.5.0`.

The installer writes `config/inspector.ts`, the `create_inspector_entries_table` migration, `INSPECTOR_ENABLED=false` and `INSPECTOR_ALLOW_PRODUCTION=false` in `.env` and `.env.example`, and lists the provider in `bootstrap/providers.ts`. The migration creates `inspector_entries` as an internal table (`{ internal: true }`, like the framework's own tables), so `migrate` never turns it into an app resource with an API, a screen or a sidebar entry. (An app that installed 0.1.0 has the table listed under `resources` in `.strutvane/resources.json`; nothing serves it, and you can leave it: editing a migration that has already run would only show up as drift.) Then, in `.env`:

```dotenv
INSPECTOR_ENABLED=true
```

### Record exceptions too

A provider can't add an exception reporter yet, so add one line in `bootstrap/app.ts`:

```ts
import { inspectorReporter } from '@strutvane/inspector/provider'

// …
  .withExceptions((exceptions) => {
    exceptions.report(inspectorReporter)
  })
```

The reporter does nothing while the inspector is off, and never stops the framework's own error logging.

### Grant access (staging, shared servers, Docker)

```ts
// app/providers/app.provider.ts
import { InspectorGateToken, permissionGate } from '@strutvane/inspector/provider'

app.container.value(InspectorGateToken, permissionGate())
```

`permissionGate()` admits a signed-in **platform** user (not a tenant user: entries cross tenants) whom your permission provider (for example `@strutvane/auth`) grants exactly `inspector.view`. Wildcard grants (`*`, `inspector.*`, `*.view`) are not enough: grant the permission by name to the people who should see debug data. Any function `({ actor, ip, permissions, signal }) => boolean | Promise<boolean>` works as a gate; only `true` admits, and a gate that throws denies. `signal` is aborted when the caller stops waiting (the request ended, or the admin screen's 250 ms check ran out): pass it to any I/O your gate does.

### The token (`INSPECTOR_TOKEN`): Docker and scripts

RFC-0026 (*draft; the defaults below are provisional until it is accepted*). `node strut add inspector` writes 32 random bytes to `.env` as `INSPECTOR_TOKEN` (never to `.env.example`, never printed). It opens the API in the `APP_ENV`s listed under `token.environments` in `config/inspector.ts` (default `['local']`), while the inspector runs and no gate is bound:

- **A browser:** open `/_strutvane/inspector/login` (shown only when the `Host` is `localhost`, `127.0.0.1`, `[::1]` or your `APP_URL`'s host), paste the token, and you get an 8-hour cookie (`HttpOnly`, `SameSite=Strict`, `Path=/_strutvane/inspector`, `Secure` over https) and land on `/api/entries`. `GET /api/session` tells a page how it got in and gives its CSRF token; `POST /logout` with `X-CSRF-Token` ends the session.
- **A script:** `curl -H "Authorization: Bearer $INSPECTOR_TOKEN" http://localhost:3000/_strutvane/inspector/api/entries`.

The token is never read from the URL. It is compared in constant time; 10 wrong attempts a minute from one address get `429 inspector_rate_limited` (with `Retry-After`) before anything more is compared. A wrong or missing token, a stale cookie, a cross-site request: all get your app's normal 404. A token shorter than 32 characters is ignored with a warning (or stops the boot if it is written in `config/inspector.ts`). **`node strut inspector:token`** writes a new one (every session and script using the old one stops at the next start; `--show` prints it, only to an interactive terminal). Listing `production` in `token.environments` works but logs a warning at every start: prefer a gate there.

## The admin screen (`@strutvane/ui`)

The inspector ships no UI code. It registers one admin screen with the framework (RFC-0016), and `@strutvane/ui` draws it: a newest-first table with tabs (All, Requests, Queries, Exceptions, Jobs, Notifications), filters (type, status, request id), "Load older", a detail panel (summary, request id, the SQL of a query, the stack of an exception, the full redacted content) and a "Same request" link that filters the table to everything recorded in that request. It polls the first page every 10 seconds while the page is visible. The page is at `/inspector` (setting `uiPath`), in the sidebar group "Developer".

- **Who sees it:** never anyone the API would refuse. The screen's check *is* the API's access rule, so with a gate only the users your gate admits see it, and in local mode it shows on your own machine without signing in. It is never shown to users acting in a tenant (entries cross tenants), to guests outside local mode, or when the inspector is off. The rule itself is never sent to the browser, and the API still checks every request.
- **Labels** come from the `inspector.*` message catalog and are resolved in each request's locale. To reword or translate them, define the same keys in your app's catalog (`lang/<locale>/*.ts`), for example `'inspector.screen.title': 'Debug log'`. The keys are listed in `src/messages.ts`.
- **A page already at `/inspector`:** the boot stops with `screen_path_conflict`; set `uiPath: '/tools/inspector'` (any path apart from `path`).

## The API (read-only)

| Request | Answer |
|---|---|
| `GET /_strutvane/inspector/api/entries` | `{ "data": [Entry…], "meta": { "page": { "size": 50, "hasMore": true, "nextCursor": "…" } }, "next_cursor": "…" \| null }`, newest first |
| `…/entries?type=query&status=slow&request_id=…&limit=20&cursor=…` | filtered; `type` is `request`, `query`, `exception`, `job` or `notification`; `limit` 1 to 100 (default 50) |
| `GET /_strutvane/inspector/api/entries/<id>` | `{ "data": Entry }` |

The list answers the framework's list shape (`meta.page`: the page size used, whether older entries exist, and the cursor for them; `nextCursor` is absent on the last page). `next_cursor` is the 0.1 member, kept so 0.1 clients keep paging (deprecated: read `meta.page.nextCursor`; it goes in a later minor); it always equals `meta.page.nextCursor` (or `null`).

An entry: `{ id, type, requestId, status, durationMs, summary, content, createdAt }`. Everything recorded during one request shares its `requestId`, so `?request_id=<id>` shows a request with its queries and exceptions.

Errors are RFC 9457 problems (`application/problem+json`) with a stable `code`: `inspector_invalid_query` (400), `inspector_not_found` (404), `inspector_method_not_allowed` (405), `inspector_unavailable` (503: run the migration), `inspector_internal_error` (500), and `inspector_invalid_config` at boot.

## Configuration (`config/inspector.ts`)

| Setting | Default | What |
|---|---|---|
| `enabled` | `env INSPECTOR_ENABLED` / `false` | record and serve |
| `allowProduction` | `env INSPECTOR_ALLOW_PRODUCTION` / `false` | allow `enabled` in production |
| `path` | `/_strutvane/inspector` | API prefix |
| `uiPath` | `/inspector` | where `@strutvane/ui` shows the inspector screen; must be apart from `path` |
| `local` | `true` | open on localhost while `APP_ENV=local` and no gate is bound (see "Closed" above for the full conditions) |
| `token` | `{ environments: ['local'] }` | where `INSPECTOR_TOKEN` applies (`value` may hold the token itself, at least 32 characters; keep it in `.env`) |
| `recordUnmatched` | `false` | also record requests that matched no route and returned 404 (off by default: path scanners would fill the table) |
| `record` | all `true` | `requests`, `queries`, `exceptions`, `jobs`, `notifications` |
| `slowQueryMs` | `100` | flag slower queries `slow` |
| `ignorePaths` | `[]` | path prefixes never recorded |
| `headers` | `[]` | extra request headers to keep (credential headers are refused) |
| `redact` | `[]` (installer: `['email', 'phone']`) | extra sensitive keys |
| `retentionHours` / `maxEntries` | `24` / `10000` | pruning bounds |
| `flushMs` / `bufferLimit` / `pruneEveryMs` | `1000` / `1000` / `60000` | write cadence and memory bound |

An unknown setting or a wrong type stops the boot with `inspector_invalid_config`, naming it.

## What 0.1 does not record yet

Log records, `Mail.send` outside notifications, cache events and model events need framework seams that don't exist yet; see `RFC.md` §8. Request and response bodies are left out on purpose.
