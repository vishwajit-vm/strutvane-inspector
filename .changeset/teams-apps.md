---
'@strutvane/inspector': patch
---

Teams apps (#19):

- The migration creates `inspector_entries` as `{ internal: true, global: true }`. In a teams app the ORM refuses every statement on a table that has neither the tenant column nor `global` (`tenant_scope_missing`), so 0.2.1 recorded nothing and its prune failed every minute. Entries cover every team on purpose, and only platform actors may read them, so the table is shared bookkeeping, like the framework's cache table. If you installed an earlier version in a teams app, the table is empty: add a migration that drops it, and create it again with `{ internal: true, global: true }`.
- `permissionGate()` now admits a platform admin whose role holds `*` when `inspector` is in `wildcardExclude` and `inspector.view` is granted by name. Its random-resource check matched that `*` and refused every such admin, so the API answered 404. Wildcards that reach the permission (`*` without the exclusion, `inspector.*`, `*.view`) are still refused. README and `config/inspector.ts` show the setup.
