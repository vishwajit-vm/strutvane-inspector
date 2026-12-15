# NEXT: `feat/inspector-0.1` (@strutvane/inspector 0.1)

## `feat/access-token` (2026-12-15, agent for the account A coordinator): 0.3.0, RFC-0026, PR open, not merged

Depends on RFC-0026 acceptance (hub PR #60, draft); defaults are provisional (`token.environments` default `['local']`).
- **Done:** `src/token/*` (constant-time compare over SHA-256 digests, bearer parsing, signed session cookies with a per-sign-in nonce and a session-derived CSRF token, cookie flags, a bounded per-address failure limiter, sign-in host and same-origin rules, the `token` setting, `.env` rotation through the devkit, the `inspector:token` command), `src/token-access.ts`, handler routes `/login`, `/logout`, `/api/session`, provider wiring (token via `app.env`, Docker boot line), installer (`secret: true`), config stub, README, changeset (minor).
- **Tests:** `test/token-access.test.ts` (attack list: missing/wrong/short/prefix tokens, `?token=`, cross-site, login CSRF, logout CSRF incl. another session's token, expired/rotated/foreign cookies, brute force 429, environments, production warning, gate wins, inspector off, logs/entries/responses scanned for the token incl. malformed JSON), `test/token-unit.test.ts` (fuzzed cookie/bearer parsers), `test/token-compare.test.ts` (structural constant-time proof), `test/commands.test.ts` (real CLI runner, `--show` refusal).
- **Not here (framework follow-ups):** devkit `replaceEnvSecret`, a core `compareSecret`/`toolSession`, the shared rate-limit store, `doctor` token status, local mode inside the container (the request URL carries the bind address `0.0.0.0`).
- **Security review (2026-12-15, security-reviewer agent):** no critical/high. Fixed before the PR: `Secure` also when `APP_URL` is https (TLS-terminating proxy), the failure limiter keys IPv6 by /64 (IPv4-mapped as IPv4) and has a global ceiling (100 a minute), the rotation command warns when the shell environment overrides `.env` and no longer claims an immediate sign-out, a token in `config/inspector.ts` warns (config:cache). RFC wording to amend (lead): §3 "a valid bearer is never blocked" (the code blocks every new bearer presentation while over the limit, which avoids a 200-vs-429 oracle; existing cookie sessions keep working), §3 "the answer clears a stale cookie" (only `GET /login` does, because a refusal must be the app's byte-identical 404), and whether the 429 on API paths should be a 404 (it reveals the tool after 10 wrong bearers).
- **How to verify:** `npm ci`, `npm run ci`; Docker proof in `packages/_work/_acceptance/ACCEPTANCE-2026-12-15-tokens.md`.


## `fix/acceptance-1214` (2026-12-14, agent for the account A coordinator): 0.2.1, D-07, PR open, not merged

Acceptance D-07 (Docker report 2026-12-13): in Docker mode local mode never opens from the host browser, because a published port reaches the container from the network gateway, not loopback.
- **Decision: local mode keeps refusing the gateway.** Whether the gateway stands for the developer alone depends on the host-side port mapping (`127.0.0.1:P:P` vs `P:P`), which the container can't see; Docker Desktop, rootless Docker and Podman deliver every network client from that same gateway address, and `Host` is the client's to choose. Trusting it would fail open after a one-word compose edit. Gate = the supported way in.
- `src/installer.ts`: warns in a Docker-mode app (`docker/compose.yaml` exists) with the reason and `permissionGate()`.
- `src/provider.ts`: boot warning while local mode is on, `APP_ENV=local`, `STRUTVANE_IN_CONTAINER=1` and no gate bound at boot.
- `src/access.ts` module docs, README "Docker mode: bind a gate".
- Tests: gateway/private/IPv6/mapped peers refused with loopback Host, spoofed forwarding headers, production/staging/local:false, an IPv4 property (all non-127 peers refused), a gate still admits; end to end through the app (`STRUTVANE_IN_CONTAINER=1`, same answer as an unknown path); the boot warning and its silencers; the installer warning only with a compose file.
- Gate (Windows, *agent-reported*): `npm run ci` exit 0, 12 files, 314 tests, coverage 96.45 / 93.59 / 98.65 / 97.3, build OK.
- Not verified: a real Docker run (no container was started).
- Follow-up for the lead (needs an RFC amendment, not built): an `INSPECTOR_TOKEN` bearer like `LOG_VIEWER_TOKEN` would give Docker users a way in without auth.

## `feat/admin-screens`: release-prepared as 0.2.0 (2026-12-13, agent for the account A coordinator)

- Merged `origin/main` b058a1d (PR #11, fix/0.1.2; no file changes, the branch already had it). Framework 0.5.0 is on
  npm: `npm install` refreshed the lockfile from the registry (0 `file:` entries; peer `^0.5.0`, dev `0.5.0`,
  `strutvane.framework`/`compat` `^0.5.0` were already set). CLAUDE.md status updated.
- Gate (Windows, Node 24.21): 3x in a row green, 291 passed each (coverage 96.4 / 93.49 / 98.64 / 97.27).
- `changeset version` → 0.2.0; lockfile root lines 3/9 bumped; gate green again after versioning.
- PR to `main` opened, not merged: the coordinator verifies and merges; the lead approves the staged release.

## `feat/admin-screens` (2026-12-13, agent for the account A coordinator): RFC-0016 step 3, not merged

Branch from `origin/main` 709b971 (0.1.1). **RFC-0016 is accepted** (decision #148). Built and tested against the framework
tarball `packages/_work/_tarballs/strutvane-framework-0.5.0-pre.tgz` (from framework `release/0.5.0`, installed with
`npm install --no-save`; its package.json still says 0.4.2). package.json: peer `^0.5.0`, dev `0.5.0`,
`strutvane.framework`/`compat` `^0.5.0`; **lockfile untouched**, so `npm ci` and GitHub CI fail until framework 0.5.0
is on npm (expected). Then: `npm install` to refresh the lockfile, re-run the gate, PR. No PR, no merge, no `changeset version`.

### Done (RFC-0016 §4.1)
- **Screen** `src/screen.ts`: `inspectorScreen(settings)` is the RFC §4.1 `table-timeline` entry (id `inspector`, path
  `uiPath`, nav Developer / `activity` / 10, list `{path}/api/entries` cursor/limit 50/100 newest-first, rowKey `id`,
  timeField `createdAt`, 5 columns, 6 tabs, filters type (enum) / status (32) / request_id (64), detail with SQL/stack
  `showIf`, "Same request" link, refresh 10 s). Labels are `ScreenText` catalog keys (no fallback: the catalog is
  registered). `inspectorScreenRegistration()`: `audience: 'platform'`, `visible` = the API's own rule
  (`handler.admitted()` = `admits()`), `guests: true` **only while local mode can apply** (`local` on, `APP_ENV=local`,
  `TRUST_PROXY` 0), so a custom gate that admits guests never opens the screen to guests elsewhere.
- **Provider**: `register()` adds `INSPECTOR_MESSAGES_EN` with `app.addMessages`; `boot()` registers the screen via
  `app.make(ScreenRegistryToken).for('@strutvane/inspector')` only when the inspector is active (off, production
  refused, or no database → no screen); without the token, a debug line and no screen.
- **`meta.page`** on the list (`{ size: limit, hasMore, nextCursor? }`); `next_cursor` kept (deprecated).
- **Catalog** `src/messages.ts` (`inspector.*`): screen labels, problem titles/hints (`PROBLEMS` is now built from it),
  query error details. `inspectorMessage(key, params)` fills `{placeholders}`.
- **Setting `uiPath`** (default `/inspector`; refused inside/around `path`, malformed, `//`); added to the config stub.
- Coordinator's security re-review items (2026-12-13): **local mode already required `APP_ENV=local` AND a loopback
  client** (plus loopback host, no forwarding headers, `TRUST_PROXY` 0) in 0.1.x, both for the API and now the screen;
  no code change was needed. Regression tests added (`test/screen.test.ts`, "local mode needs APP_ENV=local AND a
  loopback client": local+loopback allowed; local+remote, production (allowed to run)+loopback, staging+loopback,
  development+loopback, same-host proxy (`Via`) denied, API and screen agreeing). **Entry ids**: the detail endpoint
  already accepted only lowercase UUIDs (`ENTRY_ID`) and answers `404 inspector_not_found` for anything else; tests
  for `''`, `.`, `..`, `%2e%2e`, `%2E`, `%2F`, uppercase, a bad hex digit, an extra segment, `%00`, 300 chars. The
  list's `cursor` is refused with **400** `inspector_invalid_query` (not 404) for `''`, `.`, `..`, `%2e%2e`, … :
  a query parameter, documented as 400 in 0.1, and RFC §3.5 lets a hand-edited URL get the endpoint's own 400
  (a 404 would make the ui show "not found or no access" for the whole screen). Flag if the coordinator wants 404.
- Tests: `test/screen.test.ts` (49: served entry = RFC entry with catalog text; access matrix through the framework's
  real manifest: local mode guest yes, remote/public host/forwarded/cross-site/TRUST_PROXY/local off/staging no;
  permissionGate: granted platform actor yes, no grant / tenant member with grant / guest / wildcard no; throwing and
  hanging gate hide the screen only; no screen when off / production / no database; `register()` resolves nothing;
  registry frozen after boot; `uiPath` moves it; a GET route at `/inspector` → `screen_path_conflict`; app catalog
  rewording; `meta.page`), `test/messages.test.ts` (4), `test/types.test-d.ts` (+1).
- README "The admin screen", API shape, `uiPath`; minor changeset `.changeset/admin-screen.md`.

- **Merged `fix/0.1.2`** (local mode also requires a loopback `Host` header; harness sends `Host` as a header from a
  fixed bind origin; boot warning when local mode is on and `APP_URL` is not loopback; version 0.1.2). Conflicts only
  in `NEXT.md` and the config stub (both sides kept).
- Review lows: docs now say the screen is "never shown when the API would refuse" (a slow gate can hide it even when
  the API would answer); `InspectorAccessContext.signal` (optional, additive) is passed to the gate: the request's
  signal in the API, the check's budget signal in `visible`; `permissionGate()` skips its probes once aborted. Tests:
  both signals reach the gate; a 400 ms provider hides the screen and the probes never run.

### Deviations
1. `guests: true` only while local mode can apply (above), not unconditionally.
2. New setting `uiPath` (the framework's `screen_path_conflict` hint names the add-on's path setting).
3. Problem titles/hints and query details moved to the catalog too (RFC §3.8), but the API still answers them in English
   (no per-request locale for problems yet).
4. Bad `cursor` stays a 400 (above).

### Left for the release
- Framework 0.5.0 on npm → `npm install` (lockfile) → gate 3x → PR → `changeset version` (0.2.0).
- `security-reviewer` / `strutvane-ecosystem-guardian` were not run on this diff by this agent.
- e2e with ui `feat/admin-screens` in a real browser (ui NEXT.md).

### Gate
`npm.cmd run ci` with the tarball installed (after `npm ci` + `npm install --no-save <tarball>`), *agent-reported*:
- at 1eceb28: 3 runs in a row (02:58–02:59 IST), each exit 0, 12 files, 278 passed, coverage 96.55 / 93.52 / 98.62 /
  97.35, build OK (logs `packages/_work/_test-logs/inspector-screens-1213-gate{1,2,3}.log`);
- after merging `fix/0.1.2` and the review lows: 3 runs in a row (03:15–03:15 IST), each exit 0, **12 files, 291
  passed**, coverage 96.4 / 93.49 / 98.64 / 97.27, build OK (logs `…/inspector-screens-1213b-gate{1,2,3}.log`).
Baseline on 0.1.1 with the tarball: 10 files, 224 passed.
## `fix/0.1.2` (2026-12-13, agent for the account A coordinator): 0.1.2 patch, PR open, not merged

From `origin/main` 709b971 (0.1.1); framework 0.4.1 from npm (the lockfile's pin), no tarball.
- Local mode also requires a loopback `Host` header (`localhost`, `*.localhost`, `127.x.y.z`, `[::1]`, any port);
  a missing or malformed `Host` denies (`hostHeaderName`, `hasLoopbackHostHeader` in `src/access.ts`). The URL-host
  check stays.
- Test harness: request URLs use a fixed bind origin (`BIND_ORIGIN` = `http://127.0.0.1:3000`, as the framework's
  Node server builds them) and `host` is sent as a real header (`null` = none).
- Tests: unit (public names, ports, IPv6, garbage, missing Host, gate unaffected, fast-check on `hostHeaderName`);
  through the app: a public Host + loopback peer + no forwarding headers is hidden (failed before the change), loopback
  Hosts admitted, missing Host hidden; boot warning when local mode is on and `APP_URL` is not loopback.
- README: local mode never behind a reverse proxy or tunnel; config stub comment. Patch changeset, versioned to
  0.1.2 (`changeset version`), lockfile root version bumped (lines 3 and 9).
- Gate *(agent-reported)*: `npm.cmd run ci` 3 runs in a row, each exit 0: 10 files, 235 passed, coverage 96.46 / 93.26 / 98.5 / 97.4, build OK (logs `packages/_work/_test-logs/inspector-012-gate{1,2,3}.log`). Baseline 0.1.1: 224.

## `fix/0.1.1` (2026-12-12, agent for the account A coordinator): 0.1.1 patch, not merged

From the acceptance run of 2026-12-12 (`packages/_work/_acceptance/ACCEPTANCE-2026-12-12.md`, J-05, J-07, J-11):
- The migration stub creates `inspector_entries` with `{ internal: true }`, so `migrate` lists it under `internal`, not as an app resource. Test: `test/installer.test.ts` imports the stub as written through the real `migration()` and records `schema.create` (fails on `main` bb7de95). Apps on 0.1.0 keep their already-run migration (README says why).
- README/CLAUDE.md/TSDoc: `node strut add inspector` (`install:inspector` only from framework 0.5); "not on npm" gone; package descriptions no longer claim logs and mail.
- Patch changeset `.changeset/inspector-internal-table.md`. Not versioned.
- Gate *(agent-reported)*: 224 tests passed, coverage 96.63 / 93.31 / 98.47 / 97.49 (stmts / branches / funcs / lines), build OK, in each of 3 consecutive `npm run ci` runs (exit 0).
- Next: coordinator re-runs the gate, versions 0.1.1, merges the PR.

Last updated 2026-12-08 ~22:45 IST by an agent (account A coordinator's sub-agent). Pushed to `origin/feat/inspector-0.1` by the agent.

## Done

- Scaffold: synced library-profile files copied verbatim from strutvane-tooling `origin/main` (dd733c1), package.json (peer + dev `@strutvane/framework` 0.4.1 / `^0.4.0`, `strutvane` block with installer, env keys, migration, route, provider), lockfile.
- `RFC.md`: scope, activation/production refusal, storage and pruning, redaction, access, the six connections, framework gaps, threat model.
- Server side:
  - recorders for requests (hooks), queries (`Connection.onQuery`), exceptions (`inspectorReporter`, app adds it in `withExceptions`), jobs (`QueueManager.listen`), notifications (`notification.sent/failed` on the event bus), all correlated by the framework request id (`currentContext()`);
  - redaction at record time; header allow-list + refuse-list; no bodies, bindings or IPs;
  - `Recorder`: bounded buffer with drop counting, batched writes (100 rows) in a `withoutRecording` guard, prune by age + `maxEntries`, rate-limited warnings with names/codes only;
  - `DatabaseEntryStore` (`inspector_entries`, UUIDv7 cursor paging);
  - read-only API `GET {path}/api/entries` (filters `type`, `status`, `request_id`, `cursor`, `limit`) and `GET {path}/api/entries/{id}`; RFC 9457 problems from `src/errors.ts`;
  - access: deny by default, `permissionGate()` (platform actors with `inspector.view`), local mode only for `APP_ENV=local` + loopback socket + loopback host; hidden = app's own 404;
  - provider; installer (`node strut install:inspector`) with uninstall.
- Tests (real SQLite + PGlite; attack-style; fuzzed parsers; type-level), README, CLAUDE.md, changeset (minor → 0.1.0).
- Review follow-ups (2026-12-08, the coordinator's review list; each with tests for the whole class):
  - request entries keep the route template; unmatched paths and exception text mask token-like segments (`src/watchers/url.ts`); `Referer` / `Origin` keep only the origin;
  - local mode also needs no trusted proxies and no forwarding headers; cross-site browser requests are refused in every mode; `InspectorAccessContext.ip` doc corrected; RFC §8 lists the missing raw socket peer seam;
  - request ids cut to 64, a failed batch retried row by row, per-type content budgets (`CONTENT_BUDGET`), prune triggered by count as well as time, `recordUnmatched` (default off) for unmatched 404s;
  - job fields redacted and cut; hand-written SQL string literals replaced by `?`;
  - `permissionGate()` needs the exact grant (wildcards refused);
  - an invalid config fails the boot only when `enabled: true` (otherwise warn and stay off); only `local`, `development`, `testing`, `staging` run without `INSPECTOR_ALLOW_PRODUCTION`;
  - RFC §9 test references corrected.

## Results (re-run by this agent, not yet by the coordinator: *agent-reported*)

- `npm ci` OK (npm 11.19.0); `check-deps.mjs` and `check-code-rules.mjs` OK.
- Before the review follow-ups: `npm run ci` exit 0 twice, 152 tests.
- After the review follow-ups (2026-12-08 ~22:40): `npm run ci` exit 0, **10 files, 223 tests passed**, type errors none, coverage 96.63 / 93.31 / 98.47 / 97.49 (stmts / branches / funcs / lines), build OK; `check-code-rules.mjs` and `check-deps.mjs` OK. One run only (other gates were running on the machine).

## Failures / known limits

- None open in the gate.
- `tables.ts` MySQL/MariaDB branch is untested (no Docker suites in this repo yet; DDL only uses portable types). `provider.ts` branch coverage is the lowest (80.51%): the "no database connection" path is not reachable in a booted app (the framework always binds `DatabaseConnectionToken`).

## Next

1. Coordinator: re-run the gate 3×, re-check the review list against the fixes, review the diff (`strutvane-ecosystem-guardian`, `security-reviewer`), port `RFC.md` to the hub as the next RFC number, and add `inspector` as a `library` target in strutvane-tooling `manifest.json` (then `sync.mjs --check` here should show no drift).
2. UI screens (deferred): list + detail per type, request timeline (request + its queries/exceptions); either in this package (served page, like queue-dashboard) or as `@strutvane/ui` screens through the HTTP + manifest connection. Needs a decision.
3. `inspector:prune` and `inspector:clear` commands (package.json `strutvane.commands`).
4. Framework gaps to raise as framework issues (RFC §8): log-record listener, provider-level exception reporter, mail events, cache events, export `redactString`, `connection` on `QueryEvent`, v2 installer patch helpers in devkit.
5. Real-server suites (PostgreSQL/MySQL/MariaDB via `test:integration`) for the store.
6. Before release: `RELEASE-READINESS.md` gates R1–R9, `RELEASE_ENABLED` + npm trusted publisher (the lead).

## How to verify

```bash
cd packages/_work/inspector   # or the repo after merge
npm ci
npm run ci                     # expect 223 tests passed, coverage ≥ 90/90/85/90, build OK
node .github/scripts/check-code-rules.mjs
node .github/scripts/check-deps.mjs
```
