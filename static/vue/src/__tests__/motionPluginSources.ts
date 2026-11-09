import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/* Disk readers for the MotionPlugin wiring guard (plan task 27).
 *
 * NOT A SUITE: `vitest.config.ts` collects only `*.test` / `*.spec`, so a plain
 * module in `__tests__` is never run as tests. Same receipt as `tokenSources.ts`
 * and `hoverOverlaySources.ts`.
 *
 * WHY `node:fs` AND NOT AN IMPORT: every subject here is a file this guard must
 * observe WITHOUT executing or resolving through Vite — `package.json`,
 * `package-lock.json`, the installed `motion-v` manifest, and six bundle
 * entries. A wiring guard that `import`ed the entry it audits would be auditing
 * the import graph, not the file on disk, and the mutation proof in the task
 * brief (append a second `app.use`, watch a red) needs the raw bytes.
 *
 * `process.cwd()` is `static/vue` (vitest root), same as `tokenSources.ts`. */

export type Json = Record<string, unknown>

/** Honest narrowing instead of non-null: throws a legible error, returns T. */
export function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`)
  return value
}

/** A file off disk. '' on failure, so a guard fails on its own assertion rather
 *  than on a crash with a stack trace instead of a receipt. */
export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** JSON off disk, or null. */
export function readJson(path: string): Json | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Json
  } catch {
    return null
  }
}

/** An object, or null. `package.json` is hand-edited; `packages` must be an
 *  object before it is indexed, and `Object.entries(null)` is a crash. */
export function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null
}

/** A flat string→string map, or null. `null` for ANY non-string value, so a
 *  `dependencies` block with an object in it fails instead of going unnoticed. */
export function asStringRecord(value: unknown): Record<string, string> | null {
  const record = asRecord(value)
  if (record === null) return null
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== 'string') return null
    out[key] = entry
  }
  return out
}

/** Occurrences of a LITERAL, not of a pattern. A second `app.use(MotionPlugin)`
 *  is completely invisible to `toContain`, and detecting it is the whole point. */
export function countOf(source: string, literal: string): number {
  return source.split(literal).length - 1
}

/** Matches of a pattern. The `RegExp` is REBUILT because a `/g` regex carries
 *  `lastIndex` between calls — the classic way a counting guard returns 1 on
 *  the second assertion and quietly stops counting. */
export function countMatching(source: string, pattern: RegExp): number {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  return source.match(new RegExp(pattern.source, flags))?.length ?? 0
}

/** Lines on disk, 0 when unreadable — for the 250-line ceiling. */
export function lineCount(path: string): number {
  const text = readText(path)
  return text === '' ? 0 : text.split('\n').length
}

/* ── The subjects ─────────────────────────────────────────────────────────── */

export const PKG_PATH = 'package.json'
export const LOCK_PATH = 'package-lock.json'
export const INSTALLED_DIR = join('node_modules', 'motion-v')
export const INSTALLED_MANIFEST = join(INSTALLED_DIR, 'package.json')

/** The plan's declared range. A range change is a deliberate, reviewed edit —
 *  and then this guard is the thing that must be updated with it, BY HAND. */
export const DECLARED_RANGE = '^2.11.1'

/** The literal that actually installs the plugin. */
export const REGISTER = 'app.use(MotionPlugin)'

/** The named import, matched as a STATEMENT. A bare `MotionPlugin` also matches
 *  the `app.use` line, so counting the bare word would double-count every
 *  registration and make the import check meaningless. */
export const IMPORT_MOTION_PLUGIN = /import\s*\{[^}]*\bMotionPlugin\b[^}]*\}\s*from\s*['"]motion-v['"]/

/** The six builds, each with the module that installs the plugin on ITS app.
 *
 * MEASURED, AND IT CONTRADICTS THE TASK BRIEF: `MotionPlugin` is NOT the
 * mediavault entry's private concern. All six builds install it, once each —
 * the lightbox build indirectly, `main.ts` → `mountLightbox()`, which installs
 * onto its own DETACHED app (`lightbox/mount.ts:194`). So the real invariant is
 * "exactly once per build", NEVER "only in mediavault": the brief's phrasing
 * would have been a guard that fires red on the tree's working shape, which is
 * how a standing guard gets deleted instead of fixed.
 *
 * UPDATED for the single-config pass: six builds now come out of ONE config, so
 * `config` repeats and the html column's identity lives in the config's OWN
 * entry table (`entryModulesOf`). */
export interface BundleEntry {
  readonly config: string // the vite config that declares the build; one file for all six
  readonly input: string // the module the config names as this build's entry
  readonly site: string // the module that installs MotionPlugin onto this build's root app
}

export const BUNDLE_ENTRIES: readonly BundleEntry[] = [
  { config: 'vite.config.ts', input: 'src/main.ts', site: join('src', 'lightbox', 'mount.ts') },
  { config: 'vite.config.ts', input: 'src/admin/admin.ts', site: join('src', 'admin', 'admin.ts') },
  { config: 'vite.config.ts', input: 'src/content-mgmt/content-mgmt.ts', site: join('src', 'content-mgmt', 'content-mgmt.ts') },
  { config: 'vite.config.ts', input: 'src/mediavault/mediavault.ts', site: join('src', 'mediavault', 'mediavault.ts') },
  { config: 'vite.config.ts', input: 'src/portal/portal.ts', site: join('src', 'portal', 'mount.ts') },
  { config: 'vite.config.ts', input: 'src/settings/settings.ts', site: join('src', 'settings', 'mount.ts') },
]

/** The one classic entry that is NOT a Vue app, so it installs no plugin: the
 *  pre-paint head boot. Named, not filtered, so a second one must be declared. */
export const NON_VUE_ENTRIES: readonly string[] = ['src/shell/prepaint.ts']

/** Every vite config on disk, so a SECOND build definition cannot appear without
 *  a wiring decision. One file today. */
export function viteConfigs(): string[] {
  try {
    return readdirSync(process.cwd())
      .filter((file) => /^vite(\..+)?\.config\.ts$/.test(file))
      .sort()
  } catch {
    return []
  }
}

/** Every `src/**.ts` module a vite config names as an ENTRY, sorted.
 *
 *  The config addresses entries through its one `r()` helper — `r('./src/main.ts')`
 *  for the lightbox step and `r('./src/admin/admin.ts')` &c. inside the app
 *  entry table — so the extracted set is the set of builds the config declares.
 *  `r('./src')` (the `@` alias) and `r('../dist')` (outDir) cannot match: the
 *  pattern demands a `src/` path ending in `.ts`. */
