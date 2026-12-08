# @strutvane/inspector

## 0.1.0

### Minor Changes

- bca83a1: First release of `@strutvane/inspector`, a request inspector in the spirit of Laravel Telescope, for `@strutvane/framework` 0.4. It records requests, queries, exceptions (through `inspectorReporter`), queue jobs and notifications into `inspector_entries`, redacted at record time and pruned by age and count, and serves them as a read-only JSON API behind a deny-by-default gate. It is off unless `INSPECTOR_ENABLED=true` and refuses to run with `APP_ENV=production` unless `INSPECTOR_ALLOW_PRODUCTION=true`. `node strut install:inspector` writes the config, the migration, the env keys and the provider. The UI screens come in a later release.
