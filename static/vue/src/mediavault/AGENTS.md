# MediaVault SPA (`static/vue/src/mediavault/`)

Gallery + comics + search shell. Own build (`vite.mediavault.config.ts` -> `dist/mediavault/assets/*`), served by `templates/mediavault.html`. Entry `mediavault.ts`: `mountLightbox()` -> `createApp(MediaVaultApp)` -> pinia -> shared `i18n` -> router -> `MotionPlugin` -> `mount('#app')`. No Tailwind (only the lightbox + content-mgmt builds have it).

**RE-MEASURED 2026-10-16.** Every number below was read off the filesystem on that date. The previous revision of this file described a **147-line seam mounting `GalleryToolbar` and `GalleryWall`** — neither component exists anywhere in the tree any more, and that whole description is superseded.

> ✅ **The live gallery is TRACKED — since `d24c926`.** Before that commit `git ls-files static/vue/src/mediavault/views/gallery` returned **0** and all 33 files existed only on disk, so one `git clean -fd` would have destroyed the gallery with no reflog entry. That hazard is closed; what remains is the ordinary rule — read `git status` before any `git clean` / `git stash` / blanket `git checkout`.

## SIZE - measured AFTER the tree was committed, so `git ls-files` is honest again

| Measurement | Value |
|---|---|
| `.ts` + `.vue` on disk = tracked | **51 files / 15539 LOC** (nothing here is untracked any more) |
| `style.css` | 498 lines |
| `views/gallery/` | 28 `.ts`/`.vue` + 5 `.css` / **9749 LOC** of `.ts`/`.vue` — tracked since `d24c926` |
| gallery suites under `src/__tests__/` | `GalleryUi*`, `GalleryCore*`, `GalleryTile*`, `GalleryPort*` and the rest of the `Gallery*` family — **46 files**, tracked since the same commit |

Between 2026-10-04 and 2026-10-16 this directory was the reason `git ls-files` could not be trusted: it
listed **69** `.ts`/`.vue` paths of which **46 no longer existed on disk** (the dead `views/gallery-v2/`
generation, `components/gallery/{GalleryTagChips.vue,galleryTags.ts}`, `composables/useGalleryTags.ts`)
and it **missed 28** of the 51 live files. Both errors cancelled in `d24c926`; if a future tree is dirty
again, the same caution applies — **use `find`, use `ls`, use the filesystem.**

```
mediavault/
├── mediavault.ts        entry (18)
├── router.ts            54 lines; 5 routes, ONE of them a gallery
├── MediaVaultApp.vue    shell (102): AppHeader app="mv" + RouterView - owns the ONLY AppHeader
├── style.css            498, LIVE token layer for this build
├── corners.css, tile-shadow.css
├── stores/              useGallery.ts 593 - the single Pinia store (committed in d24c926)
│                        + useMediaVaultStore.ts 67
├── utils/               shellAuth.ts 161 (fails OPEN by design)
├── hooks/               useSearch 385 / useDownload 241 / usePlugins 82
├── components/          ComicViewerModal.vue 370 + 5x ContentSearch*.vue + gallery/
│   └── gallery/         density.ts 103 + useLightboxBridge.ts 444 - both still tracked-and-present
└── views/
    ├── ComicsCatalogView.vue 613, ComicReaderView.vue 261
    ├── search/          SearchView.vue 10 + ContentSearchShared.ts 53
    └── gallery/         THE ONLY Vue gallery - 33 files - tracked since d24c926
        ├── GalleryView.vue     21   re-export only
        ├── ui/                 22   the real chrome (GalleryView.vue 599, GalleryTile.vue 1550)
        └── core/               10   no Vue, no DOM, no timers:
                                     data/media.ts, layout/{masonry,use-grid-layout,density}.ts,
                                     lightbox/bridge.ts, pagination/window.ts,
                                     preview/{thumb-ratio,use-hover-preview}.ts, store/prefs.ts, types.ts
```

