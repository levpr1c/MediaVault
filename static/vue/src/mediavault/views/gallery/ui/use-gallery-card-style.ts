/**
 * The gallery's READER for `show_gallery_tags` — the setting SETTINGS owns and this
 * view answers to. Restored 2026-10-12.
 *
 * ── WHY THE FILE IS VIEW-LOCAL AND NOT A STORE ───────────────────────────────
 * `stores/useGallery.ts` is READ-ONLY to view code (`mediavault/AGENTS.md` §D-STORE)
 * and it is the gallery's DATA store — pages, filters, density, lightbox. A
 * cosmetic layout preference is not gallery data, and adding it there would put a
 * second owner on the store's lifetime for no gain. `use-gallery-sidebar-groups.ts`
 * and `use-gallery-sidebar-toggle.ts` set the precedent: view-local, module-scoped,
 * one request per SPA.
 *
 * ── ONE `GET /api/settings` PER SPA LOAD ─────────────────────────────────────
 * The cache flags are module-scoped (`loaded` + `inflight`), exactly as
 * `ensureCategoryMap()` in `use-gallery-sidebar-groups.ts:160-188` does it, so:
 *
 *   - a remount — paged navigation re-rendering `GalleryGrid`, a route change back
 *     to `/gallery-v2` — does NOT pay the request again;
 *   - two components asking in the same tick share ONE in-flight promise;
 *   - a failure SETTLES rather than retrying on every render.
 *
 * It is deliberately NOT per tile and NOT per render. Thirty tiles asking would be
 * thirty requests for one boolean-ish preference.
 *
 * ── FAIL TOWARD `simple`, NEVER TOWARD `card` ─────────────────────────────────
 * `simple` is the only mode that draws nothing at rest: the strip is revealed on
 * hover and on keyboard focus. `card` permanently overlays a scrim and chips on
 * every tile, so a reader that guessed `card` on an unreadable answer would
 * repaint 30-90 tiles with a gradient the reader never asked for, on a corpus
 * where ~96% of rows carry no real tag at all (`META_TAGS`,
 * `src/app/config.py:43`). Guessing `simple` costs at most an invisible strip.
 *
 * `src/app/config.py:186` ships `'show_gallery_tags': False`, and `False` already
 * means `simple` — so the DEFAULT here and the shipped default are the same mode,
 * which is what makes "the switch changed nothing" a bug report rather than a
 * design choice.
 *
 * ── THE TRUTH TABLE, AND WHERE IT IS AUTHORITATIVE ───────────────────────────
 * `src/app/services/settings_ops.py:49-64` is the authority on what may be STORED:
 * a `bool` unchanged, or one of `{'card', 'simple', 'below'}` verbatim, everything
 * else rejected. This module is the authority on what is DISPLAYED, which is the
 * same set plus the one mapping the backend cannot do — `true` → `card` — because
 * `bool` is the legacy on-disk representation that millions of installations still
 * carry and `normalize_gallery_tag_style` stores it unchanged on purpose.
 *
 * Note what is NOT here: no `bool()` cast. `bool('below')` is `true`, so casting
 * would collapse the third mode into the first — the exact defect the tri-state
 * key exists to avoid, and the reason `shared/galleryCardStyle.ts` refuses the
 * booleans itself.
 */

import { ref, type Ref } from 'vue'

import { requestJson } from '@/shared/api'
import { isGalleryStyleMode, type GalleryStyleMode } from '@/shared/galleryCardStyle'

import type { Density, GalleryFile } from '../core/types'
import {
  orientationOf,
  pickPriorityTags,
  type Orientation,
} from './use-gallery-priority-tags'

/**
 * The settings.json key. Spelled ONCE here and matched against the backend's
 * `_SETTINGS_DIRECT_KEYS` entry (`settings_ops.py`), so a rename on either side
 * shows up as an absent key — which resolves to `simple`, the safe answer — rather
 * than as a silent mismatch between two literals.
 */
export const CARD_STYLE_KEY = 'show_gallery_tags'

/**
 * `simple` — and it is the default BEFORE the request lands, not after. The first
 * paint of the wall therefore already shows the mode a reader with no network
 * would get, and the flip to `card` / `below` is a repaint rather than a
 * re-render of a different thing.
 */
