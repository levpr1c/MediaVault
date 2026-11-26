# Test gates — what a suite in this directory is allowed to be

Owner, 2026-11-25: «все тесты фронта и бэка сделаны по неправильным вратам: они не проверяют
реальную функцию, а просто написаны от балды, чтобы нейронка сказала „я сделал тесты"».

A suite that reads a source file and asserts a substring is not a gate: rename the class and it
fails, delete the function and it passes. The rule below is the one this directory is being
converted to, one slice at a time.

## The three tiers

1. **Behavioural gate — the default, and the only tier that needs no justification.**
   Mount the component (or call the pure function) and assert what it produces: rendered DOM,
   emitted events, returned values, state changes. The test must go **red when the function is
   removed, not when a name changes**. `@vue/test-utils` + `happy-dom` are already the norm here;
   `nextTick` and fake timers keep it fast.

2. **Contract snapshot — allowed only when the artefact IS the stylesheet.**
   Some properties exist nowhere but in CSS: design tokens, keyframes, and the declarations that a
   contrast/size calculation consumes (a scrim's stops, a gradient's arms). There is no component
   behaviour to mount, and `getComputedStyle` is `''` under this `vitest.config.ts` (`css: true`
   is off), so a computed-style assertion would be a green assertion of nothing.
   Such a row **must say so in its own title**: start the `describe` or `it` block with
   `contract snapshot:`. It must still assert a property of the artefact (a numeric floor, an
   equality against a live sibling, an absence of a banned feature) — never "the file contains
   this string" as an end in itself.

3. **Nothing else.** A source grep that is neither behaviour nor a stylesheet contract is deleted,
   not kept for coverage. Before deleting, check the property is covered by another suite (the
   gate-count rows are all in `GalleryUiFxMotionGates`; `window.innerWidth` bans are in 17 suites).

Rows like `expect(360 / 200).toBeGreaterThan(1.5)` are arithmetic on two literals and are always
deleted: they gate nothing and inflate the count.

## This pass (2026-11-25)

Five suites converted: `SfwMode`, `GalleryUiSurfaceGeometry`, `GalleryTileCaptionLegibility`,
`GalleryTileBelowCaptionSurface`, `GalleryUiTileCardStyleModes`. Net result **136 tests in 5.2s**
(was 151: duplicates and vacuous rows were deleted, not replaced by weaker ones).

- **11 rows became mounted behaviour**, replacing **~24 source-string assertions**: the
  `data-card-style` binding, the caption's box arithmetic, the chip-clamp behaviour, every control
  being a real focusable `<button>` with no nesting, the caption's accessibility, the `--gv-x/--gv-y`
  placement, the META-tag gate, the backdrop's bounded/unbounded height, and the `below-wall` pager
  in the tree.
- **`GalleryUiSurfaceGeometry` and `GalleryTileCaptionLegibility` are stylesheet-contract suites by
  subject** — a silhouette's `filter` and a scrim's WCAG contrast have no mountable behaviour, and
  `getComputedStyle` is `''` here. Their describes now say `contract snapshot:` and their
  arithmetic still fails on a retuned stop or token (see LEG-1/LEG-2 above).
- **10 mutations, 10 red** (one row shows two failures).

## Mutation proof for this slice (pass 3, lane L)

Each converted suite was mutated by hand, the failing test recorded, then the mutation reverted.
A conversion that cannot be made to fail is not a conversion.

