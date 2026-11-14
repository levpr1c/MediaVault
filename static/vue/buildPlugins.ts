/**
 * Three build-time plugins that keep `static/dist/` honest.
 *
 * ── 1. preloginManifestPlugin ────────────────────────────────────────────
 * `/login`, `/setup` and `/` boot from `dist/portal/` plus the shared chunks
 * and font files Vite emits into `dist/assets/`. The static mount refuses
 * every `dist/` path to an anonymous session EXCEPT an explicit allow-list,
 * so that list has to be DERIVED from the build: a hand-written prefix
 * (`/static/dist/assets/`) also hands out the 84 lazy chunks of the
 * authenticated apps — admin views, content-mgmt views, their CSS — while the
 * entry chunks stay gated. That is a gate that hides the door and opens the
 * walls.
 *
 * This plugin walks the STATIC import graph of the portal entry in the Vite
 * manifest (`build.manifest`, enabled in the `apps` step) and writes
 * `dist/prelogin-assets.json`. Dynamic imports are deliberately NOT followed:
 * the portal's own views are static, and anything a page lazily pulls in is a
 * post-login route.
 *
 * The output is exact paths only — `app/static_cache.py` reads it at startup
 * and never falls back to a prefix. A missing manifest (a checkout that has
 * never run `bun run build`) narrows to `dist/portal/` + `shell/boot.js`, which
 * keeps `/setup` mountable while the fonts and shared chunks 404.
 *
 * ── 2. appCssManifestPlugin ──────────────────────────────────────────────
 * The five SPA shells are hand-written HTML (`templates/**`), not Vite's
 * generated HTML, so Vite can never inject the `<link>` for a stylesheet that
 * belongs to a SHARED chunk. With five entries in one build, `cssCodeSplit`
 * emits one CSS bundle per entry (mapped onto `<app>/assets/<app>.css`, which
 * the templates hardcode) PLUS one hashed CSS asset per shared chunk
 * (`assets/AppHeader-<hash>.css`). When such a chunk is imported STATICALLY by
 * an entry, no runtime helper loads its CSS: `__vite__mapDeps` only covers
 * dynamic imports. Measured on the 2026-11-09 build: `/settings` (which reaches
 * `AppHeader` through a lazy chunk, so the preload helper did inject the link)
 * rendered the brand at 22x22 and the header at 56px, while
 * `/mediavault/gallery` and `/content-mgmt/` got the same chunk statically —
 * the stylesheet was simply never requested, the brand blew up to 1219x1219 and
 * the header to 1411px, pushing the gallery wall to a height of 0. It reads as
 * "the app is broken", not as a missing stylesheet.
 *
 * So this plugin walks the STATIC import graph of every app entry in the Vite
 * manifest and writes `dist/app-css.json`:
 *
 *     { "version": 1, "generatedBy": "…", "apps": { "mediavault": ["/static/dist/assets/AppHeader-<hash>.css", …] } }
 *
 * The ENTRY's own `<app>/assets/<app>.css` is deliberately EXCLUDED: it is not
 * hashed, its path is a fixed contract (`vite.config.ts` `assetFileNames`, and
 * `tests/test_static_gate.py::test_every_template_dist_path_exists` fails if a
 * template names a file the build did not emit), and the templates already link
 * it. Listing it again would render the same `<link>` twice on every page.
 * `app-css.json` therefore carries exactly what a template CANNOT know: the
 * content-hashed shared-chunk stylesheets. `app/static_cache.py` reads it and
 * `templates/**` links it; a missing manifest yields no links, never a glob.
 *
 * ── 3. cleanAppsOutputPlugin ─────────────────────────────────────────────
 * The two steps share `../dist`. `emptyOutDir: true` in the `apps` step (the
 * first one) would delete `dist/shell/boot.js` — produced by the OTHER step,
 * which a bare `vite build` never runs — leaving every authenticated page
 * without its pre-paint boot, with nothing in the console pointing at the
 * cause. So the apps step empties only what it owns, and the two-step order in
 * `package.json` stops being load-bearing for correctness.
 *
 * (`dist/lightbox.js` and `dist/mediavault-vue.css` were the third step's output
 * until 2026-11-15; that step is deleted and has no template left to serve.)
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'

import type { Plugin } from 'vite'

/** Everything the `apps` step writes lives under these `dist/` subdirectories. */
const APP_OUTPUT_DIRS = ['admin', 'mediavault', 'content-mgmt', 'settings', 'portal']

