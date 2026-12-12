# @strutvane/inspector

> **Status: 0.1** (on npm as `@strutvane/inspector`). The server side (recording, storage, JSON API) is built; the UI screens come next.

**Request inspector** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of Laravel Telescope: while you develop (or on a staging server), see each request, the SQL it ran, the exceptions it reported, the queue jobs and the notifications it sent.

| | |
|---|---|
| Package | [`@strutvane/inspector`](https://www.npmjs.com/package/@strutvane/inspector) |
| Needs | `@strutvane/framework` `^0.4.0` (peer) and a database connection |
| Docs | https://strutvane-docs.vercel.app/ |
| License | MIT |

## Safe by default

- **Off** unless `INSPECTOR_ENABLED=true`.
- **Refuses production:** it runs only when `APP_ENV` is `local`, `development`, `testing` or `staging`. Anywhere else (`production`, but also `prod`, `live` or a typo) it stays off and logs a warning, unless `INSPECTOR_ALLOW_PRODUCTION=true` is set as well.
- **Closed:** nobody can read entries until your app binds a gate, except on your own machine (*local mode*): `APP_ENV=local`, a direct loopback connection, a loopback `Host` header (`localhost`, `127.0.0.1`, `[::1]`, with any port; a request without `Host` is refused), no trusted proxies (`TRUST_PROXY` 0) and no forwarding headers (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `Via`). Browser requests from another site are refused in every mode. A caller who isn't allowed gets your app's normal 404.

> **Never use local mode behind a reverse proxy or a tunnel** (nginx, Caddy, ngrok, Cloudflare Tunnel, a dev container port forward published to others): to the app, such a proxy is a loopback client. The checks above refuse the requests it forwards in the usual setups, but local mode is meant for a browser on the same machine only. Anywhere else, set `local: false` and bind a gate. When local mode is on and `APP_URL` is not a loopback address, the inspector logs a warning at boot.
- **Keeps paths generic:** requests are stored under their route template (`/reset-password/:token`); for unmatched paths and error messages, segments that look like opaque values are masked, and `Referer` / `Origin` keep only the origin. Hand-written SQL string literals become `?`.
- **Redacted at record time:** sensitive keys (`password`, `token`, …, plus your `redact` list), secrets in free text (Bearer tokens, URL credentials, JWTs), credential headers (`authorization`, `cookie`, …: never kept), no request or response bodies, no SQL bindings, no client IPs.
- **Bounded:** entries are kept `retentionHours` (24) and at most `maxEntries` (10,000); memory is bounded too.

## Install

```bash
node strut add inspector
node strut migrate
```

`node strut add` installs the npm package and runs its installer in one step. (With framework 0.5 or later, `npm install @strutvane/inspector` followed by `node strut install:inspector` does the same; framework 0.4 has only `node strut add`.)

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

### Grant access (staging, shared servers)

```ts
// app/providers/app.provider.ts
import { InspectorGateToken, permissionGate } from '@strutvane/inspector/provider'

app.container.value(InspectorGateToken, permissionGate())
```

`permissionGate()` admits a signed-in **platform** user (not a tenant user: entries cross tenants) whom your permission provider (for example `@strutvane/auth`) grants exactly `inspector.view`. Wildcard grants (`*`, `inspector.*`, `*.view`) are not enough: grant the permission by name to the people who should see debug data. Any function `({ actor, ip, permissions }) => boolean | Promise<boolean>` works as a gate; only `true` admits, and a gate that throws denies.

## The API (read-only)

| Request | Answer |
|---|---|
| `GET /_strutvane/inspector/api/entries` | `{ "data": [Entry…], "next_cursor": "…" \| null }`, newest first |
| `…/entries?type=query&status=slow&request_id=…&limit=20&cursor=…` | filtered; `type` is `request`, `query`, `exception`, `job` or `notification`; `limit` 1 to 100 (default 50) |
| `GET /_strutvane/inspector/api/entries/<id>` | `{ "data": Entry }` |

An entry: `{ id, type, requestId, status, durationMs, summary, content, createdAt }`. Everything recorded during one request shares its `requestId`, so `?request_id=<id>` shows a request with its queries and exceptions.

Errors are RFC 9457 problems (`application/problem+json`) with a stable `code`: `inspector_invalid_query` (400), `inspector_not_found` (404), `inspector_method_not_allowed` (405), `inspector_unavailable` (503: run the migration), `inspector_internal_error` (500), and `inspector_invalid_config` at boot.

## Configuration (`config/inspector.ts`)

| Setting | Default | What |
|---|---|---|
| `enabled` | `env INSPECTOR_ENABLED` / `false` | record and serve |
| `allowProduction` | `env INSPECTOR_ALLOW_PRODUCTION` / `false` | allow `enabled` in production |
| `path` | `/_strutvane/inspector` | API prefix |
| `local` | `true` | open on localhost while `APP_ENV=local` and no gate is bound (see "Closed" above for the full conditions) |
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