| suite | mutation (reverted) | test that went red |
|---|---|---|
| `GalleryUiTileCardStyleModes` | `GalleryTile.vue`: dropped `:data-card-style="cardStyle"` | `card style · the tile carries the resolved mode as an attribute` |
| `GalleryUiTileCardStyleModes` | `use-gallery-priority-tags.ts`: `!isRenderableTag(tag)` → `true` | `card style · a meta tag never becomes a chip` |
| `GalleryTileBelowCaptionSurface` | `GalleryTile.vue`: `mediaBoxHeight` computed forced to `0` | `the backdrop stops at the image edge · below hands it the IMAGE height` |
| `GalleryTileBelowCaptionSurface` | `GalleryTile.vue`: `metaStyle.top` forced to `${0}px` | `below · the caption is a row on the tile · the caption is anchored at the image bottom` |
| `GalleryTileCaptionLegibility` | `GalleryTile.vue`: `.gv-meta` scrim bottom stop `0.72` → `0.2` | `caption legibility · the scrim reaches the ink` |
| `GalleryTileCaptionLegibility` | `mediavault/style.css`: dark `--cat-general` `#cccccc` → `#1a1a1a` | `caption legibility · DARK THEME — every family clears 7.3:1` (and the §4 sweep) |
| `GalleryUiSurfaceGeometry` | `GalleryChrome.css`: removed `.gv-chrome__fill`'s `fill` | `surface geometry · carries the same fill and hairline as the sidebar card` |
| `GalleryUiSurfaceGeometry` | `GalleryChrome.vue`: removed `aria-hidden="true"` from the silhouette | `surface geometry · is aria-hidden, unfocusable, and cannot take a press` |
| `SfwMode` | `GalleryGrid.vue`: the `@media (prefers-reduced-motion: reduce)` prelude changed to `no-preference` | `sfw · every one of those transitions sits in a reduced-motion gate` |
| `SfwMode` | `GalleryTile.vue`: `:data-sfw-mask` renamed to `:data-sfw-mask-x` | `sfw · a masked tile renders the mask, and the plate is OUTSIDE the tile's own controls` |

Two converted suites were mostly retitled rather than remounted:
`GalleryUiSurfaceGeometry` and `GalleryTileCaptionLegibility` are stylesheet-contract suites by
subject, so their `describe` titles now carry `contract snapshot:` and their behavioural claims are
the mounted rows that were already there.

## Deleted because they could not be gates

- `prefers-reduced-motion` **gate counts** for `GalleryTile.vue` / `GalleryTileBackdrop.vue` /
  `GalleryGrid.vue` — `GalleryUiFxMotionGates` asserts the exact per-file counts.
- `window.innerWidth`, `prefers-color-scheme`, `9999px` bans — already asserted by
  `GalleryTileCaptionBlurSurface`, `GalleryUiStyleTokens`, `MediaVaultCorners` and 17 suites.
- `expect(TILE).toContain('slotPaint(chip)')`, `expect(readUi('use-gallery-priority-tags.ts'))
  .toContain('IDENTITY_SLOTS')`, `.filter(isRenderableTag)` — source-shape greps replaced by the
  mounted "no `photo` chip" row.
- The packer-wiring regexes in `GalleryUiTileCardStyleModes` — `GalleryUiCaptionMeasure` owns
  `captionHeightForPath` / `extraHeights` wiring and tests it directly.
- `expect(360 / 200).toBeGreaterThan(1.5)` and `expect(3 / 360).toBeLessThan(6 / 200)` — pure
  literal arithmetic.

## Slice 2 (2026-11-26) — the next five by size

`GalleryTileCaptionBlurSurface`, `portal`, `GalleryTagLabelDecoding`, `MediaVaultCorners`,
`GallerySortMenu`. **151 tests in 4.8s** (was 154 in 5.6s for the same five: duplicates and
vacuous rows were deleted, not replaced by weaker ones). Full suite after the slice:
**186 files / 2360 passed / 2 expected-fail (2362 collected)**, `npx vue-tsc --noEmit` 0,
`bun run build` 0.

- **6 rows became mounted behaviour**, replacing **~16 source-string assertions**. The
  biggest is `MediaVaultCorners`: its reachability census used to regex every `<template>`
  in `ui/*.vue`; it now MOUNTS `GalleryTile`, `GallerySidebar` and `SettingsToolbar` and
  asks which classes actually reached the DOM. That catches a class the template writes
  but the component never mounts — the one failure mode the grep could not see, and the
  exact defect the file was written for (a `.gv3-*` namespace with zero reachability).
