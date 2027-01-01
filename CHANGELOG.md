# @strutvane/inspector

## 0.2.5

### Patch Changes

- 2498aca: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.2.4

### Patch Changes

- 9ebedbc: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.2.3

### Patch Changes

- a5f0157: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.2.2

### Patch Changes

- 2842f7e: Teams apps (#19):
  
  - The migration creates `inspector_entries` as `{ internal: true, global: true }`. In a teams app the ORM refuses every statement on a table that has neither the tenant column nor `global` (`tenant_scope_missing`), so 0.2.1 recorded nothing and its prune failed every minute. Entries cover every team on purpose, and only platform actors may read them, so the table is shared bookkeeping, like the framework's cache table. If you installed an earlier version in a teams app, the table is empty: add a migration that drops it, and create it again with `{ internal: true, global: true }`.
  - `permissionGate()` now admits a platform admin whose role holds `*` when `inspector` is in `wildcardExclude` and `inspector.view` is granted by name. Its random-resource check matched that `*` and refused every such admin, so the API answered 404. Wildcards that reach the permission (`*` without the exclusion, `inspector.*`, `*.view`) are still refused. README and `config/inspector.ts` show the setup.

## 0.2.1

### Patch Changes

- Docker mode: say why local mode doesn't open from the browser, and what to do (D-07). A published port reaches the app from the container network's gateway address, not loopback, and local mode keeps refusing it on purpose: whether that address stands for your machine alone depends on the host-side port mapping, which the container can't see (Docker Desktop, rootless Docker and Podman deliver every network client from the same gateway address). Trusting it would open the inspector to the whole network after a one-word edit of the compose file.
  
  - `node strut add inspector` warns in a Docker-mode app (`docker/compose.yaml` present) and names the fix: bind a gate (`permissionGate()` plus the `inspector.view` permission) and sign in.
  - Boot logs one warning while local mode is on, `APP_ENV=local`, `STRUTVANE_IN_CONTAINER=1` and no gate is bound. `local: false` silences it.
  - README: a "Docker mode: bind a gate" note explaining why.
  - Regression tests: gateway and other private peers, spoofed forwarding headers, production, and the container marker never open local mode; a bound gate still admits.

## 0.2.0

### Minor Changes

- 1eceb28: The inspector now appears in `@strutvane/ui` as an admin screen (RFC-0016). Needs `@strutvane/framework` 0.5.
  
  - **Admin screen:** the provider registers one `table-timeline` screen at `/inspector` (new setting `uiPath`), in the sidebar group "Developer": a newest-first table with tabs per entry type, filters (type, status, request id), a detail panel with the SQL or stack, and a "Same request" drill-down. It is registered only while the inspector is on, and never shown when the API would refuse: the screen's check is the API's own access rule (which gets the check's abort signal), it is never shown to users in a tenant, and guests see it only in local mode. A page already at `/inspector` stops the boot with `screen_path_conflict`; move the screen with `uiPath`.
  - **List paging block:** `GET …/api/entries` also answers `meta: { page: { size, hasMore, nextCursor } }` (the framework's list shape). `next_cursor` stays for 0.1 clients (deprecated).
  - **Message catalog:** every screen label, problem title and hint, and query error detail now comes from the `inspector.*` catalog (`INSPECTOR_MESSAGES_EN`, added with `app.addMessages`), so apps can reword or translate them.
  - The framework peer is now `^0.5.0`.

## 0.1.2

### Patch Changes

- Local mode also checks the `Host` header: it must name a loopback host (`localhost`, `127.x.y.z` or `[::1]`, any port), and a request without one is refused. A warning is logged at boot when local mode is on and `APP_URL` is not a loopback address. The README says local mode is for your own machine only, never behind a reverse proxy or tunnel.

## 0.1.1

### Patch Changes

- 7b05c2a: The installed migration now creates `inspector_entries` as an internal table (`{ internal: true }`, like the framework's own tables), so `node strut migrate` no longer lists it as an app resource in `.strutvane/resources.json`. The README documents `node strut add inspector` as the install command (`node strut install:inspector` arrives with framework 0.5) and no longer says the package is unpublished, and the package description no longer claims to record logs and mail, which 0.1 does not.

## 0.1.0

### Minor Changes

- bca83a1: First release of `@strutvane/inspector`, a request inspector in the spirit of Laravel Telescope, for `@strutvane/framework` 0.4. It records requests, queries, exceptions (through `inspectorReporter`), queue jobs and notifications into `inspector_entries`, redacted at record time and pruned by age and count, and serves them as a read-only JSON API behind a deny-by-default gate. It is off unless `INSPECTOR_ENABLED=true` and refuses to run with `APP_ENV=production` unless `INSPECTOR_ALLOW_PRODUCTION=true`. `node strut install:inspector` writes the config, the migration, the env keys and the provider. The UI screens come in a later release.
