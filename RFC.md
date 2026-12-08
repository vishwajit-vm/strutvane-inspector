# RFC (draft): `@strutvane/inspector` 0.1, a request inspector

- **Status:** Draft, written with the 0.1 implementation (branch `feat/inspector-0.1`). The coordinator ports it to the hub as the next free RFC number.
- **Created:** 2026-12-08
- **Affects:** new add-on `@strutvane/inspector` only. No framework change; the framework gaps it found are listed in §8.
- **Blueprint:** hub `docs/21-delivery-plan.md` §4.3 (order 3: "dev recorder: requests, queries, jobs, mail"), package checklist item 12.
- **Related:** ADR-0022 (logging and redaction live in the framework), RFC-0003 (problem codes), RFC-0006 §12 (queue observability events), integration map §2–6.

## 1. Summary

Laravel Telescope for Strutvane: while you develop (or on a staging server), the inspector records what the app did (each HTTP request, the SQL it ran, the exceptions it reported, the queue jobs and the notifications it sent) into one table in the app's database, and serves them as read-only JSON for a UI to show.

```ts
// .env (local)
INSPECTOR_ENABLED=true
```

```text
GET /_strutvane/inspector/api/entries?type=query&request_id=…   → { data: [...], next_cursor }
GET /_strutvane/inspector/api/entries/<id>                       → { data: {...} }
```

It is a debugging tool, so its defaults are the ones that make it hard to leak data with it: **off** unless switched on, **refused in production** unless explicitly overridden, **closed** to everyone the app's gate doesn't admit, **redacted** always, **bounded** in time and size.

## 2. Scope of 0.1

| Recorded | Source (public framework seam) | What is kept |
|---|---|---|
| `request` | hooks `http.onRequest` + `http.onResponse` | method, path (no query string), query parameters (keys redacted), allow-listed request headers (values redacted), route template, status, duration, actor id, request id |
| `query` | `Connection.onQuery` on `DatabaseConnectionToken` | SQL text (pattern-redacted, cut at 2,000 chars), duration, `slow` flag, number of bindings, request id. **Bindings are never stored.** |
| `exception` | `ExceptionReporter` the app adds in `withExceptions` (`e.report(inspectorReporter)`) | class name, code, message and stack through the framework's `serializeError` and the inspector's redactor, route, request id |
| `job` | `QueueManager.listen` (RFC-0006 §12) | event type, connection, queue, job name, job id, attempt, duration, error code (the events never carry job data) |
| `notification` | domain events `notification.sent` / `notification.failed` on `EventBusToken` | the event's fields through the redactor |

**Not in 0.1:** log records, direct `Mail.send` (outside notifications), cache events, model events, policy decisions, request/response bodies, the UI screens, `inspector:prune` / `inspector:clear` commands. The first four need framework seams (§8); bodies are left out on purpose (§5); the UI and commands are the next slice.

## 3. Switching it on, and refusing production

`config/inspector.ts` (written by the installer) reads `INSPECTOR_ENABLED` (default `false`) and `INSPECTOR_ALLOW_PRODUCTION` (default `false`).

| `INSPECTOR_ENABLED` | `APP_ENV` | `INSPECTOR_ALLOW_PRODUCTION` | Result |
|---|---|---|---|
| false / unset | any | any | off; nothing subscribed, nothing served |
| true | anything but `production` | any | on |
| true | `production` | false / unset | **off**, one `warn` log naming both keys |
| true | `production` | true | on, one `warn` log at boot saying so |

It stays off rather than failing the boot: a debugging tool switched on by mistake must never take production down, and off is the safe state. When the database connection is missing it also stays off (one warning): there is nowhere to keep entries.

## 4. Storage and pruning

One table, `inspector_entries` (migration `create_inspector_entries_table`, written by the installer, through the schema builder so `migrate`, rollback and drift checks treat it like any other table):

`id` (UUIDv7, time-ordered, primary key) · `type` · `request_id` · `status` · `duration_ms` · `summary` (≤ 255 chars) · `content` (redacted JSON, ≤ 64 KiB) · `created_at` (epoch ms). Indexes on `created_at`, `(type, id)` and `request_id`.

- **Writes are buffered** in memory and flushed in one batch every `flushMs` (default 1 s) and on shutdown. The buffer is bounded (`bufferLimit`, default 1,000): when full, new entries are dropped and counted, and the next flush logs the count once. Recording must never slow down or break the request it observes, so every recorder swallows its own errors (logged at most once a minute).
- **The inspector's own SQL is not recorded:** flushes and prunes run inside an `AsyncLocalStorage` guard the query watcher checks, and any statement naming `inspector_entries` is skipped (the API's own reads).
- **Pruning** runs after a flush at most every `pruneEveryMs` (default 60 s): rows older than `retentionHours` (default 24) are deleted, then everything beyond the newest `maxEntries` (default 10,000). Both bounds hold even if nobody opens the inspector.

## 5. Redaction (always on)

Every value goes through the redactor before it is buffered, never on the way out only:

- **Keys** that look sensitive (the framework's `DEFAULT_SENSITIVE_KEYS` through its `sensitiveKeyMatcher`, plus the app's `redact` list) have their value replaced by `[REDACTED]` at any depth.
- **Strings** are scanned for secrets in free text: `Bearer`/`Basic` credentials, credentials in URLs, sensitive `key=value` pairs, JSON Web Tokens; then cut.
- **Headers:** only an allow-list is kept (`accept`, `content-type`, `content-length`, `user-agent`, `referer`, `origin`, `host`, `x-request-id`, plus the app's `headers` setting); `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-csrf-token`, `x-xsrf-token` and `x-api-key` are refused even when an app lists them.
- **Bodies** (request and response) are not recorded: reading a request body in a hook would consume it before the app, and bodies are where personal data lives.
- **SQL bindings** are not recorded (they are user data); the SQL text is parameterised and pattern-redacted.
- **Shape** is bounded: depth, items, characters, and 64 KiB per entry.

## 6. Access (deny by default)

The API is served under `path` (default `/_strutvane/inspector`) by an `http.onRequest` handler (`inspector.serve`, after `auth.identity`). Every request is checked by the gate:

- **The app binds a gate** (`InspectorGateToken`). `permissionGate()` admits a signed-in **platform** actor (no tenant: entries cross tenants) whom the `PermissionProvider` grants `inspector.view`.
- **No gate bound:** closed, except *local mode*: `APP_ENV=local`, the `local` setting on (default), and the socket peer is loopback (never `X-Forwarded-For`).
- **Denied or failing gate:** the handler does not answer, so the app's own 404 does: a hidden inspector looks exactly like a missing path (no enumeration).
- Only `GET` (and `HEAD`) are served; anything else is `405 inspector_method_not_allowed` for admitted callers.
- Errors are RFC 9457 problems with lowercase `snake_case` codes from one catalog (`src/errors.ts`): `inspector_invalid_config`, `inspector_invalid_query`, `inspector_not_found`, `inspector_method_not_allowed`, `inspector_unavailable`, `inspector_internal_error`. Messages never echo request input, SQL or stack traces.

## 7. Connections used (integration map)

Only these, all from the published `@strutvane/framework` (peer + dev dependency):

1. **Contracts** (types): `HttpRequestHookPayload`, `HttpResponseHookPayload`, `Actor`, `PermissionProvider`, `Logger`.
2. **Container tokens:** `DatabaseConnectionToken`, `QueueManagerToken`, `EventBusToken`, `HooksToken`, `LoggerToken`, `ClockToken`, `PermissionProviderToken`; its own `InspectorGateToken`, `InspectorRecorderToken`.
3. **Hooks:** `http.onRequest`, `http.onResponse`.
4. **Domain events:** `notification.sent`, `notification.failed`.
5. **Installer:** `node strut install:inspector` (package.json `strutvane.installer`).
6. **HTTP + manifest:** the read-only JSON API, declared in `strutvane.installs.routes`.

It imports no other add-on.

## 8. Framework gaps found

| Gap | Effect on 0.1 | Proposed seam |
|---|---|---|
| No log-record listener (`LogManager` has no `onRecord`/tap; `LoggerToken` can't be decorated) | logs not recorded | `Log.listen((record) => …)` after redaction, or a `log.onRecord` hook |
| No way for a provider to add an exception reporter (`ExceptionsConfig` is app-only; `ExceptionHandler` has no `report(reporter)` after boot) | the app adds `e.report(inspectorReporter)` in `bootstrap/app.ts` by hand; the reporter finds the recorder through a module-level slot | `ExceptionHandler.reportUsing(reporter)` from providers, or an `exception.reported` hook |
| No mail events (`MailManager` emits nothing on send) | only notifications are recorded | `mail.sending` / `mail.sent` domain events with envelope metadata (never bodies) |
| No cache events | cache not recorded | `cache.hit` / `cache.missed` / `cache.written` / `cache.forgotten` listener on `CacheManager` |
| `redactString` (the free-text secret patterns) is not exported from `/core` | the inspector carries its own copy of the text patterns (the same as `@strutvane/queue-dashboard`) | export it next to `sensitiveKeyMatcher` |
| `QueryEvent` has no connection name or request id | the inspector reads the request id from `currentContext()` and records the default connection only | add `connection` to `QueryEvent`; let `DatabaseManager` expose `onQuery` across connections |
| Installer patch helpers for v2 `bootstrap/providers.ts` / `config/index.ts` are not in the devkit | copied from queue-dashboard (`src/install/patch.ts`) | move them into `@strutvane/framework/devkit` |

## 9. Threat model

| Threat | Mitigation | Tested by |
|---|---|---|
| **Data exposure** (secrets, tokens, session cookies end up in the table or the API) | redaction at record time (§5), header allow-list with a refuse-list, no bodies, no bindings, bounded entries | `test/redact.test.ts`, `test/watchers.test.ts` ("no secret anywhere") |
| **PII** in staging copies of real data | off by default; app `redact` keys; retention 24 h; no IPs recorded | settings and pruning tests |
| **Auth bypass / enumeration** | deny by default; gate failure = closed; hidden = app's own 404; tenant actors refused by `permissionGate`; local mode only on a loopback socket in `APP_ENV=local` | `test/handler.test.ts` (access matrix, same-as-unknown-path) |
| **Enabled in production by mistake** | refused without `INSPECTOR_ALLOW_PRODUCTION=true`; warns when overridden | `test/activation.test.ts`, provider tests |
| **Storage growth / DoS** (a request loop fills the database) | bounded buffer with drop counting; retention + `maxEntries` cap pruning; per-entry size cap; page size ≤ 100 | `test/store.test.ts`, `test/recorder.test.ts` |
| **Self-amplification** (recording the inspector's own queries) | `AsyncLocalStorage` guard + table-name filter | `test/recorder.test.ts` |
| **Query-string injection into the API** | strict parsing of `type`, `status`, `request_id`, `cursor`, `limit`; parameterised SQL only | `test/query.test.ts`, fuzzed with fast-check |
| **Recorder breaks the app** | every watcher swallows and rate-limits its own errors; flush failures keep the app running | `test/recorder.test.ts` |