## ROUTES - 5 routes, ONE gallery

`router.ts` is a factory (`createMediaVaultRouter(history = createWebHistory('/mediavault/'))`), all views lazy, **no `meta` on any route**.

| Path | Component | State |
|---|---|---|
| `/` and `/comics/` | `views/ComicsCatalogView.vue` | live |
| `/comics/:id` | `views/ComicReaderView.vue` | live |
| `/search` | `views/search/SearchView.vue` | live |
| `/gallery-vue` (`router.ts:41-44`) | none | **`redirect: '/gallery-v2'`** - a tombstone for the deleted gen1 bookmark (the source comment says so) |
| `/gallery-v2` (`router.ts:45-49`) | `views/gallery/GalleryView.vue` | the only Vue gallery |

Server side, `src/app/routes/pages.py` serves THREE page shells: `:146` `/mediavault/gallery` (legacy), `:180` `/mediavault/gallery-vue`, `:191` `/mediavault/gallery-v2`. The two `/gallery-*` shells render the same `mediavault.html`, so the router decides what appears: `/gallery-vue` lands on `/gallery-v2`, which renders `GalleryView.vue`. `/gallery-vue` is NOT a second gallery and does NOT have a second backend.

`/mediavault/gallery` (legacy vanilla JS) is linked from navigation only (`MediaVaultApp.vue:20`). **It must NEVER be deleted** (owner: "legacy НЕ удалять ни при каких условиях") - it stays as the fallback indefinitely. Never add a second `AppHeader`; `MediaVaultApp.vue` owns the only one.

## THE SEAM - `views/gallery/GalleryView.vue` is a 21-line re-export

`views/gallery/GalleryView.vue` is 21 lines: one `import` plus `<GalleryView/>`. **The real assembly seam is `views/gallery/ui/GalleryView.vue` (599 lines)**, and nothing else in the tree plays that role.

`ui/GalleryView.vue` mounts, in this order (imports `:24-31`, template `:82-218`):

1. `GalleryBackground` - the animated backdrop (`:82`)
2. `GallerySidebar` - categorized tags (`:123`)
3. `GalleryChrome` - the sticky chrome wrapper (`:136`), which CONTAINS `SettingsToolbar` (`:182`)
4. `GalleryPagination placement="above-wall"` (`:191`) **and** `placement="below-wall"` (`:218`) - the same component twice, `placement` is its whole contract
5. `GalleryGrid` (`:203`) - the wall
6. `GalleryEmptyState` (`:215`) - self-gating

**`GalleryToolbar.vue` and `GalleryWall.vue` do not exist.** The toolbar's job moved into `ui/SettingsToolbar.vue` (909 lines), whose controls are **Density / Sort / Grid / Fit** (`:173`, `:191`, `:196`, `:210`), with `GRID_LABELS` = `masonry | fixed` (`:139-140`) and Fit shown only in `fixed` mode. It carries a comment citing `GalleryToolbar.vue:74` for its label copy - a reference to the DELETED file.

The root is a `<div>`, not a `<main>`: `MediaVaultApp.vue` already wraps the routed view in `<main class="mv-main">`, and two landmarks for one page is an accessibility defect. `ui/use-gallery-sidebar-toggle.ts` (48) owns the sidebar-open state.

View-local composition hooks, all under `ui/`: `use-gallery-caption-measure.ts` (235), `use-gallery-card-style.ts` (411), `use-gallery-priority-tags.ts` (324), `use-gallery-sidebar-groups.ts` (584), `use-gallery-sidebar-toggle.ts` (48), plus `chrome-shape.ts` (335). The old `useGalleryWall` / `useGalleryDensity` / `useGalleryHoverOverlay` / `useGalleryMetaStrip` / `useGalleryToolbar*` / `useGalleryWall*` hooks **are gone**; ignore any reference to them.

## LAYOUT - row-major, delivered by ABSOLUTE BOXES

