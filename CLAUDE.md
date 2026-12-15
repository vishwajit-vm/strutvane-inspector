# CLAUDE.md: Strutvane Inspector (`@strutvane/inspector`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

A request inspector for Strutvane apps (Laravel Telescope): records requests, queries, exceptions, queue jobs and notifications into `inspector_entries` and serves them as a read-only JSON API. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0` from 0.2) through its public subpaths (`/`, `/core`, `/contracts`, `/database`, `/queue`, `/devkit`), never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.2.0 is on npm `latest` (checked 2026-12-14; 0.1.1: internal table, README; 0.1.2: local mode checks the `Host` header). See `NEXT.md` and `RELEASE-READINESS.md`.
- 0.2.0 (RFC-0016 admin screen, `meta.page`, `inspector.*` catalog, `uiPath`) is merged on `main`; dev dependency and lockfile on the published framework 0.5.0.
- 0.2.1 (`fix/acceptance-1214`, D-07): Docker mode keeps local mode closed on purpose (the gateway address is never trusted); installer and boot warn and point to a gate.
- 0.3.0 (`feat/access-token`): `INSPECTOR_TOKEN` per draft RFC-0026; PR open, waits for the RFC.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main` (see NEXT.md).

## Code map

| Path | What |
|---|---|
| `src/settings.ts` | `config/inspector.ts` validation (unknown keys refused) |
| `src/activation.ts` | Off / on / production refused / production allowed |
| `src/token/*`, `src/token-access.ts` | RFC-0026 `INSPECTOR_TOKEN`: constant-time compare, bearer, signed session cookie + CSRF, failure limiter, sign-in host / same-origin rules, the `token` setting, `.env` rotation, the `inspector:token` command (`src/commands.ts`). The `src/token/*` files are identical in `@strutvane/log-viewer` until the framework offers them |
| `src/access.ts` | Deny-by-default access: same-origin only, local mode (APP_ENV=local, no trusted proxies, no forwarding headers, loopback address + host; never a Docker gateway), `permissionGate()` (exact grant) |
| `src/redact.ts` | Redactor (framework key matcher + free-text patterns, size bounds); same as queue-dashboard's |
| `src/recorder.ts` | Bounded buffer, batched writes, pruning, `withoutRecording` guard |
| `src/store/*` | `inspector_entries` DDL and the database store (cursor paging, prune by age and count) |
| `src/watchers/*` | Entry builders: request, query, exception (+ `inspectorReporter`), job, notification; `url.ts` masks token-like path segments and reduces URLs to their origin |
| `src/http/*` | Read-only API handler, strict query parser, RFC 9457 responses |
| `src/provider.ts` | Service provider: hooks, `onQuery`, `manager.listen`, bus events, tokens, screen registration |
| `src/screen.ts` | The RFC-0016 `table-timeline` screen entry and its registration (`visible` = the API's access rule) |
| `src/messages.ts` | The `inspector.*` catalog: screen labels, problem texts, query details |
| `src/installer.ts`, `src/install/*` | `node strut add inspector` (`install:inspector` from framework 0.5); the migration creates the table `{ internal: true }` |

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process.

## Gotchas

- Redact **before** `recorder.record()`, never on the way out: the table outlives the request.
- Anything the inspector itself runs (flush, prune, API reads) must be inside `withoutRecording`, or its own SQL gets recorded.
- The test client's `actor` only works with `APP_ENV=testing`; local-mode tests use `APP_ENV=local` and no actor.
- Never log database error messages (they can quote data): names and codes only.
- Never store a concrete request path: use the route template, or `maskPath()` when nothing matched.
- Content size budgets are per entry type (`CONTENT_BUDGET` in `src/store/store.ts`).

## Boundaries (non-negotiable)

- Connections used: hooks (`http.onRequest`, `http.onResponse`), container tokens (`ScreenRegistryToken`, `DatabaseConnectionToken`, `QueueManagerToken`, `EventBusToken`, `HooksToken`, `LoggerToken`, `ClockToken`, `PermissionProviderToken`), domain events (`notification.sent`, `notification.failed`), installer, HTTP.
