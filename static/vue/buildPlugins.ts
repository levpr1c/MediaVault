/**
 * Two build-time plugins that keep `static/dist/` honest.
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
 * ── 2. cleanAppsOutputPlugin ─────────────────────────────────────────────
 * The three steps share `../dist`. `emptyOutDir: true` in the `apps` step (the
 * first one) would delete `dist/lightbox.js`, `dist/mediavault-vue.css` and
 * `dist/shell/boot.js` — produced by the OTHER two steps, which a bare
 * `vite build` never runs — leaving every authenticated page without the
 * pre-paint boot and the lightbox, with nothing in the console pointing at the
 * cause. So the apps step empties only what it owns, and the three-step order
 * in `package.json` stops being load-bearing for correctness.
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

export function cleanAppsOutputPlugin(): Plugin {
  let outDir = ''
  return {
    name: 'mediavault:clean-apps-output',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    buildStart() {
      // Only this step's own output. `lightbox.js`, `mediavault-vue.css` and
      // `shell/boot.js` belong to the lightbox/shell steps and must survive a
      // bare `vite build`. See the file header for why `emptyOutDir: true` on
      // the shared directory is the bug, not the fix.
      for (const dir of [...APP_OUTPUT_DIRS, 'assets']) {
        rmSync(join(outDir, dir), { recursive: true, force: true })
      }
      rmSync(join(outDir, 'prelogin-assets.json'), { force: true })
      rmSync(join(outDir, '.vite'), { recursive: true, force: true })
    },
  }
}
