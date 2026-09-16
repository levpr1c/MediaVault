# static/vue AGENTS.md

## OVERVIEW

Vue 3 + TS frontend. 6 independent Vite builds, no shared bundle.
`shared/` is importable by ALL builds. Put shared helpers here, not per SPA.
Root `main.ts` (14 lines) is legacy bridge only, not an app entry.
`dist/` is gitignored build output.

## WHERE TO LOOK

| Path | Build / Role | Output |
|---|---|---|
| `lightbox/` (root) | Lightbox SPA, IIFE + Tailwind | `dist/lightbox.js` |
| `admin/` | Admin SPA, ES, manual `:root` tokens | `dist/admin/` |
| `mediavault/` | MediaVault SPA, ES, manual tokens | `dist/mediavault/` |
| `content-mgmt/` | ContentMgmt SPA, ES + Tailwind | `dist/content-mgmt/` |
| `settings/` | Settings SPA, ES, manual tokens | `dist/settings/` |
| `portal/` | Portal SPA, ES, manual tokens | `dist/portal/` |
| `src/shared/` | Cross build code: `viewer/ComicViewer`, `notify`, `fx/themeWave`, `AppHeader` | imported, not built |
| `src/composables/` | `useMasonry`, `useMediaQuery`, `useMediaUrl`, `useViewportSize` | per need |
| `src/i18n/locales/en/ru.json` | 797 lines each, manual sync with backend `LOCALE` | keep in sync |
| `src/main.ts` | Imports `gallery/lightbox.ts` (sets `window.MediaVaultLightbox`), `find-originals.ts`, `tagfetch/auto/auto.ts`, calls `mountLightbox()` | bridge |
| `src/mount.ts` | `window.Lb` singleton, double mount guard, detached div | don't dup |

## CONVENTIONS

- TS strict + `verbatimModuleSyntax`. `import type` is mandatory for types.
- `@/*` alias for `src/*`. Don't use deep relative chains across SPAs.
- Tailwind ONLY in `lightbox` + `content-mgmt`. Others use manual `:root` tokens marked `Do-not-remove`.
- Icons: phosphor only. Never primeicons.
- Motion: `motion-v` + `prefers-reduced-motion` gate on EVERY animation.
- Monolith splits: extract composables first, keep type exports + `defineExpose` stable.
- Known monoliths: `Lightbox.vue` 1424 (split started), `ComicsEditorView` 1528, `AccessView` 1308, `TagFetchManual` 1292, `ComicsWizard` 1221, `PingTest` 1146, `DatabaseView` 1144, `ComicViewer` 1030.
- Build order: `vue-tsc --noEmit` THEN `concurrently`. No `npm-run-all` on 1.4.7.2.
- Tests: vitest `cssBlock()` asserts real selectors, renames break tests. Update both sides.
- e2e self skips without server. Live creds `admin/admin` when running against dev.
- Commands (run from `static/vue`): `npm run build`, `npm run type-check`, `npm run test`, `npm run test:e2e`.

## ANTI-PATTERNS

- Don't copy `shared/` helpers into a per SPA folder. Fix in `shared/`.
- Don't add Tailwind to `admin/mediavault/settings/portal`. Use their tokens.
- Don't remove `:root` tokens marked `Do-not-remove`.
- Don't animate without reduced motion gate, even small fades.
- Don't use plain `import` for types, `verbatimModuleSyntax` will fail build.
- Don't run builds before `type-check` passes.
- Don't commit `dist/`.
- Don't rename CSS selectors used by `cssBlock()` tests without patching tests.
- Don't break `window.Lb` / `window.MediaVaultLightbox` contract, legacy pages rely on it.