export const DEFAULT_CARD_STYLE: GalleryStyleMode = 'simple'

/**
 * ONE chip row's height in CSS pixels, and the sheet's own `.gv-chips`
 * `line-height`. It is a NUMBER and not a measurement on purpose: a measured row
 * would make the packer depend on a paint, which is the one thing
 * `core/layout/masonry.ts`'s header says it exists to avoid ("Nothing here waits
 * for an image to decode"). `GalleryTilePriorityTags.test.ts` and
 * `GalleryUiCaptionMeasure.test.ts` assert the stylesheet's `line-height` against
 * this constant, so the two numbers cannot drift into an overlap.
 *
 * ── 18, AND WHY IT USED TO BE 14 AND THEN 20 ─────────────────────────────────
 * `18 = 12 + 2 + 2 + 1 + 1`: the chip's own EXPLICIT `line-height`, the SIDEBAR
 * chip's `padding: 2px 6px` (`corners.css:62`, which reproduces
 * `static/css/base.css:241` verbatim) and its `margin: 1px` (`corners.css:64`).
 * So this constant tracks the chip's margin box by construction and has to move
 * whenever that box moves.
 *
 * It was `14 = 12 + 1 + 1` under legacy's `1px 5px` (`mediavault.css:133-135`),
 * then `20 = 12 + 4 + 4` under the vision2f pill's `padding: 4px 12px` — a
 * restyle the owner REJECTED on 2026-10-14 («теги делай не pills, а как в
 * сайдбаре», «всё равно место не хватает»), because 24px of horizontal padding and
 * a 10px inter-chip pitch spend more of a 160px tile than the tags are worth.
 *
 * Raising a single-line `below` caption is therefore paid here, on purpose, rather
 * than by squeezing the chip's padding back to something that is not the sidebar's
 * chip. A single-line caption is 32px rather than the pill's 34 or legacy's 28, and
 * the caption is MEASURED (`use-gallery-caption-measure.ts`), so the wall repacks
 * once and converges. The real win is width, not height: the chip lost 12px of
 * horizontal padding and 4px of pitch, ~22px per chip, which is what lets a second
 * long tag fit on a `s`-density line instead of wrapping.
 *
 * `GalleryTileChipSidebarGeometry.test.ts` owns the arithmetic that keeps
 * `line-height + padding + margin = 18` true, including at density `s`, where the
 * 9px step must not move the box.
 */
export const GALLERY_CHIP_ROW_HEIGHT = 18

/**
 * What a caption row spends AROUND its lines: the strip's 2px `margin-top` plus
 * `.gv-meta`'s 6px padding top and bottom. Charged once per caption, never per
 * line — so a second line costs exactly {@link GALLERY_CHIP_ROW_HEIGHT} and the
 * packer's arithmetic stays a sum of two known quantities.
 */
export const GALLERY_CAPTION_GUTTER = 14

/**
 * What the `below` caption spends ABOVE its strip: `.gv-chips`' own
 * `margin-top`, legacy's (`mediavault.css:132`), and — unlike
 * {@link GALLERY_CAPTION_GUTTER} — charged to the `below` mode ALONE, because
 * `below` is the one mode whose `.gv-meta` declares `padding: 0 6px` and so has
 * no vertical padding to charge.
 *
 * It exists because the caption's reserved height is now the MEASURED strip
 * height plus this margin. The measurement is of the strip's own box, and a box
 * does not include its own margin — so a reservation that forgot the 2px would paint
 * the strip 2px taller than the space the packer cleared for it, and the last row
 * would lose exactly the 2px of descender space it is sitting in.
 *
 * UNCHANGED by the sidebar chip port, and that is deliberate: it measures
 * `.gv-chips`, which the chip's box does not enter. Neither does
 * {@link GALLERY_CAPTION_GUTTER} — `.gv-meta` declares `padding: 6px` a side, and
 * the sidebar's chip is not a plate. Both are pinned so a later edit cannot quietly
 * absorb the chip's height into them.
 *
 * `GalleryUiCaptionMeasure.test.ts` asserts this constant against the sheet's own
 * `margin-top`, so the two numbers cannot drift.
 */
export const GALLERY_CAPTION_STRIP_MARGIN = 2