- **The mounted conversions in detail:**
  - `GalleryTileCaptionBlurSurface` — the four-mode "is the wash a NODE" claim (no
    `.gv-blur`, no inline `background-image`/`filter` under `.gv-media`), and the
    one-image claim as an **equality**: `--gv-backdrop-image` on the media box
    `===` the `<img src>` `===` `--gv-backdrop-image` on `.gv-backdrop`, for 3 modes ×
    3 orientations. That also turned the two `BACKDROP_POSITION` maps into a rendered
    equality instead of two greps of two files.
  - `GalleryTagLabelDecoding` — the XSS row now renders `&lt;img …&gt;` and asserts no
    element exists in the strip; the sidebar row now mounts the sidebar, clicks the chip
    and asserts `store.selectedTags` received the **raw** key while the reader sees the
    decoded label.
- **Stylesheet-contract suites by subject**, now titled so: the whole of
  `GalleryTileCaptionBlurSurface` §2–§5 (pseudo-element stacking, the mask band, the
  filter equality), the `portal` CSS describes, `MediaVaultCorners` (all of it except the
  reachability row), and the collapse/jelly/overflow rows of `GallerySortMenu`. Each keeps
  the maths that fails on a retune: the mask's `40/56` × `22/34` caps, `inset: 0 -30px`,
  the token↔fallback equality, the `260–320ms` band parsed off the declaration, and a
  **computed** WCAG ratio for the amber ink (8.72:1, must stay ≥ 4.5).
- **`GallerySortMenu` needed no remounting** — it was already behaviour-first. Its one real
  defect was a row that read "everything after the gate": `slice(indexOf('@media …'))` ran
  to EOF, so `.gv-expand` was found 200 lines BELOW the closing brace. It is now a
  brace-balanced read of that block, and it would pass on nothing before.

## Mutation proof, slice 2

Each converted suite was mutated by hand, the failing test recorded, then the mutation
reverted. A conversion that cannot be made to fail is not a conversion.

| suite | mutation (reverted) | test that went red |
|---|---|---|
| `GalleryTileCaptionBlurSurface` | `TileBackdrop.vue`: `BACKGROUND_POSITION.portrait` `right center` → `left center` | `… publishes the SAME url and the SAME position for every orientation` |
| `GalleryTileCaptionBlurSurface` | `GalleryTile.vue`: dropped `'--gv-backdrop-image'` from `backdropSource` | `the media box publishes a URL, and it is the URL the preview <img> requests` (+ the orientation row) |
| `GalleryTagLabelDecoding` | `GalleryTile.vue`: chip prints `chip.tag` instead of `chip.label` | `an escaped tag paints its DECODED label…`, the XSS row, and both density rows |
| `GalleryTagLabelDecoding` | `GallerySidebar.vue`: `onChipClick(chip.tag)` → `chip.label` | `the sidebar chip filters on the RAW key and paints the decoded label` |
| `MediaVaultCorners` | `corners.css`: `.gv-panel` → `.gv-panelx` | `каждый класс corners.css либо отрендерен маунтом, либо задекларирован мёртвым` (+ the token/fallback row) |
| `MediaVaultCorners` | `corners.css`: `.gv-btn` fallback `8px` → `6px` | `contract snapshot: fallback каждой поверхности РАВЕН своему токену в :root` |
| `MediaVaultCorners` | `corners.css`: `.gv-panelx` added to the `@supports` list | `… ровно те пять поверхностей получают squircle` (+ the reachability row) |
| `GallerySortMenu` | `SettingsToolbar.vue`: `focus({ preventScroll: true })` → `focus()` | `every focus() this control performs passes preventScroll` |
| `GallerySortMenu` | `SettingsToolbar.css`: box curve `cubic-bezier(0.22, 1, …)` → `(0.22, 1.4, …)` | `contract snapshot: the box curve cannot overshoot…` |
| `portal` | `portal/style.css`: `--accent-contrast: #121212` → `#f59e0b` | `the amber scope re-points --accent … at an AA ratio` |
| `portal` | `portal/setup/wizard.ts`: `SUCCESS_REDIRECT_MS` `600` → `6000` | `posts the full body to /setup, then shows the success panel and redirects` |

