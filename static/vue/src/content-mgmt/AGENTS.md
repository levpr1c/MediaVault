# content-mgmt SPA (`static/vue/src/content-mgmt/`)

**40 code files / 12863 LOC** (39 `.ts`/`.vue` = 12334 LOC, plus `content-mgmt/style.css` 529), measured with `git ls-files` after the tree was committed, so it equals `find`. Layout: 8 routed views, 15 components, 10 composables (1 under `composables/fx/`), 1 store + 1 co-located store test, 1 api client, 4 root files, 1 stylesheet. Build `vite.content-mgmt.config.ts` -> `dist/content-mgmt/assets/content-mgmt.{js,css}`, served by `templates/content-mgmt.html`. Entry `content-mgmt.ts` (18 lines): `mountLightbox()` FIRST (`:11`, so content-search can drive the shared lightbox), then `createApp(ContentMgmtApp)` -> `createPinia()` -> shared `i18n` -> router -> `MotionPlugin` -> `mount('#app')` (`:18`). Shell `ContentMgmtApp.vue` (494): sidebar + topbar + `BrandWordmark` + `<RouterView/>`. Backend pairing: `routes/tagfetch.py` + `routes/comics/` + `routes/tagfetch_comics.py`.

## TOKENS: `content-mgmt/style.css` is the ODD ONE OUT

This is one of only two builds on Tailwind v4 (`@import "tailwindcss"` at `content-mgmt/style.css:1`, the `tailwindcss()` plugin in `vite.content-mgmt.config.ts`). There is NO `tailwind.config.*`, NO `postcss.config.*`, NO `@theme` anywhere in the repo: v4 is zero-config and the design tokens are hand-rolled in the SAME file, below the import.

`content-mgmt/style.css`: `:root` at `:25-69` = **38 vars**, colour-only `[data-theme="light"]` at `:72`. This build's tokens DIVERGE from the other four:
- `--accent:#f59e0b` (`:32`) - amber, unique in the tree. mediavault / admin / settings are all `#64b5f6`, portal is `#6366f1`. Never copy an accent hex between builds.
- the ONLY build defining `--shadow` and `--overlay`, and the ONLY one with a z-ladder: `--z-sticky` / `--z-dropdown` / `--z-overlay` / `--z-modal` / `--z-lightbox` / `--z-toast` (`:64-69`).
- radius is a SCALE, not one value: `--radius-hero:14px` (`:55`), `--radius:8px` (`:56`), panels 12, cards 10, chips 6. `999px` pills are COUNT BADGES ONLY. portal, by contrast, is 20px + `--radius-sm:12px`.
- text tokens are `--text` / `--text2`; portal alone uses `--fg` / `--fg-dim`.

The `Do not remove.` comment above `:root` is TECHNICAL: views self-reference their own token as `var(--x, fallback)`, so a missing `--x` becomes a CYCLIC `var()` -> guaranteed-invalid -> the declaration is dropped (transparent bg, 0px border). Dark is the base `:root`, light is opt-in `[data-theme="light"]` AFTER it. Never `prefers-color-scheme`.

## GLASS (vision 2f, tagfetch): `--glass-*` + `.glass-panel`

Tagfetch floats its panels as glass cards. The family is APPENDED, not a palette restatement - all 7 values are computed from `--surface` / `--accent` / `--warning` / `--shadow`, so **the accent stays amber** and the gallery's indigo is never ported. Names mirror `portal/style.css:32-33` (`--glass-bg` / `--glass-border`) so the codebase keeps ONE glass vocabulary; `--glass-blur` matches `gallery-mockup/src/styles/tokens.css:89`.

