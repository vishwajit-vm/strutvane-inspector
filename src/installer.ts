/**
 * `@strutvane/inspector/installer`: what `node strut add inspector` (and, from framework 0.5,
 * `node strut install:inspector`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/inspector.ts` (never overwriting yours);
 * 2. writes the `create_inspector_entries_table` migration (fixed name: installing twice never
 *    makes a second copy);
 * 3. adds `INSPECTOR_ENABLED=false` and `INSPECTOR_ALLOW_PRODUCTION=false` to `.env` and
 *    `.env.example` (installing never switches recording on);
 * 4. lists `InspectorServiceProvider` in `bootstrap/providers.ts` and `inspector` in
 *    `config/index.ts`.
 *
 * Every step is idempotent and independent of other packages, so the install order never changes
 * the result (ECOSYSTEM rule 3). A file in a shape the installer doesn't recognise is left
 * untouched, with the exact line to add printed instead.
 *
 * Uninstall removes the provider, the config-index entry and the env keys, and keeps the config
 * file, the migration and the table (dropping a table is a decision for a migration).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import {
  addToConfigIndex,
  addToProviders,
  CONFIG_INDEX_EDIT,
  type ListEdit,
  PROVIDER_EDIT,
  removeFromConfigIndex,
  removeFromProviders,
} from './install/patch.ts'
import { CONFIG_PATH, CONFIG_SOURCE, MIGRATION_PATH, MIGRATION_SOURCE } from './install/stubs.ts'

const PROVIDERS_FILE = 'bootstrap/providers.ts'
const CONFIG_INDEX_FILE = 'config/index.ts'
const ENV_KEYS = ['INSPECTOR_ENABLED', 'INSPECTOR_ALLOW_PRODUCTION'] as const
/** The compose file create-strutvane writes in Docker mode. */
const COMPOSE_FILE = 'docker/compose.yaml'

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop' })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/inspector',
  description: 'Inspector: config, entries table migration and provider',
  async install(ctx: DevkitInstallContext): Promise<void> {
    if (await ctx.fs.exists(CONFIG_PATH)) ctx.log.info(`${CONFIG_PATH} exists; kept as it is.`)
    else await ctx.fs.write(CONFIG_PATH, CONFIG_SOURCE)
    if (!(await ctx.fs.exists(MIGRATION_PATH))) await ctx.fs.write(MIGRATION_PATH, MIGRATION_SOURCE)
    await ctx.env.add('Inspector (@strutvane/inspector)', [
      {
        key: 'INSPECTOR_ENABLED',
        value: 'false',
        comment: 'Record requests, queries, exceptions, jobs and notifications (development only)',
      },
      {
        key: 'INSPECTOR_ALLOW_PRODUCTION',
        value: 'false',
        comment: 'Let INSPECTOR_ENABLED work when APP_ENV=production (keep false)',
      },
    ])
    await patch(ctx, PROVIDERS_FILE, PROVIDER_EDIT, addToProviders)
    await patch(ctx, CONFIG_INDEX_FILE, CONFIG_INDEX_EDIT, addToConfigIndex)
    ctx.log.info('Run `node strut migrate` to create the inspector_entries table.')
    ctx.log.info(
      'Set INSPECTOR_ENABLED=true in .env to record. The API is closed until you grant access: app.container.value(InspectorGateToken, permissionGate()) in a provider plus the inspector.view permission, or APP_ENV=local on localhost.',
    )
    // Docker mode (the installer's generated compose file): say up front that local mode won't
    // open from the browser, and why, instead of leaving the developer with a 404.
    if (await ctx.fs.exists(COMPOSE_FILE)) {
      ctx.log.warn(
        `This app runs in Docker (${COMPOSE_FILE}): local mode does not open from your browser there, because Docker delivers published-port requests from its gateway address, not loopback, and the app cannot tell whether the port is published to your machine only or to your whole network. Bind a gate (permissionGate() and the inspector.view permission) and sign in.`,
      )
    }
    ctx.log.info(
      'To record exceptions, add exceptions.report(inspectorReporter) in withExceptions in bootstrap/app.ts.',
    )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    await unpatch(ctx, PROVIDERS_FILE, PROVIDER_EDIT, removeFromProviders)
    await unpatch(ctx, CONFIG_INDEX_FILE, CONFIG_INDEX_EDIT, removeFromConfigIndex)
    await ctx.env.remove(ENV_KEYS)
    ctx.log.info(
      `Kept ${CONFIG_PATH}, the migration and the inspector_entries table. Remove them yourself if you no longer need them.`,
    )
  },
}

export default installer

async function patch(
  ctx: DevkitInstallContext,
  file: string,
  edit: ListEdit,
  apply: (source: string, edit: ListEdit) => string | undefined,
): Promise<void> {
  if (!(await ctx.fs.exists(file))) {
    ctx.log.warn(`${file} not found. Add by hand: ${edit.importLine}, and list ${edit.name}.`)
    return
  }
  const source = await ctx.fs.read(file)
  const next = apply(source, edit)
  if (next === undefined) {
    ctx.log.warn(
      `${file} has a shape the installer does not edit. Add by hand: ${edit.importLine}, and list ${edit.name}.`,
    )
    return
  }
  if (next !== source) await ctx.fs.write(file, next, { overwrite: true })
}

async function unpatch(
  ctx: DevkitInstallContext,
  file: string,
  edit: ListEdit,
  apply: (source: string, edit: ListEdit) => string,
): Promise<void> {
  if (!(await ctx.fs.exists(file))) return
  const source = await ctx.fs.read(file)
  const next = apply(source, edit)
  if (next !== source) await ctx.fs.write(file, next, { overwrite: true })
}