**ROW-MAJOR IS DELIVERED.** The owner declared it sacred on 2026-09-19 ("ROW-MAJOR sacred, самая важная часть"). Every earlier generation failed it by dealing cards into JS columns with `i % cols` (legacy `gallery.js:348`, gen1 `FlowGrid.vue`, gen2 `V2MasonryGrid.vue`), so the first card of each column sat at DOM index 0 / 567 / 1134 / 1700 / 2266 - a **567-node stride**, meaning Tab and screen-reader order walked 567 cards down column 1 before reaching column 2. Those files are gone; the measurement is kept so nobody re-introduces a column-dealing packer.

The live packer is `views/gallery/core/layout/masonry.ts` (**244 lines**):

- it computes `const column = index % columns` and pushes placements **in index order**, each carrying absolute `x` / `y` / `width` / `height` (`x = column * (colWidth + gap)`, `:225-231`).
- `ui/GalleryGrid.vue` (**383**) renders `v-for="entry in tiles"` straight off that array and positions every tile absolutely. **DOM order == items order == left-to-right visual order**, with no per-column wrappers to re-create the stride.
- The cursor advances by the **OCCUPIED** height, not the box height: `height` stays the media box the tile paints into, while `extraHeightAt` adds whatever hangs below it (the `below` caption plate) before the next item in that column is placed. It is zero when `extraHeights` is omitted, so pinned placements are unchanged.
- The second mode, `fixed`, lives in `core/layout/use-grid-layout.ts` (**508**): a hard **4-track square** grid (`:14`), `ratio` deliberately never read because fixed cells are square by definition. The same file owns the `objectFit` decision - `'cover'` always in masonry, the store's `fit` (`cover | contain`) in fixed mode.
- `core/layout/density.ts` (**35**) owns `DENSITY_WIDTHS` S 160 / M 220 / L 300 and `DENSITY_TARGET_WIDTH` (re-exported by the store at `stores/useGallery.ts:156`).
- `core/pagination/window.ts` (115) computes the page window; `core/preview/{thumb-ratio.ts 70, use-hover-preview.ts 435}` own the aspect fallback and the hover preview.

`static/vue/src/components/masonry-wall.vue` (383 lines) still has **two modes** selected by the `layout` prop - but **the gallery no longer uses this component at all**:

| mode | prop | consumers | state |
|---|---|---|---|
| `column` | default | **5 production files, 6 mount sites**: `content-mgmt/components/tabs/FilesTab.vue`, `content-mgmt/components/tabs/ComicsTaggerTab.vue`, `content-mgmt/components/tagfetch/AutoResultsGrid.vue`, `content-mgmt/views/ComicsEditorView.vue`, `mediavault/components/ContentSearchResults.vue` | **DO NOT TOUCH** - measured shortest-column, pinned by `__tests__/MasonryWallColumnMode.test.ts` |
| `grid-span` | `layout="grid-span"` | **0 production consumers** | the gallery moved to `GalleryGrid` + `core/layout/`. Only `masonry-wall.vue` itself, `masonryWallLayout.ts` and `composables/useMasonry.ts` still mention it |

All the `grid-span` arithmetic still lives in `static/vue/src/components/masonryWallLayout.ts` (**264 lines** - an earlier revision of this file said 191, measured before the in-flow caption band landed), still pure and total - it simply has no gallery consumer left:

- `ASPECT_MIN = 0.55`, `ASPECT_MAX = 2.3333` - the 21:9 crop bound
- `ROW_UNIT_FALLBACK = 20`; pitch = `20 + 12 = 32px`
- `maxSpan = max(1, floor(colWidth * MAX_TILE_ASPECT / pitch))` with `MAX_TILE_ASPECT = 1.8`
- `rowSpanFor` (`:161`) no longer ROUNDS: it searches `1..cap` for the span whose box aspect is closest to the payload aspect **in log space**, because rounding minimised a linear error and over-rewarded the short side (`:139-160` records the 2832-row measurement: mean visible area 93.41% → 95.01%). `rowGap` is a REQUIRED argument precisely so the old `round(colWidth/aspect/pitch)` cannot return - it dropped the `rowGap` term and came out 12px short on every tile
- `resolvedColWidth` measures the REAL track, never the density target
- `clampAspect` returns 1 for `NaN` (a `> 0` guard cannot catch it - every comparison is false)
- `rowSpanFor` carries explicit `Number.isFinite` guards (`:171`, `:173`, `:188`)
- `captionSpanFor` (`:132`) adds the in-flow caption band's tracks, clamped by `SPAN_SEARCH_LIMIT = 512` (`:117`); `planGrid` places by a monotone cursor and takes that band as `extraSpan` (`:207-217`); `dense` is deliberately absent (`:194-199`)

Rules, each with a recorded failure behind it:
- **`grid-auto-flow: dense` stays OFF.** `masonryWallLayout.ts:194-199` (and the restatement at `:234`) explains why: dense back-fills earlier holes, which is exactly the visual/DOM divergence this mode exists to remove. Still asserted for the `masonry-wall` path.
- **`grid-auto-rows` is `var(--row-unit, 20px)` and `--row-unit` is emitted from JS** (`gridWallStyle`, `:162-177`), so the JS pitch and the real track can never disagree. The bare-var form without a fallback overflowed tall tiles in gen1. This applies to `masonry-wall.vue`; the live gallery positions absolutely and uses no row tracks.
- **No `max-width` anywhere on the view or the wall.** Full-bleed: a `min(1060px, …)` cap killed gen4 and gen1 fought the same cap; the responsive guard suites ban the cap and `100vw`/`100vh`.
- **Resolve a tile by `data-path`, never by sibling index.** Masonry column grouping destroyed index identity.

## STORE / DATA PATH / DENSITY / PERMS / LIGHTBOX

`stores/useGallery.ts` (**593 lines**, committed in `d24c926`) is the SINGLE Pinia gallery store and is **READ-ONLY to view-specific code**; differing behaviour goes in a view-local hook under `views/gallery/`. A whole-store spread drags selection state back into the shared instance. It re-exports `DENSITY_TARGET_WIDTH` from `views/gallery/core/layout/density` (`:156`) so views have one import site.

- **The live load path fetches the WHOLE collection, in pages of 200, and paginates the accumulated array client-side.** `views/gallery/core/data/media.ts` (281) records the decision and its reason at `:14-21`: the server caps `per_page` at 200, so the 2832 rows arrive as ~15 sequential requests. The store models this as a feed - `total` / `complete` (`useGallery.ts:141-143`, `complete: rows.length >= total` at `:374`) - and every downstream computed (`filtered` → `sorted` → `paged`, `pageCount`, and both `GalleryPagination` and `GalleryEmptyState`) keeps its meaning only because it sees the entire collection. **"Fetch-all is forbidden" was the OLD rule and no longer holds here** - read `core/data/media.ts` before "fixing" it back.
- The server DOES now accept server-side `tagged` / `untagged` filters, applied as SQL predicates so `total` and `pages` count the FILTERED set, and it emits a per-row `fetched` flag (`_has_non_meta_tags`, defined at `src/app/database.py:187`). The old client-side-only `fetched` defect is closed - see KNOWN GAPS.
- `setPerPage` clamps (`:489`). `gridMode`, `density` and `fit` live in `core/store/prefs.ts` (194), which validates every persisted value with `oneOf(...) ?? fallback` so one corrupt key cannot cost another its stored value. Defaults: `gridMode: 'masonry'` (`:120`), `density: 'm'` (`:121`), `GRID_MODES = ['masonry','fixed']` (`:102`).
- Density is deliberately NOT a colour/token concern: `components/gallery/density.ts:11` `DENSITY_WIDTHS` S 160 / M 220 / L 300 → `--thumb-col-width`, persisted under `mediavault_thumb_size` storing the **NUMERIC WIDTH STRING** ('160'|'220'|'300', `:64`) so the legacy JS gallery reads the same value. Never store the letter. The file is 103 lines and still carries `BENTO_DENSITY` / `DENSITY_TARGET_H` from the deleted gen2; the masonry ladder is the live part.
- `components/gallery/useLightboxBridge.ts` (444, tracked-and-present) bridges to `window.Lb`; `views/gallery/core/lightbox/bridge.ts` (130) is the gallery-side half. `mediaUrlFor()` builds `/api/media?path=` = the ORIGINAL FILE; correct only for `<video src>` hover preview and download anchors. **Cards must use `/api/thumbnail?path=`.**
- `utils/shellAuth.ts` (161) reads `data-role` / `data-permissions` off `#app` and **fails OPEN by design**: absent attribute = allowed, because the backend is the real gate. Do not "fix" it into deny-by-default.

