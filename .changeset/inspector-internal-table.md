---
"@strutvane/inspector": patch
---

The installed migration now creates `inspector_entries` as an internal table (`{ internal: true }`, like the framework's own tables), so `node strut migrate` no longer lists it as an app resource in `.strutvane/resources.json`. The README documents `node strut add inspector` as the install command (`node strut install:inspector` arrives with framework 0.5) and no longer says the package is unpublished, and the package description no longer claims to record logs and mail, which 0.1 does not.
