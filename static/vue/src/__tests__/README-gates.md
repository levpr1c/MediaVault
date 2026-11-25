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

## What remains (next slice), ranked by source-read count

Still reading source files and asserting strings; not touched in this pass:

| reads | suite |
|---|---|
| 21 | `GalleryTileCaptionBlurSurface` |
| 18 | `portal` |
| 18 | `GalleryTagLabelDecoding` |
| 17 | `MediaVaultCorners` |
| 16 | `GallerySortMenu` |
| 15 | `GalleryCoreRebuildFlight` |
| 14 | `GalleryUiAccessibilityFloor` |
| 13 | `LightboxPanel` |
| 13 | `GalleryTilePriorityTags` |
| 13 | `GalleryTileChipSidebarGeometry` |
| 12 | `Lightbox` |
| 11 | `GalleryUiChromeAutohide` |
| 11 | `GalleryComicsFolder` |
| 10 | `GalleryUiSidebarToggle` |
| 10 | `GalleryUiPaginationIsland` |

Beyond those, 65 more suites contain at least one source read; the full census is any
`grep -lE 'readUi|cssBlock|readFileSync' src/__tests__/*.test.ts`.
