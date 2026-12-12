---
"@strutvane/inspector": minor
---

The inspector now appears in `@strutvane/ui` as an admin screen (RFC-0016). Needs `@strutvane/framework` 0.5.

- **Admin screen:** the provider registers one `table-timeline` screen at `/inspector` (new setting `uiPath`), in the sidebar group "Developer": a newest-first table with tabs per entry type, filters (type, status, request id), a detail panel with the SQL or stack, and a "Same request" drill-down. It is registered only while the inspector is on, and never shown when the API would refuse: the screen's check is the API's own access rule (which gets the check's abort signal), it is never shown to users in a tenant, and guests see it only in local mode. A page already at `/inspector` stops the boot with `screen_path_conflict`; move the screen with `uiPath`.
- **List paging block:** `GET …/api/entries` also answers `meta: { page: { size, hasMore, nextCursor } }` (the framework's list shape). `next_cursor` stays for 0.1 clients (deprecated).
- **Message catalog:** every screen label, problem title and hint, and query error detail now comes from the `inspector.*` catalog (`INSPECTOR_MESSAGES_EN`, added with `app.addMessages`), so apps can reword or translate them.
- The framework peer is now `^0.5.0`.