## TWO OWNED SETTINGS - fonts and card style

**Fonts: IBM Plex Sans for body, Unbounded for headings.** Owner decision dated **2026-10-08**. `style.css:7` imports `@ibm/plex-sans`, `:15-17` import `@fontsource/unbounded` at 400/600/700. `--font` = `'IBM Plex Sans',sans-serif` (`:66`), `--font-display` = `'Unbounded','IBM Plex Sans',system-ui,sans-serif` (`:76`) - **Unbounded first**, because reversing that order silently kills the heading hierarchy. The header wordmark takes `var(--font-display)`. Neither font token has a light override, deliberately: fonts stay theme-neutral. Pinned by `__tests__/MediaVaultFonts.test.ts`. This is a ratified two-family system, not leftover drift.

**Card vs simple (vs below) style: one owner, the existing `show_gallery_tags` key, toggled in SETTINGS.**

- Backend: `src/app/config.py:199` ships it `False`, `:254` `setdefault`s it; `src/app/services/settings_ops.py:27` / `:38` list it as accepted and `:50-62` normalise it as **`bool | 'card' | 'simple' | 'below'`** - it is NO LONGER a plain bool. (The comment at `settings_ops.py:55` citing `config.py:186` is stale; the real default is `:199`.)
- Owner: `static/vue/src/settings/components/GalleryCardStyleToggle.vue` through `settings/stores/useSettingsStore.ts:75-123`, which writes the SAME key (`save({ show_gallery_tags: style })`). The shared vocabulary lives in `src/shared/galleryCardStyle.ts`.
- The gallery is the READER: `views/gallery/ui/use-gallery-card-style.ts` (**411**) does one `GET /api/settings` per SPA, resolves strictly on `=== true`, and lands on `simple` for absence, `null`, `false`, offline, 401 and malformed bodies. `card` = a permanent meta strip; `simple` = the hover/focus strip only; `below` = a caption plate under the tile. Default `False` therefore means **simple**.

Do NOT put this in the toolbar. The toolbar's "Grid" control is the store's `gridMode` (`masonry | fixed`) - the PACKING algorithm, a different setting with a different owner.

## DESIGN TOKENS - `style.css`

`mediavault/style.css` is the LIVE token layer for this build. Measured today: `:root` = **lines 42-131, 51 tokens**; `[data-theme="light"]` = **lines 137-194, 33 tokens**, declared after `:root` at the same specificity, so source order decides. Dark is the default; there is no `prefers-color-scheme` anywhere.

"Do not remove" is technical: views self-reference their own token as `var(--x, fallback)`, so deleting one makes the declaration CYCLIC and the browser drops it entirely.

**PROTECTED, never rename or delete:** the 10 `--v2c-*` M3-indigo scale (`:77-86`, light overrides `:162-171`), `--glass-bg`/`--glass-border`, `--input-bg`/`--input-border`, `--font`, `--font-display`. **ADD tokens, never rename or delete.** `--v2c-primary` is now the ONE `--v2c-*` WITH a light override (`style.css:151-163` records the decision); the parent KB's claim that it has none is stale.