/**
 * What the `below` caption's height is for a SINGLE-line strip, in CSS pixels —
 * the MINIMUM, not the only case. 32 = one {@link GALLERY_CHIP_ROW_HEIGHT} row
 * plus the {@link GALLERY_CAPTION_GUTTER}, so the baseline matches the `card`
 * mode strip it replaces. It was `28` while the chip box was 14px and `34` while it
 * was the pill's 20px; it follows {@link GALLERY_CHIP_ROW_HEIGHT}, it is not an
 * independent number.
 *
 * ── WHY IT IS NO LONGER THE WHOLE STORY ──────────────────────────────────────
 * It used to be the caption's height in every case, because the sheet forced
 * `below` to one line (`flex-wrap: nowrap`) — a fixed height was the only way to
 * keep the box and the packer's `extraHeights` in agreement. The strip is now a
 * budget in `(density, orientation)` lines, so a two-line tile reserves
 * 32 + 18 and a one-line tile still reserves exactly 32. The mechanism the old
 * comment warns about — "a two-line chip strip under a short tile changes
 * nothing about where the next tile goes, so it overlaps it" — is now prevented
 * by {@link galleryCaptionLinesFor} rather than by refusing to wrap at all, and
 * this constant is the floor of that arithmetic rather than its ceiling.
 *
 * The contract it describes is unchanged in spirit: the number is derived BEFORE
 * layout, from data the tile already holds, so what the packer reserves and what
 * the tile paints are one computation.
 */
export const GALLERY_BELOW_CAPTION_HEIGHT = GALLERY_CHIP_ROW_HEIGHT + GALLERY_CAPTION_GUTTER

/** The four orientation keys, including the one `orientationOf` cannot answer. */
type OrientationKey = 'landscape' | 'portrait' | 'square' | 'unknown'

/**
 * The MAXIMUM number of rows a tile's strip may occupy, per density and
 * orientation. `unknown` is the `0/0` case — every video row in the live corpus,
 * and every row PIL failed on — and it takes the SAME two lines as portrait on
 * purpose: a landscape answer would assert a frame the row never carried, and a
 * one-line budget at density `s` would drop two of four tags.
 *
 * Density `s` follows orientation because a landscape tile at 160px is the only
 * case where a second row would buy nothing: the tile is short and wide, and the
 * caption is the one thing under it. `m` and `l` always allow the second row,
 * because at those widths four tags genuinely do not fit on one.
 */
const LINE_BUDGET: Readonly<Record<Density, Readonly<Record<OrientationKey, number>>>> = {
  s: { landscape: 1, portrait: 2, square: 2, unknown: 2 },
  m: { landscape: 2, portrait: 2, square: 2, unknown: 2 },
  l: { landscape: 2, portrait: 2, square: 2, unknown: 2 },
}

/**
 * The chip-count ESTIMATE — NOT the truth, and never was.
 *
 * How many chips the author ASSUMES fit on one line at each density, after that
 * density's chip type size (`GalleryTile.vue` drops to 9px at `s` precisely so
 * two fit where 10px would put the pair over the line). It is the only thing that
 * makes the pre-measure budget a cap rather than a block: `min(budget, needed)`,
 * so four chips at density `l` take one row instead of painting a second, empty
 * row of plate.
 *
 * ── WHY IT IS AN ESTIMATE AND NOT A SOURCE OF TRUTH ───────────────────────────
 * Measured in Chromium at 1440x900, `below`, 90 tiles / 344 chips: 66/90 tiles
 * clipped at `s`, 42/90 at `m`, 69/90 at `l`, worst case 1 of 4 chips visible,
 * and `declaredLines -> paintedRows` correct for 21 of 87 tiles. A count cannot
 * be right, and the reason is structural rather than a bad constant:
 *
 *   • the width it is compared against is the density TARGET (160/220/300px),
 *     while the painted line is laid out in the REAL track — 277px at `l`;
 *   • a chip is as wide as its TEXT, so `kono_subarashii_sekai_ni_shukufuku_wo!`
 *     is ~150px and `1girl` is ~40px. `ceil(chips / 4)` cannot tell them apart.
 *
 * So it survives ONLY as the first-paint fallback, which is still worth having:
 * `galleryCaptionLinesFor` answers before a single tile has been laid out, so the
 * wall is never blank while the observer warms up. From then on
 * {@link galleryCaptionHeightFor} prefers the tile's measured strip height, and
 * this table never decides a reservation that has been measured. Do not add a
 * density here expecting the strip to follow — add a measurement instead.
 */
