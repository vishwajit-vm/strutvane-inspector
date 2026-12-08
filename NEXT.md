# NEXT: `feat/inspector-0.1` (@strutvane/inspector 0.1)

Last updated 2026-12-08 ~22:10 IST by an agent (account A coordinator's sub-agent). Not pushed; the coordinator pushes.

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

## Results (re-run by this agent, not yet by the coordinator: *agent-reported*)

- `npm ci` OK (npm 11.19.0); `check-deps.mjs` and `check-code-rules.mjs` OK.
- `npm run ci` run 1: exit 0. Run 2: exit 0, **10 files, 152 tests passed**, type errors none, coverage 96.21 / 92.45 / 98.27 / 97.19 (stmts / branches / funcs / lines), build OK. Run 3 not done (the machine was running other gates).

## Failures / known limits

- None open in the gate.
- `tables.ts` MySQL/MariaDB branch is untested (no Docker suites in this repo yet; DDL only uses portable types). `provider.ts` branch coverage is the lowest (76.66%): the "no database connection" path is not reachable in a booted app (the framework always binds `DatabaseConnectionToken`).

## Next

1. Coordinator: re-run the gate 3×, review the diff (`strutvane-ecosystem-guardian`, `security-reviewer`), port `RFC.md` to the hub as the next RFC number, and add `inspector` as a `library` target in strutvane-tooling `manifest.json` (then `sync.mjs --check` here should show no drift).
2. UI screens (deferred): list + detail per type, request timeline (request + its queries/exceptions); either in this package (served page, like queue-dashboard) or as `@strutvane/ui` screens through the HTTP + manifest connection. Needs a decision.
3. `inspector:prune` and `inspector:clear` commands (package.json `strutvane.commands`).
4. Framework gaps to raise as framework issues (RFC §8): log-record listener, provider-level exception reporter, mail events, cache events, export `redactString`, `connection` on `QueryEvent`, v2 installer patch helpers in devkit.
5. Real-server suites (PostgreSQL/MySQL/MariaDB via `test:integration`) for the store.
6. Before release: `RELEASE-READINESS.md` gates R1–R9, `RELEASE_ENABLED` + npm trusted publisher (the lead).

## How to verify

```bash
cd packages/_work/inspector   # or the repo after merge
npm ci
npm run ci                     # expect 152 tests passed, coverage ≥ 90/90/85/90, build OK
node .github/scripts/check-code-rules.mjs
node .github/scripts/check-deps.mjs
```
