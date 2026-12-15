/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app, plus the text patcher on every shape it must (and must not) edit.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import type { Migration } from '@strutvane/framework/schema'
import { describe, expect, it } from 'vitest'
import {
  addToConfigIndex,
  addToProviders,
  CONFIG_INDEX_EDIT,
  PROVIDER_EDIT,
  removeFromConfigIndex,
  removeFromProviders,
} from '../src/install/patch.ts'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  MIGRATION_SOURCE,
} from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { tempDir } from './helpers/app.ts'

const PROVIDERS = `// The service providers that run at boot.
import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'
import cache from './cache.ts'

export default { app, cache } satisfies ConfigFiles
`

function skeleton(): string {
  const root = tempDir('inspector-install-')
  mkdirSync(join(root, 'bootstrap'), { recursive: true })
  mkdirSync(join(root, 'config'), { recursive: true })
  mkdirSync(join(root, 'database', 'migrations'), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  writeFileSync(join(root, '.env'), 'APP_NAME=Blog\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "blog", "private": true }\n')
  return root
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

/** A blueprint that accepts every column call (the real one is the framework's; tested there). */
function anyBlueprint(): unknown {
  const chain: unknown = new Proxy(() => chain, { get: () => chain, apply: () => chain })
  return chain
}

/**
 * Run the migration file exactly as the installer writes it (imported through the real
 * `migration()` of `@strutvane/framework/schema`) and record each `schema.create` call.
 */
async function createdTables(): Promise<{ table: string; options: unknown }[]> {
  const repo = resolve(import.meta.dirname, '..')
  mkdirSync(join(repo, '.vitest'), { recursive: true })
  const dir = mkdtempSync(join(repo, '.vitest', 'migration-'))
  try {
    const file = join(dir, 'create_inspector_entries_table.ts')
    writeFileSync(file, MIGRATION_SOURCE)
    const loaded = (await import(pathToFileURL(file).href)) as { default: Migration }
    const created: { table: string; options: unknown }[] = []
    const recorder = {
      create(table: string, define: (t: never) => void, options?: unknown) {
        define(anyBlueprint() as never)
        created.push({ table, options })
      },
    }
    loaded.default.up(recorder as never)
    return created
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('installer', () => {
  it('creates inspector_entries as an internal table, never an app resource (J-11)', async () => {
    expect(await createdTables()).toEqual([
      { table: 'inspector_entries', options: { internal: true } },
    ])
  })

  it('writes config, migration, the env key and registers provider + config', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain("schema.create('inspector_entries'")
    expect(read(root, '.env')).toMatch(/^INSPECTOR_ENABLED=false$/m)
    expect(read(root, '.env')).toMatch(/^INSPECTOR_ALLOW_PRODUCTION=false$/m)
    expect(read(root, '.env.example')).toMatch(/^INSPECTOR_ENABLED=/m)
    expect(read(root, 'bootstrap/providers.ts')).toContain(
      "import { InspectorServiceProvider } from '@strutvane/inspector/provider'",
    )
    expect(read(root, 'bootstrap/providers.ts')).toContain(
      '[AppServiceProvider, InspectorServiceProvider]',
    )
    expect(read(root, 'config/index.ts')).toContain("import inspector from './inspector.ts'")
    expect(read(root, 'config/index.ts')).toContain('{ app, cache, inspector }')
    expect(result.messages.map((message) => message.message).join('\n')).toContain(
      'node strut migrate',
    )
    expect(result.messages.map((message) => message.message).join(' ')).toContain(
      'permissionGate()',
    )
    expect(installerDefault).toBe(installer)
  })

  it('Docker mode (D-07, RFC-0026): says local mode will not open and points to the token', async () => {
    const text = (messages: readonly { message: string }[]) =>
      messages.map((message) => message.message).join('\n')
    const plain = skeleton()
    expect(text((await runInstaller(installer, { projectRoot: plain })).messages)).not.toContain(
      'runs in Docker',
    )
    const docker = skeleton()
    mkdirSync(join(docker, 'docker'), { recursive: true })
    writeFileSync(join(docker, 'docker', 'compose.yaml'), 'services: {}\n')
    const result = await runInstaller(installer, { projectRoot: docker })
    const note = result.messages.find((message) => message.message.includes('runs in Docker'))
    expect(note?.message).toContain('gateway address')
    expect(note?.message).toContain('INSPECTOR_TOKEN at /_strutvane/inspector/login')
    expect(note?.message).toContain('bind a gate')
    expect(result.committed).toBe(true)
  })

  it('generates INSPECTOR_TOKEN into .env only, never prints it, never replaces it', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    const token = /^INSPECTOR_TOKEN=(.*)$/m.exec(read(root, '.env'))?.[1] ?? ''
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(read(root, '.env.example')).toMatch(/^INSPECTOR_TOKEN=$/m)
    expect(read(root, '.env.example')).not.toContain(token)
    const said = result.messages.map((message) => message.message).join('\n')
    expect(said).not.toContain(token)
    expect(said).toContain('INSPECTOR_TOKEN')
    expect(result.diff).not.toContain(token)
    await runInstaller(installer, { projectRoot: root })
    expect(/^INSPECTOR_TOKEN=(.*)$/m.exec(read(root, '.env'))?.[1]).toBe(token)
  })

  it('is idempotent (a second run changes nothing) and keeps an existing config', async () => {
    const root = skeleton()
    await checkIdempotent(installer, { projectRoot: root })
    writeFileSync(join(root, CONFIG_PATH), '// mine\n')
    const again = await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\n')
    expect(again.messages.some((message) => message.message.includes('kept as it is'))).toBe(true)
  })

  it('leaves unrecognised files alone and says what to add', async () => {
    const root = skeleton()
    writeFileSync(join(root, 'bootstrap', 'providers.ts'), 'export default loadProviders()\n')
    rmSync(join(root, 'config', 'index.ts'))
    const result = await runInstaller(installer, { projectRoot: root })
    expect(read(root, 'bootstrap/providers.ts')).toBe('export default loadProviders()\n')
    const warnings = result.messages
      .filter((message) => message.level === 'warn')
      .map((message) => message.message)
    expect(warnings.join('\n')).toContain(
      'bootstrap/providers.ts has a shape the installer does not edit',
    )
    expect(warnings.join('\n')).toContain('config/index.ts not found')
  })

  it('uninstall removes the provider, config entry and env key; keeps config, migration and data', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, '.env')).not.toContain('INSPECTOR_')
    expect(existsSync(join(root, CONFIG_PATH))).toBe(true)
    expect(existsSync(join(root, MIGRATION_PATH))).toBe(true)
  })

  it('a dry run writes nothing', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root, dryRun: true })
    expect(result.committed).toBe(false)
    expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
  })
})