const CHIPS_PER_LINE: Readonly<Record<Density, number>> = { s: 2, m: 3, l: 4 }

/**
 * The rows a tile's tag strip occupies: its line BUDGET capped by the rows its
 * own chips actually need. Pure, total, and BEFORE any layout.
 *
 * @param chipCount How many slots `pickPriorityTags` resolved — not how many tags
 * the row has. A post with no artist has three slots, and a post with no general
 * tag may have fewer still, so the budget follows the slots and not the CSV.
 */
export function galleryChipLines(
  density: Density,
  orientation: Orientation | undefined,
  chipCount: number,
): number {
  const chips = Math.max(0, Math.trunc(chipCount))
  if (chips === 0) return 0
  return Math.min(LINE_BUDGET[density][orientation ?? 'unknown'], Math.ceil(chips / CHIPS_PER_LINE[density]))
}

/**
 * The rows the CAPTION occupies. It is the strip's rows, and ONLY the strip's
 * rows.
 *
 * ── OWNER DECISION 2026-10-14: NO MEDIA-TYPE BRANCH ANY MORE ──────────────────
 * This used to be `type === 'video' ? 1 : stripLines`, because legacy's ternary
 * (`gallery.js:392`) made the format LABEL and the tag strip mutually exclusive —
 * a clip painted `▶ EXT` in place of its chips, so its caption was one row
 * whatever the strip's budget was. The owner reversed that: a video tile shows
 * its tags exactly like a photo tile, and the format name keeps its own place in
 * the top-right badge. So the two are no longer in competition and this function
 * has nothing left to branch on — a clip now reserves its REAL strip height.
 *
 * What survives is the normalisation, and it is still the one place it happens:
 * `galleryCaptionLinesFor` (which the grid reserves from) and the tile (which
 * paints from) both go through here, so a negative or fractional row count
 * cannot be answered two different ways.
 */
export function galleryCaptionLines(stripLines: number): number {
  return Math.max(0, stripLines)
}

/**
 * The rows one row of the corpus reserves, from the same three facts the tile
 * reads. This is the grid's half of the contract: it is the function
 * `MasonryOptions.extraHeights` is built from, so a reserved height and a
 * painted height cannot be two different answers to one question.
 *
 * The `(density, item)` signature is load-bearing — `GalleryGrid.vue` calls it
 * positionally and nothing here may change its shape — and `item.type` is no
 * longer read by either half.
 */
export function galleryCaptionLinesFor(density: Density, item: GalleryFile): number {
  return galleryCaptionLines(
    galleryChipLines(density, orientationOf(item.width, item.height), pickPriorityTags(item).length),
  )
}

/**
 * The reserved box for a caption of `lines` rows, in CSS pixels. `0` for an
 * empty caption, so a tile with nothing to say carries no dead band.
 *
 * THIS IS THE ESTIMATE, not the reservation. {@link galleryCaptionHeightFor} is
 * what the wall and the tile both call; this is only its fallback branch.
 */
export function galleryCaptionHeight(lines: number): number {
  const rows = Math.max(0, Math.trunc(lines))
  if (rows === 0) return 0
  return GALLERY_BELOW_CAPTION_HEIGHT + (rows - 1) * GALLERY_CHIP_ROW_HEIGHT
}

/**
 * The caption's box: the tile's MEASURED painted strip height when there is one,
 * the {@link galleryCaptionHeight} ESTIMATE otherwise.
 *
 * One function, called by both halves of the mechanism — `GalleryGrid` builds
 * `extraHeights[i]` from it and `GalleryTile` paints `captionHeight` from it — so
 * "what the packer reserved" and "what the tile drew" cannot become two answers
 * to one question. That is the whole contract; the arithmetic below is the easy
 * part.
 *
 * Three branches, and each one exists for a measured reason:
 *
 *   - `rows === 0` → `0`, ALWAYS. A tile whose tags are all `META_TAGS` (~96% of
 *     the live corpus, `src/app/config.py:43`) has no strip, and a stale or
 *     premature reading must not conjure a dead band under it.
 *   - a measurement that is not a positive finite number → the ESTIMATE. `0` is
 *     what `happy-dom` reports and what a `display: none` ancestor reports, and
 *     reading it as "the strip is zero tall" would reserve nothing and clip
 *     every chip — the exact defect being fixed.
 *   - otherwise → `measured + GALLERY_CAPTION_STRIP_MARGIN`, because a box does
 *     not include its own margin.
 */
