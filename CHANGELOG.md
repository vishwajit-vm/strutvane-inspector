# @strutvane/inspector

## 0.1.2

### Patch Changes

- Local mode also checks the `Host` header: it must name a loopback host (`localhost`, `127.x.y.z` or `[::1]`, any port), and a request without one is refused. A warning is logged at boot when local mode is on and `APP_URL` is not a loopback address. The README says local mode is for your own machine only, never behind a reverse proxy or tunnel.

## 0.1.1

### Patch Changes

- 7b05c2a: The installed migration now creates `inspector_entries` as an internal table (`{ internal: true }`, like the framework's own tables), so `node strut migrate` no longer lists it as an app resource in `.strutvane/resources.json`. The README documents `node strut add inspector` as the install command (`node strut install:inspector` arrives with framework 0.5) and no longer says the package is unpublished, and the package description no longer claims to record logs and mail, which 0.1 does not.

## 0.1.0

### Minor Changes

- bca83a1: First release of `@strutvane/inspector`, a request inspector in the spirit of Laravel Telescope, for `@strutvane/framework` 0.4. It records requests, queries, exceptions (through `inspectorReporter`), queue jobs and notifications into `inspector_entries`, redacted at record time and pruned by age and count, and serves them as a read-only JSON API behind a deny-by-default gate. It is off unless `INSPECTOR_ENABLED=true` and refuses to run with `APP_ENV=production` unless `INSPECTOR_ALLOW_PRODUCTION=true`. `node strut install:inspector` writes the config, the migration, the env keys and the provider. The UI screens come in a later release.