`git diff` on `static/vue/src/mediavault`, `static/vue/src/portal` and `static/vue/src/shared`
is empty after the run: no production change survives.

## Deleted in slice 2, and why

- `GalleryTileCaptionBlurSurface`: the per-file **transition and reduced-motion gate counts**
  (`4/1` and `3/1`) — `GalleryUiFxMotionGates` asserts the exact map for both files. The
  surviving claim is the one this suite owns: the new layer declares no
  `transition`/`animation` at all.
- `GalleryTileCaptionBlurSurface`: the **whole chip-geometry row** (`4px` / `2px 6px` /
  `12px` / `400`, and the strip's `line-height`) — a third copy of an equality that
  `GalleryTileChipSidebarGeometry` owns against the sidebar's own sheet. The label-length
  argument it carried is prose, not an assertion.
- `GalleryTileCaptionBlurSurface`: the **scrim-stops** row — `GalleryTileCaptionLegibility`
  owns the scrim and every contrast number computed from it.
- `GalleryTileCaptionBlurSurface`, `MediaVaultCorners`: `innerWidth` and
  `prefers-color-scheme` bans. Measured after this slice: **16 suites** still assert no
  `window.innerWidth` (recounted with `grep -l`; the KB's "12" is stale) and 4 assert no
  `prefers-color-scheme`, so nothing is lost. `MediaVaultCorners` still bans `9999px`,
  `clip-path: polygon` and `--chamfer` because those are *its* subject.
- `GalleryTagLabelDecoding`: the chip-geometry copy (same reason as above); the four
  sidebar-template greps (`:data-tag`, `@click`, the handler body, `{{ chip.label }}`)
  replaced by the mounted click; the `v-html` greps replaced by the rendered payload.
- `MediaVaultCorners`: the template census itself, the `gv3` name ban (the mounted census
  now catches a dead namespace as an undeclared dead selector) and the
  "the gallery really renders classes" self-check — the mounts ARE that check.
- `portal`: `not.toContain('segmented--sm')` (a deleted class name that no longer gates
  anything), `cssBlock('.setup-media-title-gap')).toBe('')` and `not.toContain('height:
  50.5px')` (a stylesheet with no element to apply to is inert; the DOM absence stays),
  and `not.toMatch(/@keyframes m3pPrismShift/)` (a leftover keyframe with no rule
  referencing it paints nothing — the `::before` rule's absence is the contract). The
  `.m3p-leaving` CSS grep went too: the mounted login rows already assert the class is
  never applied and that the redirect is immediate.
- `GallerySortMenu`: `expect(4 * 16 + 180).toBeLessThanOrEqual(280)` and its companion
  difference — arithmetic on literals restated from the sheet; the duration band and the
  two declarations either side of it are asserted instead.

## Slice 3 (2026-11-26) — the five largest remaining, by source reads

`GalleryCoreRebuildFlight`, `GalleryUiAccessibilityFloor`, `GalleryUiSidebarGeometry`,
`GalleryTilePriorityTags`, `GalleryTileChipSidebarGeometry`. **131 tests in 2.7s** (was 133
for the same five). Net −2 tests: two rows were deleted as covered, and six new mounted rows
were added in their place.

- **6 mounted rows replaced ~24 source-string assertions.** The rest of the greps these
  five carried were deleted — bans, gate counters, duplicate declarations and template
  replicas of facts the DOM now answers.
- **`GalleryCoreRebuildFlight`** — the two template greps (`:data-kind`, `:data-changed`)
  and the "no second flag" absences became one row that MOUNTS `GalleryGrid` and reads the
  wall's `data-kind`/`data-phase` and each tile's `data-changed`/`data-enter`, `--gv-n` (its
  own index, not the on-screen rank) and the ABSENCE of `data-shift`/`data-dissolve`. That is
  the one failure mode a grep could not see: the attribute reaching the tree. The eleven
  remaining script greps (`--gv-from-shape` assignment count, `if (from.x !== to.x …)`,
  `style['--gv-from-pos'] =`, `function tileStyle`, `data-dissolve`, `data-shift`,
  `gv-rebuild-shift`, `--gv-to-pos`, `'--gv-n': String(index)`) were deleted: the slot-level
  flight rows already prove `fromPlacement` is non-null for every moved card, the keyframe
  contract pins the names, and `GalleryPortTokensAndBackground` owns the token census.
- **`GalleryUiAccessibilityFloor`** — the whole ARIA describe was three template greps and a
  three-file ownership census; it now mounts `GallerySidebar` (the panel IS the `<aside>` with
  `id="gv-sidebar-panel"`, and carries no dangling `aria-controls`) and `GalleryPagination`
  (one `aria-current="page"`, `aria-hidden` gaps, `aria-label="Pagination"`, `aria-live`, native
  `disabled` at both ends) and presses a page number to prove `perPage` does not move.
- **`GalleryTileChipSidebarGeometry`** — its one behavioural claim was two `GalleryTile.vue`
  greps of `chipPaint`; it now mounts the tile in all three card styles and asserts the
  `below` chip carries the shared `tagChipWash(...)` values inline while `card`/`simple` carry
  only `--gv-meta-colour`.
- **`GalleryUiSidebarGeometry`** — the three mounted rows (flex row, toolbar groups,
  store-driven collapse) moved into one behavioural describe; the ban grep on
  `innerWidth|matchMedia` inside the collapse row went (16 suites assert it).
- **Stylesheet-contract suites by subject**, now titled so: the whole of
  `GalleryCoreRebuildFlight`'s §2c and its landing-frame describe, `GalleryUiAccessibilityFloor`'s
  four CSS describes, `GalleryUiSidebarGeometry`'s desktop and drawer describes,
  `GalleryTilePriorityTags`' strip/badge describes and `GalleryTileChipSidebarGeometry` in full.
  Each keeps the maths that fails on a retune: the morph's two `--gv-morph` reads, the
  `--gv-ground-step` config equality, the panel's `--gsb-column` calc, the chip pitch derived
  from the sidebar's own `gap + 2 × 1px`, and the row height the packer reserves.

### Deleted in slice 3, and why

- `GalleryTilePriorityTags`: the `isVideo` whole-file census (3 assertions) and the
  "straight call into the foundation" greps (3) — the mounted video-vs-image strip equality
  and the META-only empty strip already prove both. `:data-chip-lines="captionLines"`
  (mounted attribute rows own it), `--cat-${` template-name row (the rendered family token is
  asserted per slot), the `prefers-reduced-motion` COUNT (`GalleryUiFxMotionGates` owns the
  map), four standing bans (`innerWidth`, `backdrop-filter`, `prefers-color-scheme`,
  `9999px` — 16 suites own them) and the chip-legibility copy (`GalleryUiAccessibilityFloor`
  owns those three declarations).
- `GalleryTileChipSidebarGeometry`: the banned-literals row (same reason) and the
  reduced-motion count; `@media` counts are not a chip fact.
- `GalleryCoreRebuildFlight`: `expect(d.leave + d.morph + d.reveal).toBeGreaterThan(0)` and
  `expect(GRID_TRANSITION.rebuild.groundStep).toBeGreaterThan(0)` — arithmetic the two
  neighbouring floors already imply.
- `GalleryUiSidebarGeometry`: the `happy-dom returns zero rects` row asserts the TEST
  ENVIRONMENT, not the product — it can never go red from a component change. The receipt
  it carried is prose in the describe.

## Mutation proof, slice 3

Each converted suite was mutated by hand, the failing test recorded, then the mutation
reverted. A conversion that cannot be made to fail is not a conversion.

| suite | mutation (reverted) | test that went red |
|---|---|---|
| `GalleryCoreRebuildFlight` | `GalleryGrid.vue`: `:data-kind="kind"` → `:data-kind-x="kind"` | `carries kind/phase on the wall and changed/enter on each tile…` |
| `GalleryCoreRebuildFlight` | `grid-transition-config.ts`: `rebuild.enter` `48` → `0` | `owns the arrival distance and the pack wait as numbers, in the config` |
| `GalleryUiAccessibilityFloor` | `GallerySidebar.vue`: `id="gv-sidebar-panel"` → `…-x` | `renders an <aside id="gv-sidebar-panel">…` |
| `GalleryUiAccessibilityFloor` | `GalleryPagination.vue`: dropped `aria-hidden="true"` from the gap | `names itself, marks exactly one current page and hides the ellipses` |
| `GalleryUiSidebarGeometry` | `GallerySidebar.css`: panel `margin: 16px 0 0 16px` → `12px 0 0 16px` | `the card floats by --gsb-inset on the left…` |
| `GalleryUiSidebarGeometry` | `GallerySidebar.vue`: `:class="{ 'gv-sidebar--collapsed': !open }"` → `{}` | `collapsing still flips the same class and the store…` |
| `GalleryTilePriorityTags` | `GalleryTile.vue`: `pickPriorityTags(...).slice(0, 3)` | `renders exactly the four slots, in that order…` |
| `GalleryTilePriorityTags` | `GalleryTile.vue`: `.gv-chips` `display: block` → `flow-root` | `THE SHEET CLAIMS NOTHING — the strip is measured, not clamped` |
| `GalleryTileChipSidebarGeometry` | `GalleryTile.vue`: `.gv-chip` `padding: 2px 6px` → `4px 12px` | `padding: 2px 6px, read from corners.css:62` |
| `GalleryTileChipSidebarGeometry` | `GalleryTile.vue`: `if (props.cardStyle !== 'below') return {}` → `=== 'never'` | `card and simple publish ONLY the family token…` |

`git diff` on `static/vue/src/mediavault` and `static/vue/src/shared` is empty after the run
(apart from the other lanes' in-flight edits): no production change of mine survives.

## What remains (next slice), ranked by COMPONENT-source reads

"Reads" below means `readUi(...)` plus a `readFileSync` of a `.ts`/`.vue` — i.e. a suite
that still reads a **component or hook** and asserts its text. Counted 2026-11-26 (slice 3;
the neighbouring rows are being converted by other lanes in the same pass, so re-count).
A suite that reads only `.css` (or a `<style>` block) is a stylesheet-contract suite by
subject and is no longer on this list. **All five slice-3 suites left it**: each still shows
1–3 `readUi` calls, and every one of them is a `cssBlock`/`declaration` read of a style block.

| reads | suite | what is still text-asserted |
|---|---|---|
| 4 + 2 files | `GalleryUiHeaderClearance` | `AppHeader.vue` + `MediaVaultApp.vue` |
| 4 | `GalleryUiSidebarToggle` | `use-gallery-sidebar-toggle.ts` + `GalleryView.vue` |
| 4 | `GalleryUiChromeAutohide` | `use-gallery-chrome-autohide.ts` + `GalleryChrome.vue` |
| 3 | `GalleryUiSidebarSuggestionAppliesFilter` | sidebar hook + view |
| 3 | `GalleryUiCaptionMeasure` | `use-gallery-caption-measure.ts` |
| 2 | `GalleryUiTileCardStyleModes`, `GalleryUiSidebarSearchCombobox` | templates |
| 1 | `GalleryUiPaginationIsland`, `GalleryUiControlPanelTypography`, `SfwContentMgmt` | templates / one component |

Beyond those, `grep -lE 'readUi|cssBlock|readFileSync' src/__tests__/*.test.ts` is still the
full census — but most of the remainder is CSS and is allowed to stay.