export function entryModulesOf(configSource: string): string[] {
  const found = new Set<string>()
  for (const match of configSource.matchAll(/r\('\.\/(src\/[^']+\.ts)'\)/g)) found.add(required(match[1], 'entry module'))
  return [...found].sort()
}

/** The bare specifier's `types` target, resolved THROUGH the installed package's
 *  own `exports` map. A hardcoded `dist/es/index.d.ts` would keep passing after a
 *  repack moved the file — exactly the silence this guard exists to prevent. */
export function installedTypesEntry(manifest: Json): string | null {
  const dot = asRecord(asRecord(manifest['exports'])?.['.'])
  const types = dot?.['types']
  return typeof types === 'string' ? types : null
}

/** The bare specifier's RUNTIME entry. The file a browser executes; a type-level
 *  check cannot see whether `MotionPlugin` is really in ITS export list. */
export function installedRuntimeEntry(manifest: Json): string | null {
  const dot = asRecord(asRecord(manifest['exports'])?.['.'])
  const runtime = dot?.['import']
  return typeof runtime === 'string' ? runtime : null
}

export function installedPath(target: string): string {
  return join(INSTALLED_DIR, target)
}

/** The specifier an `export { … X … } from './y'` sends X through. */
export function reExportTarget(declarations: string, symbol: string): string | null {
  const found = declarations.match(new RegExp(`export\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}\\s*from\\s*['"](\\.[^'"]*)['"]`))
  return found ? required(found, `re-export of ${symbol}`)[1] : null
}

/** A relative type specifier, resolved against the file that named it.
 *
 *  MEASURED, and the reason this exists: `motion-v` ships `dist/es/index.d.ts` as
 *  a BARREL whose line 16 is `export { …, MotionPlugin } from './directive'`. The
 *  plugin's `install(app)` signature — the very thing that makes `app.use()` a
 *  type-valid call — is one re-export hop away and is NOT in the file the exports
 *  map points at. Followed, not guessed: `dist/es/directive` is a DIRECTORY. */
export function readTypesVia(fromFile: string, specifier: string): string {
  const base = join(dirname(fromFile), specifier)
  for (const candidate of [`${base}.d.ts`, join(base, 'index.d.ts'), base]) {
    const text = readText(candidate)
    if (text !== '') return text
  }
  return ''
}

/* ── The narrowed snapshot ───────────────────────────────────────────────────
   Every `null` below means "the fact could not be established from disk", and
   each is asserted against — never defaulted. Narrowing lives HERE, once, so the
   suite states facts instead of threading `asRecord`/`required` down every line;
   `vue-tsc` is stricter than the vitest runtime and rejected the inline version. */

export interface MotionFacts {
  readonly pkgRaw: string
  readonly declaredRange: string | null
  readonly devDeps: Record<string, string> | null
  readonly resolvedKeys: readonly string[]
  readonly resolvedVersion: string | null
  readonly resolvedUrl: string | null
  readonly lockRootRange: string | null
  readonly lockPackageCount: number
  readonly installedName: string | null
  readonly installedVersion: string | null
  readonly runtimeEntry: string | null
  readonly typesEntry: string | null
}

function textOf(record: Json | null | undefined, key: string): string | null {
  const value = record?.[key]
  return typeof value === 'string' ? value : null
}

export function motionFacts(): MotionFacts {
  const manifest = asRecord(readJson(PKG_PATH))
  const packages = asRecord(asRecord(readJson(LOCK_PATH))?.['packages']) ?? {}
  const resolved = asRecord(packages['node_modules/motion-v'])
  const installed = readJson(INSTALLED_MANIFEST)
  return {
    pkgRaw: readText(PKG_PATH),
    declaredRange: asStringRecord(manifest?.['dependencies'])?.['motion-v'] ?? null,
    devDeps: asStringRecord(manifest?.['devDependencies']),
    // A nested copy is a second instance even though `npm ls` prints the tree flat.
    resolvedKeys: Object.keys(packages).filter((key) => /(?:^|\/)node_modules\/motion-v$/.test(key)),
    resolvedVersion: textOf(resolved, 'version'),
    resolvedUrl: textOf(resolved, 'resolved'),
    lockRootRange: asStringRecord(asRecord(packages[''])?.['dependencies'])?.['motion-v'] ?? null,
    lockPackageCount: Object.keys(packages).length,
    installedName: textOf(installed, 'name'),
    installedVersion: textOf(installed, 'version'),
    runtimeEntry: installedRuntimeEntry(installed ?? {}),
    typesEntry: installedTypesEntry(installed ?? {}),
  }
}