| Token | Dark (`:root`) | Light (`[data-theme="light"]`) |
|---|---|---|
| `--glass-bg` | `--surface` 88% | `--surface` 84% |
| `--glass-bg-warn` | `--warning` 14% | `--warning` 18% |
| `--glass-border` | `--accent` 8% | `--accent` 14% |
| `--glass-border-strong` | `--accent` 22% | `--accent` 34% |
| `--glass-blur` | `12px` | `10px` |
| `--glass-shadow` | `0 1px 2px` + `0 4px 12px` | `0 1px 2px` + `0 6px 18px` |
| `--glass-shadow-lift` | `0 10px 28px` | `0 12px 32px` |

The light column is deliberately NOT the dark ratios: `--accent` there is `#b45309`, and 8% of a near-black amber on white is invisible.

**One recipe, one class.** `.glass-panel` (end of `style.css`) is the ONLY place the recipe is written; components add the class and drop their own `background`/`border`/`box-shadow`. It carries NO `transition` on purpose - animating a container's own `backdrop-filter` repaints everything behind it every frame, so there is nothing to gate under `prefers-reduced-motion` because nothing moves.

**Glass goes on CHROME only. `.arg-card` is BANNED.** `AutoResultsGrid.vue` renders a `MasonryWall` of 220px cards that grows without bound during a scan; `static/vue/AGENTS.md:81` bans `backdrop-filter` on grid/tile surfaces because 30-90 blurred tiles over the animated `.tm-blob` is guaranteed jank. Those cards stay flat `--surface` + hairline from `.file-card`. Enforced by `__tests__/AutoResultsGridNoGlass.test.ts` - do not "helpfully" add glass to the results. Chrome that DOES get it: `.asp`, `.afp`, `.fb`, `.fp-dd-list`, `.tf-card`, `.tfm-picker` / `.tfm-file-card` / `.tfm-source` / `.tfm-dbtags` / `.tfm-hpop`, and the warning banners. Inner controls (`.fp-root-btn`, `.fb-toolbar`) take a flat translucent fill instead - they live INSIDE a glass card and must not become a second one.

## ROUTER: 8 routes + 1 redirect

`router.ts` is a FACTORY: `createContentMgmtRouter(history = createWebHistory('/content-mgmt/'))` (`:11`), default export instantiated. All components lazy. No route in ANY app has a `meta` field.

| Path | name | View | LOC |
|---|---|---|---|
| `/` | - | redirect -> `/tags` (`:17`) | - |
| `/tags` | `tags` | `TagManagerView.vue` | 282 |
| `/tag-categories` | `tag-categories` | `TagCategoriesView.vue` | 331 |
| `/tag-aliases` | `tag-aliases` | `TagAliasesView.vue` | 243 |
| `/comics` | `comics` | `ComicsEditorView.vue` | 1419 |
| `/comics/wizard` | `comics-wizard` | `ComicsWizardView.vue` | 1197 |
| `/tagfetch` | `tagfetch` | `TagFetchView.vue` | 136 |
| `/tagfetch/manual` | `tagfetch-manual` | `TagFetchManualView.vue` | 1149 |
| `/tagfetch/auto` | `tagfetch-auto` | `TagFetchAutoView.vue` | 271 |

**Backend/frontend path lists are ASYMMETRIC.** `router.ts:8-9` says the legacy aliases are removed and they are gone from the router, but `src/app/routes/pages.py:26-30` still lists `tags-manage`, `tags-group` and `comics-edit` in `_LIVE_CM_SPA_PATHS` (3 dead backend entries, 0 dead frontend entries), and its own comment at `:24` still calls them live aliases of `router.ts`. Any NEW path must be added to `_LIVE_CM_SPA_PATHS` or the backend 404s it at `pages.py:315`.

## WHERE TO LOOK

