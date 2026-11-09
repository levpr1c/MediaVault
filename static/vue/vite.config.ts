import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

import { cleanAppsOutputPlugin, appCssManifestPlugin, preloginManifestPlugin } from './buildPlugins.ts'

/**
 * ONE Vite config for the whole frontend. Three build steps, one command
 * (`bun run build`):
 *
 *   vite build                      → the five app SPAs (dist/<app>/assets/<app>.js)
 *   BUILD_STEP=lightbox vite build  → the lightbox IIFE (dist/lightbox.js) — also
 *                                     the shell bundle, which `src/main.ts` imports
 *   BUILD_STEP=shell vite build     → the pre-paint head boot (dist/shell/boot.js)
 *
 * Why three *steps* and not one Rollup build: `templates/base.html:319` loads
 * `/static/dist/lightbox.js` and `:10` loads `/static/dist/shell/boot.js`, both
 * with a classic `<script>` (no `type="module"`), so both must be IIFE with
 * `inlineDynamicImports` — a format that cannot coexist with the five ES-module
 * SPAs in one output (IIFE allows exactly one entry and no shared chunks).
 * The five SPAs DO share one module graph, so Vue / Pinia / vue-router /
 * vue-i18n / motion-v are bundled once instead of five times.
 *
 * A custom env flag is used instead of `--mode lightbox` on purpose: `--mode` also
 * drives NODE_ENV/env-file resolution, and a non-`production` mode would make Vue
 * ship its DEV runtime into the IIFE.
 *
 * OUTPUT PATHS ARE A CONTRACT. `templates/**` hardcodes them and a concurrent lane
 * owns that directory, so they must not move:
 *
 *   /static/dist/<app>/assets/<app>.js    ×5   (admin, mediavault, content-mgmt,
 *   /static/dist/<app>/assets/<app>.css   ×5    settings, portal)
 *   /static/dist/lightbox.js                   (IIFE, base.html:319)
 *   /static/dist/mediavault-vue.css            (base.html:29)
 *   /static/dist/shell/boot.js                 (IIFE, base.html:10)
 *
 * The per-app paths are produced by `entryFileNames` / `assetFileNames` mapping the
 * entry name onto a subdirectory; hashed async chunks and shared chunks all land in
 * `/static/dist/assets/`, which is reachable from the nested entries and is inside
 * the `dist` allow-list (`src/app/__init__.py:544`). That directory is NOT on the
 * anonymous allow-list as a prefix: the shared chunks the pre-login portal entry
 * actually imports are enumerated at build time into `dist/prelogin-assets.json`
 * by `buildPlugins.ts`, and `/static/dist/assets/` also holds the 84 lazy chunks
 * of the authenticated apps.
 */

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/** Entry name → source module. The name IS the output directory and file stem. */
const APP_ENTRIES = {
  admin: r('./src/admin/admin.ts'),
  mediavault: r('./src/mediavault/mediavault.ts'),
  'content-mgmt': r('./src/content-mgmt/content-mgmt.ts'),
  settings: r('./src/settings/settings.ts'),
  portal: r('./src/portal/portal.ts'),
}

const APP_NAMES = Object.keys(APP_ENTRIES)



const shared = {
  define: {
    'process.env': {},
  },
  resolve: {
    alias: {
      '@': r('./src'),
    },
  },
}

const lightboxConfig = {
  ...shared,
  base: '/static/dist/',
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: r('../dist'),
    emptyOutDir: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: r('./src/main.ts'),
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'lightbox.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (info) => {
          if (info.name === 'style.css') return 'mediavault-vue.css'
          return 'assets/[name]-[hash].[ext]'
        },
      },
    },
  },
  css: {
    modules: {
      localsConvention: 'camelCaseOnly',
      generateScopedName: '[name]__[local]___[hash:base64:5]',
    },
  },
}

/**
 * The pre-paint head boot — `/static/dist/shell/boot.js`, loaded as a CLASSIC
 * `<script>` in the `<head>` of every shell, so it must block parsing. Same IIFE
 * shape as the lightbox and for the same reason: `format: 'iife'` allows exactly
 * one entry and no shared chunks, which is incompatible with the five ES-module
 * SPAs above. Entry is `src/shell/prepaint.ts` (boot + the CSRF fetch hook);
 * `src/shell/index.ts` — the rest of the shell stack — rides in the lightbox
 * bundle instead, because `src/main.ts` imports it.
 */
const shellBootConfig = {
  ...shared,
  base: '/static/dist/',
  plugins: [vue()],
  build: {
    outDir: r('../dist'),
    emptyOutDir: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: r('./src/shell/prepaint.ts'),
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'shell/boot.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      },
    },
  },
}

const appConfig = {
  ...shared,
  base: '/static/dist/',
  plugins: [vue(), tailwindcss(), cleanAppsOutputPlugin(), preloginManifestPlugin(), appCssManifestPlugin()],
  build: {
    outDir: r('../dist'),
    // NOT `true`. The three steps share ../dist and this one runs first, so
    // emptying the whole directory would delete `lightbox.js`,
    // `mediavault-vue.css` and `shell/boot.js` — emitted by the other two
    // steps, which a bare `vite build` never runs. `cleanAppsOutputPlugin`
    // removes only this step's own output (assets/ + the five app dirs), so a
    // stray build can no longer strip every authenticated page of the shell
    // stack. `emptyOutDir: false` here is also what keeps Vite quiet about an
    // outDir outside the project root.
    emptyOutDir: false,
    // `dist/.vite/manifest.json` is the input to `preloginManifestPlugin`, which
    // derives `dist/prelogin-assets.json` (the anonymous asset set) from the
    // portal entry's static import graph, AND to `appCssManifestPlugin`, which
    // derives `dist/app-css.json` (the hashed shared-chunk CSS each shell has to
    // link, since `templates/**` is hand-written HTML and Vite never sees it).
    // Do not turn this off.
    manifest: true,
    // NOT the old `false`. With five entries in one build, `false` collapses every
    // app's CSS into a single `/static/dist/assets/style-<hash>.css` — which both
    // breaks the per-app `<app>.css` contract the templates depend on AND forces the
    // pre-login portal bundle to download content-mgmt's Tailwind preflight. `true`
    // keeps one CSS bundle per entry (mapped back onto `<app>/assets/<app>.css`)
    // plus one per async view chunk, which Vite's preload helper awaits before the
    // chunk executes — so no flash of unstyled view.
    cssCodeSplit: true,
    rollupOptions: {
      // TS entries, not the six .html files: templates are the real HTML, and html
      // inputs would additionally emit five useless `dist/*.html` files.
      input: APP_ENTRIES,
      output: {
        format: 'es',
        entryFileNames: (info) => `${info.name}/assets/${info.name}.js`,
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (info) => {
          const name = info.name ?? ''
          const app = APP_NAMES.find((a) => name === `${a}.css`)
          if (app) return `${app}/assets/${app}.css`
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
  },
}

const BUILD_STEP = process.env.BUILD_STEP ?? 'apps'

const configs: Record<string, object> = {
  apps: appConfig,
  lightbox: lightboxConfig,
  shell: shellBootConfig,
}

const chosen = configs[BUILD_STEP]
if (chosen === undefined) throw new Error(`BUILD_STEP=${BUILD_STEP} is not one of ${Object.keys(configs).join(', ')}`)

export default defineConfig(chosen)