describe('patch', () => {
  it('adds to a one-line list and an empty list, keeping quote and semicolon style', () => {
    expect(addToProviders(PROVIDERS, PROVIDER_EDIT)).toContain(
      '[AppServiceProvider, InspectorServiceProvider]',
    )
    const empty = addToProviders(
      'import type { AnyProvider } from "x";\nconst providers: AnyProvider[] = []\n',
      PROVIDER_EDIT,
    )
    expect(empty).toContain('= [InspectorServiceProvider]')
    expect(empty).toContain(
      'import { InspectorServiceProvider } from "@strutvane/inspector/provider";',
    )
    expect(addToProviders('const providers = [ A ]\n', PROVIDER_EDIT)).toBe(
      "import { InspectorServiceProvider } from '@strutvane/inspector/provider'\nconst providers = [ A, InspectorServiceProvider ]\n",
    )
  })

  it('adds to a multi-line list with its indentation and trailing comma', () => {
    const source = "import x from 'x'\n\nconst providers = [\n    A,\n    B,\n]\n"
    const out = addToProviders(source, PROVIDER_EDIT)
    expect(out).toContain('const providers = [\n    A,\n    B,\n    InspectorServiceProvider,\n]')
    expect(addToProviders('const providers = [\n  A\n]\n', PROVIDER_EDIT)).toContain(
      '[\n  A,\n  InspectorServiceProvider,\n]',
    )
    expect(addToProviders('const providers = [\n]\n', PROVIDER_EDIT)).toContain(
      '[\n  InspectorServiceProvider,\n]',
    )
  })

  it('is idempotent, refuses a name already listed without our import, and unknown shapes', () => {
    const once = addToProviders(PROVIDERS, PROVIDER_EDIT) ?? ''
    expect(addToProviders(once, PROVIDER_EDIT)).toBe(once)
    expect(
      addToProviders('const providers = [InspectorServiceProvider]\n', PROVIDER_EDIT),
    ).toBeUndefined()
    expect(addToProviders('export default []\n', PROVIDER_EDIT)).toBeUndefined()
    expect(addToConfigIndex('export default config\n', CONFIG_INDEX_EDIT)).toBeUndefined()
  })

  it('removal restores the original byte for byte, in every list shape', () => {
    for (const source of [
      PROVIDERS,
      "import x from 'x'\nconst providers = [\n  A,\n  B,\n]\n",
      "import x from 'x'\nconst providers = []\n",
    ]) {
      const added = addToProviders(source, PROVIDER_EDIT) ?? ''
      expect(removeFromProviders(added, PROVIDER_EDIT)).toBe(source)
    }
    const config = addToConfigIndex(CONFIG_INDEX, CONFIG_INDEX_EDIT) ?? ''
    expect(removeFromConfigIndex(config, CONFIG_INDEX_EDIT)).toBe(CONFIG_INDEX)
    expect(removeFromProviders(PROVIDERS, PROVIDER_EDIT)).toBe(PROVIDERS)
    expect(
      removeFromProviders(
        "import { InspectorServiceProvider } from '@strutvane/inspector/provider'\nexport default x\n",
        PROVIDER_EDIT,
      ),
    ).toBe('export default x\n')
  })

  it('puts the import first in a file without imports', () => {
    expect(addToProviders('const providers = []\n', PROVIDER_EDIT)).toBe(
      "import { InspectorServiceProvider } from '@strutvane/inspector/provider'\nconst providers = [InspectorServiceProvider]\n",
    )
  })
})