| Task | Location |
|---|---|
| Tags table + tabs | `TagManagerView.vue` + `components/tabs/` (`FilesTab.vue` 775, `ComicsTaggerTab.vue` 338, `TabSwitcher.vue` 123) |
| Category CRUD / alias merge | `TagCategoriesView.vue` 331 / `TagAliasesView.vue` 243 |
| Comics grid + editor | `ComicsEditorView.vue` + `ComicPageViewer.vue` 627, `comics/PageFilmstrip.vue` 346, `TagsSidebarPanel.vue` 261 |
| Ingest wizard | `ComicsWizardView.vue` + `useWizardSteps.ts` (3 steps: source / preview / meta) |
| Manual fetch | `TagFetchManualView.vue` + `tagfetch/FileBrowser.vue` 444 |
| Auto batch + SSE | `TagFetchAutoView.vue` + `tagfetch/{AutoResultsGrid,AutoFolderPicker,AutoScanProgress}.vue` 431/399/233 |
| Typed comics client | `api/comics.ts` 207, 18 endpoints; injects `ComicsApiError extends ApiError` at `:126-136` |
| Chip colors | `components/tagfetch/categoryColors.ts` re-exports `chipBg`/`chipStyle` from `src/shared/color` |
| Local helpers | `utils.ts` 62: `errorText`, `notify`, `readApiError`; re-exports `hexToRgba`/`esc`/`parseTags` |

Composables: `useAutoScan` 377, `useComicsTagging` 333, `useFileFilters` 207, `useFolderTree` 156, `useManualSave` 145, `useComicsJob` 96, `fx/ripple` 69, `useMergeSelection` 55, `useWizardSteps` 46, `useHoverPopup` 42. `fx/ripple.ts` is a near-copy of `admin/composables/fx/ripple.ts`; the files DIFFER, do not assume sync.

## CONVENTIONS

- Chip colors always via `chipBg` / `chipStyle` from `categoryColors.ts`. Never hardcode a category color, an accent hex, or a radius off the scale.
- Comics flows go through `api/comics.ts`. Tagfetch and tag flows do NOT (see anti-patterns before "fixing" that).
- `stores/useComicsStore.ts` is the pattern-setting reference: setup-style `defineStore`, typed `api/` client, no `any`. Read actions record `error` and resolve; mutating actions set `error` AND rethrow.
- Split at the existing seams: polling into `useComicsJob`, modals into `components/comics/`, wizard steps into `useWizardSteps` + per-source components. `ComicsEditorView` keeps `defineExpose({ openPageViewer, comicThumb })` at `:446` - keep names and modal props stable when extracting.
- `FileBrowser.vue` stays standalone; `TagFetchManualView` splits only at the hover-popup / save seams. `TagManagerView` is already split into `components/tabs/`; leave it.

## ANTI-PATTERNS

- **"No raw `fetch` in views" is FALSE.** ~44 raw `fetch` call sites inside content-mgmt itself (`useComicsTagging` 6, `TagAliasesView` 4, `useManualSave` 4, 2-3 each in `TagManagerView`, `TagFetchManualView`, `TagCategoriesView`, `ComicsEditorView`, `useAutoScan`, `ComicsWizardView`, `useComicsJob`, `FileBrowser`, `AutoFolderPicker`, `FilesTab`). Migrate a flow deliberately; do not assert a blanket rule that isn't true.
- Do not hardcode chip colors, accent hexes or radii; use `categoryColors.ts` + the amber tokens + the documented radius scale.
- Do not put `backdrop-filter` / `backdrop-blur` on `.arg-card` or anything inside `AutoResultsGrid.vue` - see the GLASS section above and `__tests__/AutoResultsGridNoGlass.test.ts`.
- Do not add a router path without syncing `_LIVE_CM_SPA_PATHS`; the gate at `pages.py:315` returns 404.
- Do not rename `defineExpose` members or modal props when extracting parts of `ComicsEditorView`.
- Do not import Tailwind v4 into the other four Vue builds: scoped to content-mgmt + lightbox.
- Do not delete or rename `:root` tokens marked `Do not remove.` (38 vars in `content-mgmt/style.css`; see the cyclic-`var()` reason above).
- Do not add an npm dependency without explicit user approval.