export function galleryCaptionHeightFor(
  measuredStripHeight: number | undefined,
  estimatedLines: number,
): number {
  const rows = Math.max(0, Math.trunc(estimatedLines))
  if (rows === 0) return 0
  if (
    measuredStripHeight === undefined ||
    !Number.isFinite(measuredStripHeight) ||
    measuredStripHeight <= 0
  ) {
    return galleryCaptionHeight(rows)
  }
  return measuredStripHeight + GALLERY_CAPTION_STRIP_MARGIN
}

/**
 * The ONE resolver. Total: every `unknown` maps to one of the three modes, and
 * every non-`card` answer is `simple`.
 *
 * Strict on purpose, in both directions:
 *
 *   - `isGalleryStyleMode` is case-sensitive and exact, so `'Card'`, `'below '` and
 *     `'true'` are NOT modes. A settings.json hand-edited to `'Card'` renders the
 *     default rather than a mode the settings page never offers.
 *   - `raw === true` is an identity test, not a truthiness test, so `'true'`, `1`
 *     and `{}` — all reachable from a hand-edited file — do NOT become `card`.
 *
 * @param raw The `show_gallery_tags` value, straight off the wire.
 */
export function resolveCardStyleMode(raw: unknown): GalleryStyleMode {
  if (isGalleryStyleMode(raw)) return raw
  if (raw === true) return 'card'
  return DEFAULT_CARD_STYLE
}

/** The one holder. Module-scoped so a remount re-reads it instead of re-fetching. */
const mode = ref<GalleryStyleMode>(DEFAULT_CARD_STYLE)

let inflight: Promise<void> | null = null
let loaded = false

/** `/api/settings` is a response we do not own, so every field is optional. */
type SettingsPayload = Record<string, unknown> | null

export interface GalleryCardStyleReader {
  /** The resolved mode. Reactive: one flip when the answer lands, never per tile. */
  readonly cardStyle: Ref<GalleryStyleMode>
  /** Kick the single load. Safe to call from many components and many times. */
  ensureCardStyle(): Promise<void>
}

/**
 * The view's handle on the setting.
 *
 * `cardStyle` is exposed as a `Ref`, not a `ComputedRef` snapshot, so a component
 * that mounts while the request is in flight still re-renders when it lands. It is
 * the ONLY reader of `mode`; nothing in the gallery writes it, and the writer is
 * `settings/stores/useSettingsStore.ts:112` on the other side of the app.
 */
export function useGalleryCardStyle(): GalleryCardStyleReader {
  function ensureCardStyle(): Promise<void> {
    if (loaded) return Promise.resolve()
    if (inflight !== null) return inflight
    inflight = (async (): Promise<void> => {
      try {
        const raw = await requestJson<SettingsPayload>('/api/settings')
        // A body that is not an object (`null`, an array, a bare string) has no
        // such key. `raw?.[CARD_STYLE_KEY]` is `undefined` for all of them, which
        // is the absence case, which is `simple` — the same answer, not a guess.
        mode.value = resolveCardStyleMode(raw?.[CARD_STYLE_KEY])
      } catch {
        // Offline, 401, 403, a 500, or a body that is not JSON. All four are the
        // same event from this module's point of view: no readable preference, so
        // keep `simple`. Nothing is retried — a second attempt per render is how a
        // missing endpoint becomes a request storm.
      } finally {
        loaded = true
        inflight = null
      }
    })()
    return inflight
  }

  return { cardStyle: mode, ensureCardStyle }
}

/**
 * Drop the cache. For tests, and for the future "the reader changed in another
 * tab" invalidation the KB records as missing — a `storage` event would call this
 * and re-run {@link useGalleryCardStyle}'s load. Mirrors `resetCategoryMap()`.
 */
export function resetGalleryCardStyle(): void {
  mode.value = DEFAULT_CARD_STYLE
  loaded = false
  inflight = null
}