/** Vite rewrites every emitted URL against `base: '/static/dist/'`. */
const PUBLIC_PREFIX = '/static/dist/'

/** `shell/boot.js` is built by the third step, so it is never in the apps manifest. */
const SHELL_BOOT = 'shell/boot.js'

const PORTAL_ENTRY_SUFFIX = 'src/portal/portal.ts'

interface ManifestChunk {
  file: string
  src?: string
  isEntry?: boolean
  imports?: string[]
  dynamicImports?: string[]
  css?: string[]
  assets?: string[]
}

/** Resolve relative/absolute `url(...)` references out of one built CSS file. */
function cssReferences(outDir: string, file: string): string[] {
  const source = readFileSync(join(outDir, file), 'utf8')
  const found: string[] = []
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const raw = match[2].split(/[?#]/, 1)[0]
    if (!raw || raw.startsWith('data:') || raw.startsWith('http:') || raw.startsWith('https:')) continue
    const relative = raw.startsWith('/')
      ? raw.startsWith(PUBLIC_PREFIX) ? raw.slice(PUBLIC_PREFIX.length) : null
      : posix.normalize(posix.join(posix.dirname(file), raw))
    if (!relative) continue
    // Only files the build actually emitted: a dangling reference must not
    // become an anonymous allow-list entry.
    if (existsSync(join(outDir, relative))) found.push(relative)
  }
  return found
}

function collectAnonymousFiles(outDir: string, manifest: Record<string, ManifestChunk>): string[] {
  const entryKey = Object.keys(manifest).find(
    (key) => manifest[key].isEntry === true && (key === PORTAL_ENTRY_SUFFIX || key.endsWith(`/${PORTAL_ENTRY_SUFFIX}`)),
  )
  if (!entryKey) {
    throw new Error(`prelogin-manifest: no "${PORTAL_ENTRY_SUFFIX}" entry in the Vite manifest`)
  }

  const files = new Set<string>()
  const queue = [entryKey]
  while (queue.length > 0) {
    const chunk = manifest[queue.pop() as string]
    if (!chunk || files.has(chunk.file)) continue
    files.add(chunk.file)
    for (const dependency of chunk.imports ?? []) queue.push(dependency)
    for (const css of chunk.css ?? []) files.add(css)
    for (const asset of chunk.assets ?? []) files.add(asset)
  }

  // The portal stylesheet references the @font-face files by absolute URL;
  // without them `/login` renders in a fallback face.
  for (const file of [...files]) {
    if (!file.endsWith('.css')) continue
    for (const reference of cssReferences(outDir, file)) files.add(reference)
  }

  files.add(SHELL_BOOT)
  return [...files].sort()
}

export function preloginManifestPlugin(): Plugin {
  let outDir = ''
  return {
    name: 'mediavault:prelogin-manifest',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    closeBundle() {
      const manifestPath = join(outDir, '.vite', 'manifest.json')
      if (!existsSync(manifestPath)) {
        throw new Error(
          'prelogin-manifest: `build.manifest` must stay enabled in the apps step — '
            + 'dist/prelogin-assets.json cannot be derived without it',
        )
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, ManifestChunk>
      const files = collectAnonymousFiles(outDir, manifest)
      writeFileSync(
        join(outDir, 'prelogin-assets.json'),
        `${JSON.stringify(
          {
            version: 1,
            generatedBy: 'vite apps build — static import graph of src/portal/portal.ts + shell/boot.js',
            files: files.map((file) => `${PUBLIC_PREFIX}${file}`),
          },
          null,
          2,
        )}\n`,
      )
      this.info(`prelogin-manifest: ${files.length} anonymous asset(s)`)
    },
  }
}

/** Manifest key of an app entry: `vite.config.ts` names entries by app. */
function entryKey(app: string): string {
  return `src/${app}/${app}.ts`
}

/**
 * Content-hashed stylesheets a browser must be TOLD about, for one app entry.
 *
 * Pure on purpose (a unit test drives it with a synthetic manifest): the only
 * inputs are the Vite manifest and the app name. Walk is STATIC imports only —
 * a dynamic import's CSS is awaited by Vite's own preload helper, so following
 * it here would link every lazy view's stylesheet on the first paint.
 *
 * Returns absolute URLs (`/static/dist/assets/…`), sorted and de-duplicated:
 * one shared chunk's CSS is listed by every chunk that re-exports it, and a
 * duplicate `<link>` is a wasted request even when the browser collapses it.
 * The entry's own `<app>/assets/<app>.css` is dropped — see the file header.
 */
export function collectAppCss(manifest: Record<string, ManifestChunk>, app: string): string[] {
  const key = entryKey(app)
  const entry = manifest[key]
  if (entry === undefined) {
    throw new Error(`app-css: no "${key}" entry in the Vite manifest`)
  }

  const ownCss = `${app}/assets/${app}.css`
  const css = new Set<string>()
  const visited = new Set<string>()
  const queue: string[] = [key]
  while (queue.length > 0) {
    const chunkKey = queue.pop() as string
    if (visited.has(chunkKey)) continue
    visited.add(chunkKey)
    const chunk = manifest[chunkKey]
    if (!chunk) continue
    for (const file of chunk.css ?? []) {
      if (file !== ownCss) css.add(file)
    }
    // Static imports only. `dynamicImports` is deliberately not followed.
    for (const dependency of chunk.imports ?? []) queue.push(dependency)
  }

  return [...css].sort().map((file) => `${PUBLIC_PREFIX}${file}`)
}

export function appCssManifestPlugin(): Plugin {
  let outDir = ''
  return {
    name: 'mediavault:app-css-manifest',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    closeBundle() {
      const manifestPath = join(outDir, '.vite', 'manifest.json')
      if (!existsSync(manifestPath)) {
        throw new Error(
          'app-css-manifest: `build.manifest` must stay enabled in the apps step — '
            + 'dist/app-css.json cannot be derived without it',
        )
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, ManifestChunk>
      const apps: Record<string, string[]> = {}
      for (const app of APP_OUTPUT_DIRS) apps[app] = collectAppCss(manifest, app)
      writeFileSync(
        join(outDir, 'app-css.json'),
        `${JSON.stringify(
          {
            version: 1,
            generatedBy: 'vite apps build — static import graph of each app entry (entry CSS excluded)',
            apps,
          },
          null,
          2,
        )}\n`,
      )
      this.info(
        `app-css-manifest: ${Object.values(apps).reduce((n, list) => n + list.length, 0)} shared stylesheet(s) for ${APP_OUTPUT_DIRS.length} apps`,
      )
    },
  }
}

export function cleanAppsOutputPlugin(): Plugin {


  let outDir = ''
  return {
    name: 'mediavault:clean-apps-output',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    buildStart() {
      // Only this step's own output. `shell/boot.js` belongs to the shell step
      // and must survive a bare `vite build`. See the file header for why
      // `emptyOutDir: true` on the shared directory is the bug, not the fix.
      for (const dir of [...APP_OUTPUT_DIRS, 'assets']) {
        rmSync(join(outDir, dir), { recursive: true, force: true })
      }
      rmSync(join(outDir, 'prelogin-assets.json'), { force: true })
      rmSync(join(outDir, 'app-css.json'), { force: true })
      rmSync(join(outDir, '.vite'), { recursive: true, force: true })
    },
  }
}