Measured defects in this layer, all still open:
- **`--primary`, `--primary-alpha`, `--primary-hover` are read 21 times in this build and DEFINED NOWHERE.** All 21 reads are in the five `components/ContentSearch*.vue` files - content-mgmt's feature by history, which moved to this dir. Every one silently resolves to nothing.
- **`--shadow` and `--overlay` are NOT DEFINED here.** What exists is `--v2c-shadow`, `--tile-shadow`, `--tile-shadow-hover`. content-mgmt does define `--shadow` / `--overlay`; the names are not portable between builds.
- **18 `:root` tokens have NO light override** (51 declared in `:root`, 33 in light): `--font`, `--font-display`, `--radius`, `--radius-{sm,md,lg,xl,chip}`, `--transition`, `--theme-transition`, `--danger`, `--success`, `--warning`, and all 5 `--pt-*`.
- No space ladder, no shadow scale, no z-ladder.
- `.fx-*` utilities (shine, underline, spring, stagger, ripple-ink) ship here, gated by one `@media (prefers-reduced-motion: reduce)` block.
- `--gv4-*` is an ORPHANED namespace: 68 occurrences in `desing-v2.md`, 0 in `src/`, implementation reverted 36 minutes after landing.
- `--ds-*` (50 tokens) and `.ds-*` classes exist ONLY in `desing.md`. **NOTHING is implemented.** Both design files are now deleted on disk AND in git (the removal is the owner's, and deliberate) - see the root KB.
- `--v2c-*` has **189 live `var(--v2c-…)` reads** (the previous "76" was an undercount), **73 of them in `portal/style.css`** alone. `__tests__/GalleryV2Chrome.test.ts` and `__tests__/GalleryV2Motion.test.ts`, previously cited as pinning the scale by raw string, **are deleted**; today's pin is `__tests__/MediaVaultTokens.test.ts`.

## DATA FACTS THAT CONSTRAIN ANY UI HERE

Measured from the live DB on 2026-10-16 (2832 files: 2747 image, 85 video).

- The gallery endpoint already SELECTs `width` / `height` (`media_gallery.py:149` paged, `:155` fetch-all), so aspect-correct layout costs zero extra requests. The packers consume them in `core/layout/masonry.ts` and `core/preview/thumb-ratio.ts`.
- **`0/0` is NORMAL**: the column default is 0 and `get_image_dimensions` returns `(0, 0)` when PIL fails (`media_helpers.py:245`). `aspect-ratio: 0/0` is invalid CSS, hence `getThumbRatio`'s `Number.isFinite` + `<= 0` guards returning `DEFAULT_RATIO = 1` (`core/preview/thumb-ratio.ts:49`, `:68-69`). **2746 of the 2747 images carry real dimensions**; exactly 1 image is `0/0`. ⚠ **All 85 videos now carry REAL dimensions** - the old "all 85 videos are 0/0" line is stale; ffprobe probes them.
- Thumbnails are **CENTER-CROPPED to 21:9** outside AR [0.4286, 2.3333] (`src/app/services/thumbnail.py:34-58`; the bound is `_THUMB_RATIO_LIMIT = 21/9` at `src/app/config.py:157`, rationale comment `:148-156`. `config.py:45` is a DIFFERENT thing: `ASPECT_RATIO_RE`, which parses `"16:9"` STRINGS), so the served aspect can DIFFER from the payload aspect and `object-fit: cover` is mandatory. Do not derive layout from a fetched thumbnail's own ratio. **16 rows sit outside the bound.** `/api/thumbnail` (`routes/media.py:421`) also falls back to serving the FULL-SIZE ORIGINAL when no thumbnail can be produced and blocks a worker thread on a cold cache (`:440`).
- Corpus: 2832 files, 80% portrait (AR 0.6-0.95). Aspect buckets, IMAGES ONLY: `<0.6` 100, `0.6-0.95` 2265, square 74, `1.05-1.6` 268, `>1.6` 39 - Σ 2746. Tags are mostly the META tag `photo` - exclude with `META_TAGS` (`src/app/config.py:44`) before rendering any chip.
- `folder_type`: `downloads` 2222 / `gallery` 610. `source_site`: NULL 1810, `nhentai` 488, `rule34` 411, `danbooru` 71, `joyreactor` 52. `content_rating` is filled on **0** rows. The media discriminator column is `type`, NOT `kind`.

## KNOWN GAPS - recorded, NOT fixed

**VERIFICATION STATUS - scoped.** The gallery HAS been driven in a browser: **Chromium at 1440x900** against the live server on `:5050`, on **2026-10-12**. It found and fixed real defects (header occlusion, form-control font inheritance) and confirmed notch collapse with no pagination, the sidebar toggle, all three card styles including hover AND keyboard reveal, `below` caption legibility, and video preview `object-fit`. On the portal in the same session: hover animation restored, i18n keys resolved. **NOT verified:** any other viewport width (the `599.98px` breakpoint, `360px`), and the `below` plate against the animated background was confirmed by screenshot only, at one size. **Task 34 (live performance measurement) is STILL open.** Also note the verified bytes were the **Oct 11-12** revision, and that tree has both moved and been committed since - `ui/GalleryTile.vue` was rewritten 2026-10-14 17:51 and `ui/GalleryGrid.vue` 2026-10-14 18:32. Suite baseline re-measured **2026-10-16: `npm run type-check` exit 0; `npx vitest run` 132 passed files / 1649 passed tests / 0 failed (2 expected-fail, 1651 collected); `npm run build` exit 0 with all six bundles.** The happy-dom caveat still holds: no layout engine, so nothing here proves real geometry, real overflow or real paint. **Quote the viewport with any visual claim.**

- ~~**The hover overlay is keyboard-inaccessible.**~~ **RESOLVED 2026-10-12**, and the mechanism was replaced, not patched: `GalleryHoverOverlay.vue` no longer exists. The `simple` reveal hangs off the TILE, which is a `<button>`, so `:focus-visible` fires on it (`ui/GalleryTile.vue:1113`, rule at `:650`, `simple` variant at `:1168`). The hidden strip is deliberately NOT `display: none` / `visibility: hidden`, so it stays in the accessibility tree instead of re-creating the defect. Confirmed in-browser at 1440x900: keyboard reveal works in all three card styles.
- **At 360px with the sidebar open the wall is unusable.** The sidebar card is pinned at 260px (`ui/GallerySidebar.css:71` `--gsb-column: calc(260px + var(--gsb-inset))`, `:228` `--gsb-panel-width: 260px`) with `flex-shrink: 0`, so the wall is whatever is left of 360px. The fix belongs in `GallerySidebar.css`, not in JS width sniffing. **Both numbers are still plan estimates, not observations:** 360px was NOT one of the widths checked on 2026-10-12, and the `8px 12px 24px` column padding the old entry cited now appears nowhere under `views/gallery/`.
- **`sort` has no `ORDER BY path` tiebreaker** (`media_helpers.py:431-434`: `name COLLATE NOCASE ASC`, `mtime DESC`, `mtime ASC`), so forward pagination duplicates and skips on ties. Backend, off-limits for frontend work - and moot for the live gallery, which builds its page window client-side over the whole collection.
- ~~**The `fetched` filter never reaches the server.**~~ **RESOLVED in the live tree (2026-10-16).** The store reads `fetched` as the per-row payload flag the endpoint already computes (`media_gallery.py:167`, `_has_non_meta_tags` from `src/app/database.py:187`) instead of re-deriving it client-side, AND the endpoint now accepts server-side `tagged` / `untagged` predicates so `total` / `pages` describe the FILTERED set. The old line refs (`:190`, `:374-383`, `:411-412`) point into a file that has since grown to 593 lines. The endpoint's own docstring (`media_gallery.py:43-44`) still narrates the OLD client-side defect as history - do not read it as current.
- **`--primary*` reads with no definition** - see the token section above.
- ~~**The missing `portal` i18n namespace** renders keys as literal `portal.setup.next` strings.~~ **RESOLVED 2026-10-12.** The namespace lived in `i18n/locales/*.json`, outside this build, and had been dropped from the working tree; it was restored by merging HEAD's namespace into `{en,ru}.json` at its original position (between `mv` and `auth`). That gap WAS all 27 vitest failures measured on 2026-10-08; the suite is now **132 files / 1649 tests green**.
- The card-style cache never expires, so a change made in another tab needs a reload.
- The toolbar's `role="status"` line rests on `loading` alone, while the page-level empty state is gated separately - so before the first settle the DOM contains no empty state at all. _(Inherited claim; not re-verified on 2026-10-16.)_

## CONVENTIONS

- D-STORE: `stores/useGallery.ts` is READ-ONLY for view code; differing behaviour goes in a view-local hook under `views/gallery/` (today: `ui/use-gallery-*.ts`).
- `views/gallery/core/` holds NO Vue, no DOM and no timers - pure functions only, so it can be unit-tested without happy-dom.
- Tokens referenced as `var(--token, fallback)`. New colour / space / shadow gets a NEW token name, never a rename.
- i18n keys under the `mv` namespace; backend `src/app/i18n.py` `LOCALE` hand-synced in the SAME commit. `ui/SettingsToolbar.vue` is the ONE place that copies label strings instead of calling `t()`, because its labels come from the deleted `GalleryToolbar.vue`.
- Vitest suites assert RAW CSS selector strings via a local `cssBlock()` helper - renaming a selector or token breaks tests.

## ANTI-PATTERNS

- **`window.innerWidth` is BANNED project-wide and test-enforced**: **12 suites** assert its absence, and there are ZERO code reads of it. Use ResizeObserver / `useMediaQuery` / `useViewportSize`. Every remaining occurrence of the literal in `src/` is a comment saying it is banned.
- **No `backdrop-filter` / `backdrop-blur` on gallery grid or tile surfaces.** Banned outright now that the bento photo zone it belonged to is gone.
- Do NOT add Tailwind to this build.
- Do NOT add an npm dependency without explicit user approval. `@ibm/plex-sans` and `@fontsource/unbounded` are already in `package.json`; the two-family font decision above ratified their use.
- Do NOT mutate the shared store from view code (D-STORE above).
- Do NOT resolve a tile by sibling index.
- Do NOT add a `max-width` cap to the view or the wall.
- Do NOT delete `templates/shared/gallery.html` or `static/legacy/shared/gallery/gallery.js`, and do not delete `masonry-wall.vue`'s `column` mode: five production consumers are pinned to it.
- Do NOT fork a new gallery generation. The packing rule is settled (row-major, absolute boxes): change `core/layout/masonry.ts` and let `GalleryGrid` keep using it.
- ~~**Do NOT touch anything under `views/gallery/` before it is committed.**~~ **RESOLVED 2026-10-16** - it is committed (`d24c926`), so `git clean -fd` no longer deletes it. The ordinary caution stands for whatever is dirty next: read `git status` first.

## COMMANDS

```bash
cd static/vue && npm run type-check          # vue-tsc --noEmit, also gates npm run build
cd static/vue && npm run build:mediavault     # this build only
cd static/vue && npx vitest run              # full suite; see root AGENTS.md for the baseline
cd static/vue && npx vitest run src/__tests__/Gallery src/__tests__/MasonryWall
```

`type-check` is the script name; there is no bare `typecheck`. `npm run build:mediavault` does exist (`vite build --config vite.mediavault.config.ts`). Build output lands in **`static/dist/<app>/`** (NOT `static/vue/dist/`), alongside `static/dist/lightbox.js`; it is gitignored, so a fresh clone 404s the SPA until `npm run build` runs.