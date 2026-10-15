# static/legacy AGENTS.md

18 tracked files: 17 code files / 4950 LOC plus this file. Vanilla JS, no bundler, no ES modules: every `.js` is an IIFE attaching to `window`, and globals arrive only through `<script>` tags. The three `.ts` files here are legacy bridges compiled by Vite through `static/vue/src/main.ts`; they are never served as `.ts`. `templates/base.html` owns the entire load-order contract.

## LOAD ORDER (`templates/base.html`, load-bearing)

1. `<head>` CSS: `base.css?v=12` (`:30`) always; `content.css?v=10` (`:32`) only under `/content-mgmt/`; `mediavault.css?v=10` (`:35`) and `dist/mediavault-vue.css?v=10` (`:36`) always. The `?v=N` cache-busters are hand-maintained and already inconsistent. No CDN, no `integrity=`, no `crossorigin`; every asset is local.
2. `shared/logger.js` (`:40`) - FIRST script, blocking, in `<head>`, before `CONFIG`.
3. inline `var CONFIG = {...}` (`mediaDir`, `mediaDirExists`, `mediaDirEmpty`, `page`, `subview`, `theme`, `cacheBuster`, `isAdmin`).
4. `shared/utils.js` (`:56`) -> `shared/mobile-search.js` (`:57`) -> `shared/api.js` (`:58`) -> `shared/grid/shared-grid.js` (`:59`).
5. `{% block scripts %}`: `tagfetch/api.js` (`:321`) -> `tagfetch/manual/manual-v2.js` (`:322`) -> `tagfetch/tagfetch.js` (`:325`) -> `mediavault/api.js` (`:326`) -> `shared/gallery/tags.js` (`:327`) -> `shared/gallery/gallery.js` (`:328`) -> `/static/dist/lightbox.js` (`:329`) -> `mediavault/db.js` (`:331`) -> `mediavault/mediavault.js` (`:332`) -> **`shared/init.js` MUST BE LAST** (`:333`) -> a conditional content-mgmt header IIFE (`:334`).

## MODULE INVENTORY

| File | LOC | Window export | Role |
|---|---|---|---|
| `shared/utils.js` | 1120 | `Shared` + `window._cbSuffix` | Canonical namespace; also the client i18n dict `_i18nData`. `esc`, `notify`, `toggleTheme`, `t`, `getLang`, `hexToRgba`, `parseTags`, `getColumnCount`, `reorderGalleryDOM` (`:1078`), `getVisualOrder` (`:1095-1104`), `logout` |
| `shared/gallery/gallery.js` | 908 | `MediaVaultGallery` (23) | Masonry/grid/list, search, pagination, bulk select, chips |
| `tagfetch/manual/manual-v2.js` | 773 | `ManualTagfetch` (19) | Manual tagfetch UI |
| `shared/find-originals.ts` | 464 | none (Vite bridge) | Find originals from duplicates; `window.Lb.open()` at `:182` |
| `tagfetch/auto/auto.ts` | 458 | `TagfetchAuto` + 6 bare fns | Auto tagfetch, SSE; `window.Lb.open()` at `:248`, guarded by `if (!window.Lb) return` at `:245` |
| `mediavault/mediavault.js` | 288 | `MediaVault` | Sidebar, search, modal, page init |
| `shared/gallery/tags.js` | 224 | `MediaVaultTags` | Tag chips, categories, popular tags |
| `shared/grid/shared-grid.js` | 143 | `SharedGrid` | Grid helpers |
| `shared/gallery/lightbox.ts` | 125 | `MediaVaultLightbox` (`:125`) | **LIVE adapter** - see below |
| `shared/init.js` | 103 | none | Page dispatcher, reads `CONFIG.page`, branches `:91-102` |
| `tagfetch/api.js` | 96 | `TagfetchAPI` (17) | Delegates to `SharedAPI` |
| `shared/mobile-search.js` | 84 | NONE - closure only | Loaded early, before `SharedAPI` |
| `mediavault/api.js` | 47 | `MediaVaultAPI` | Browsing, thumbs, tags |
| `shared/logger.js` | 37 | `MV_LOGGER` | Leveled console logging |
| `shared/api.js` | 37 | `SharedAPI` | `get`/`post`/`upload`; throws on `!r.ok` |
| `mediavault/db.js` | 26 | `MediaVaultDB` | Category add/delete |
| `tagfetch/tagfetch.js` | 17 | `Tagfetch` + `switchTab` | Tab switcher |

## THE LEGACY GALLERY BEHAVIOUR CONTRACT - PRESERVE IT

The user LIKES this gallery and explicitly wants its behaviour kept in any redesign. It is the ONLY gallery linked from navigation, and it is the reference implementation the Vue generations keep failing to match. These 10 behaviours are the spec, all measured:

1. Hover full-resolution preview, INCLUDING muted autoplaying looping video (`gallery.js:513-545`; `video.muted/autoplay/loop/playsInline` at `:534-537`).
2. Blurred-thumbnail card body via a `--thumb` custom property + `filter: blur(16px)` + ORIENTATION-AWARE `background-position`, so filename and tags stay readable over any image. It paints BEFORE the thumbnail loads (`gallery.js:401` paints it; `static/css/mediavault.css:109-113` styles it; orientation overrides at `:138-140`).
3. `IntersectionObserver` lazy thumbs at `rootMargin: '300px'` with a per-card spinner and graceful error placeholders (`gallery.js:443-461`); the lightbox then opens on the FULL filtered set, not the current page (`gallery.js:475-477`).
4. `Shared.getVisualOrder()` sorts by real `getBoundingClientRect()` so arrow-key order equals visual order (`shared/utils.js:1095-1104`; the gallery delegates at `gallery.js:730-732`).
5. URL is the source of truth for gallery state: `_serializeState` / `_syncURL` / `_applyURLParams` (`gallery.js:28-67`) plus a `popstate` listener (`:875`).
6. Search autocomplete with per-tag frequency bars (`gallery.js:679-709`; bar width computed at `:707-708`).
7. Category-coloured tag chips with computed translucent backgrounds (`shared/gallery/tags.js:38`, `hexToRgba(c.cat, 0.12)`).
8. Three view modes AND three density steps, both persisted: `columns`/`fixed`/`scroll` (`gallery.js:625`, buttons `templates/shared/gallery.html:53,56,59`) and 160/220/300 px (`gallery.js:653`, buttons `:70-72`).
9. The "few items" anti-stretch heuristic (`gallery.js:362-371`) plus a live "n / total files" counter (`gallery.js:735-738`).
10. 150 ms debounce WITH a stale-value guard, so a fast typist never filters on a superseded query (`mediavault.js:36-41`, guard at `:38`). Plus zero-select cleanup: the observer is disconnected and the hover preview stopped BEFORE `innerHTML` teardown (`gallery.js:311-313`).

## THE ONE LOAD-BEARING DEFECT: THE LAYOUT IS COLUMN-MAJOR

The JS round-robin `_colArrays[i % _cols]` (`gallery.js:348`) pushes cards into flex `.gallery-column` divs (`:349-354`, class assigned `:351`), so **DOM order is COLUMN-major, not row-major**. The comment directly above it (`:338-339`) claims "guaranteed row-major order regardless of card heights" - the comment is wrong, and CSS `columns` + `reorderDOM` had already been tried and abandoned for the same reason.

Measured on the running app at 1440px: 5 columns x 222px, 2832 cards all in the DOM, and the first card of each column sits at DOM index 0 / 567 / 1134 / 1700 / 2266. That is a **567-node stride**: tab order and screen-reader order walk 567 cards down column 1 before reaching column 2. `gallery.js:285` also reads `window.innerWidth` directly for mobile branching, violating the project's own responsive rule. Any redesign must fix the packing algorithm (row-major, justified rows, NOT masonry) while keeping all 10 behaviours above: four generations have shipped and reverted on exactly this point.
## `shared/gallery/lightbox.ts` IS LIVE

Earlier notes called this file dead. It is not. `static/vue/src/main.ts:9` imports it, it assigns `window.MediaVaultLightbox` at `:125`, and legacy callers depend on it: `mediavault/mediavault.js:13` (`init()` - a documented NO-OP at `lightbox.ts:40-42`), `:133`/`:136` (`showBulkAutocomplete`), `shared/gallery/gallery.js:477` (`open`), `:616`/`:644` (`close`). It is the ONLY adapter mapping the legacy module graph onto the Vue lightbox's options-callback contract (`mediaUrlFn`, `nameFn`, `onSaveTags`, `getVisualOrderFn`, `getFilteredDataFn`, `getCatListFn`, `getTagCategoryNameFn`, `galleryRefreshFn`, `gallerySetSearchFn`, `galleryApplyFilterFn`, `hexToRgba`, `lightbox.ts:13-29`). Touching it breaks the lightbox.

Interop is 100% imperative `window.Lb` singleton plus an options-callback bag. NO custom events, NO `postMessage` (the only `CustomEvent` in legacy is `languageChanged`, unrelated). `window.Lb` is declared in `static/vue/src/lightbox/mount.ts:70-78` and assigned at `:132`. `templates/admin.html`, `settings.html`, `content-mgmt.html`, `mediavault.html` do NOT extend `base.html` and do NOT load `lightbox.js` (only `base.html:329` does), so every `window.Lb.open()`/`close()` outside this tree must be wrapped in try/catch.

## CONVENTIONS

- The script order above is the contract. `init.js` stays LAST and dispatches on `CONFIG.page` (`tagfetch` + `subview`, `mediavault`, `popular_tags`); a new `CONFIG.page` value needs a new branch at `init.js:91-102`.
- `Shared.*` is canonical FOR LEGACY. The Vue mirrors in `static/vue/src/shared/` are independent; do not try to sync them.
- Use `Shared.esc()` for every HTML injection, `Shared.parseTags()` for tag strings, `Shared.getColumnCount()` / `Shared.reorderGalleryDOM()` for layout instead of local clones. Use `SharedAPI` (directly or via `TagfetchAPI`), never raw `fetch()`.
- `mobile-search.js` is intentionally not on `window`; reach it only through its own IIFE. Do not "fix" the missing export.

## ANTI-PATTERNS

- NEVER add bundler imports, ES modules, or build tooling to the `.js` files. NEVER delete, stub, or re-implement `shared/gallery/lightbox.ts` / `window.MediaVaultLightbox`.
- NEVER re-implement fetch in tagfetch; use `SharedAPI` via `TagfetchAPI`. NEVER reorder the `base.html` script stack without re-checking every `init.js` assumption.
- `window.innerWidth` is forbidden for mobile logic here (`gallery.js:285` is the one violation). `.desktop-only` in `static/css/mediavault.css` and `templates/shared/gallery.html` is LEGACY-ONLY: it does not exist anywhere in `static/vue`.
- `static/lib/three.module.js` (53k lines, 1.21 MiB) is DEAD: not in the static mount allow-list, not in any `package.json`, zero script/import references, and `tests/test_unauthorized_access.py:169` asserts it 404s. Never touch it. The "Three.js Background" strings in the i18n locales and `README.md` are stale claims, not features.