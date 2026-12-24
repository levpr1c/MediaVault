<script setup lang="ts">
// One gallery tile — a single packed box holding the picture button, the
// blurred copy of the thumbnail behind it, and the metadata strip beside them.
//
// ── THREE PEERS, AND WHY ────────────────────────────────────────────────────
// `TileBackdrop` (paint), `button.gv-tile__hit` (the photograph and the viewer)
// and `.gv-meta` (the caption and its chips) are SIBLINGS inside this tile. They
// cannot be nested: the chips are `<button aria-pressed>`s and the picture is a
// `<button>` too, and a button inside a button is invalid per the HTML content
// model. The `role="listitem"` container is what holds them together, and
// `data-path` on it is the identity the wall resolves a tile by.
//
// The backdrop layer is a direct child of that container and a SIBLING of the
// picture button — the same shape as legacy's `.file-card`, whose
// `.file-card-body` holds the blur and whose `.file-card-content` holds
// everything legible (`mediavault.css:106-124`). Nothing in this file lays out
// that layer; it bleeds 30px past the packed box and is clipped by the
// `overflow: hidden` below.
//
// ── WHO SIZES THIS ──────────────────────────────────────────────────────────
// The packer (`masonry.ts`) already spent the span: `Placement.width` and
// `Placement.height` arrive here as numbers and are written straight into the
// inline style. This component performs NO layout arithmetic and never measures
// anything. In particular there is deliberately NO `aspect-ratio` here: the box
// is sized at the CAPPED ratio (`getThumbRatio`), which is what makes the 9:21
// top-crop work. Letting the image's own intrinsic ratio drive the box instead
// un-crops the 9:120 strip and silently hands control back to the image.
//
// ── THE TRANSFORM PLUMBING ───────────────────────────────────────────────────
// `transform` carries the placement. A hover rule in a stylesheet CANNOT
// outrank an inline declaration, so publishing the placement as an inline
// `transform: translate3d(x, y, 0)` would make the `:hover` rule a silent
// no-op — the tile would not move and no screenshot would ever show it. The
// placement is therefore published as the two `--gv-x` / `--gv-y` custom
// properties, and the transform is declared in the stylesheet once, where
// `:hover` and the entrance keyframe can both compose with it. Todo 10 (hover
// preview) inherits this and must not add a third mechanism.

import { computed, type ComponentPublicInstance, type CSSProperties } from 'vue'

import type { GalleryStyleMode } from '@/shared/galleryCardStyle'
import { isSfwMasked } from '@/shared/sfw'
import { FALLBACK_CAT_COLORS } from '@/shared/color'
import { tagChipWash, type ChipTheme } from '@/shared/tagChipStyle'
import { uiTheme } from '@/shared/themeSource'
import { isSelected as isTagSelected, toggleTag as toggleSelectedTag } from '@/shared/tagSelect'

import { originalUrl, previewUrl } from '../core/data/media'
import type { Placement } from '../core/layout/masonry'
import { planLongPagePan } from '../core/preview/long-page-pan'
import { useHoverPreview } from '../core/preview/use-hover-preview'
import type { Density, Fit, GalleryFile } from '../core/types'
import {
  orientationOf,
  pickPriorityTags,
  type Orientation,
  type PriorityTag,
} from './use-gallery-priority-tags'
import { decodeTagEntities } from './use-gallery-sidebar-groups'
import {
  DEFAULT_CARD_STYLE,
  galleryCaptionHeightFor,
  galleryCaptionLines,
  galleryChipLines,
} from './use-gallery-card-style'
import TileBackdrop from './TileBackdrop.vue'
import { t } from './gallery-i18n'

const props = withDefaults(defineProps<{
  /** The row this tile renders. Never a subset — the grid passes `paged`. */
  item: GalleryFile
  /** Absolute box from the packer, in container-local pixels. */
  placement: Placement
  /** `'cover'` in masonry, the store's `fit` in fixed mode. */
  fit: Fit
  /** True for the first `min(24, columns)` tiles in DOM order. */
  priority: boolean
  /** The seed's flat `tag -> #rrggbb` map, for `--gv-meta-colour`. */
  categories: Readonly<Record<string, string>>
  /**
   * Where the strip goes — `card` (permanent overlay), `simple` (hover / keyboard
   * focus only) or `below` (a caption under the box). Resolved ONCE per SPA by
   * `use-gallery-card-style` and threaded down from `GalleryGrid`, because the
   * `below` mode's height has to reach the packer and only the grid can do that.
   *
   * It DEFAULTS to the shipped default (`src/app/config.py:186` ships `False`,
   * which means `simple`) rather than being required, so a tile mounted without it
   * — a unit harness, a future seam — renders the mode that draws nothing at rest
   * instead of permanently overlaying chips the caller never asked for.
   */
  cardStyle?: GalleryStyleMode
  /**
   * The store's column density, threaded down by `GalleryGrid` beside `cardStyle`.
   * It decides how many chips fit on one line, so a tile that guessed it would
   * paint a second row the packer never reserved — the exact overlap the caption
   * reservation exists to prevent.
   *
   * It DEFAULTS to `'m'`, which is the store's own default
   * (`stores/useGallery.ts`'s `prefs.density`), so a tile mounted without it —
   * a unit harness, a future seam — budgets exactly as a default wall would.
   */
  density?: Density
  /**
   * The tile's OWN painted strip height, in CSS pixels, as last measured by
   * `use-gallery-caption-measure`. `undefined` until the first measurement lands,
   * and for a tile mounted outside a wall — which is why the caption falls back
   * to the pure estimate rather than to nothing.
   */
  stripHeight?: number
  /**
   * Function ref for this tile's `.gv-chips`, handed down by `GalleryGrid`.
   *
   * It is a FUNCTION and not a `Ref` because `<script setup>` auto-unwraps a ref
   * in the template, so binding the ref object itself would hand Vue the element
   * — the same reason `GalleryGrid.setWall` exists for the wall. A function
   * covers all three transitions: Vue calls the old one with `null` on unmount,
   * with the new element when the tile is re-keyed by `path`, and with the
   * element on mount.
   *
   * OPTIONAL so a tile mounted on its own — a unit harness, a future seam — is
   * simply unmeasured rather than broken. `null` is the same as absent, and is
   * what `GalleryGrid` binds in the two overlay modes: swapping the binding makes
   * Vue call the previous ref with `null`, which unregisters every strip.
   */
  stripRef?: ((element: Element | null, path: string) => void) | null
  /**
   * The OUTGOING photo, as a URL — non-null only while a page flight is in the
   * air. It is the picture the card is LEAVING, rendered as `.gv-ghost` over the
   * live `<img>` inside `.gv-media`, so the swap of `src` underneath it is a soft
   * picture dissolving into another soft picture instead of a cut between two.
   *
   * It is the OUTGOING preview and never the arriving one: `mergeSlots` stamps the
   * photograph that was in this slot a frame before the swap. A ghost sourced from
   * the arriving picture would fade from an image into itself and the swap would
   * read as a cut — pass 2 shipped exactly that.
   *
   * Nothing is published to the tile as a custom property any more. The old
   * `--gv-veil-image` / `.gv-tile::after` pair covered the WHOLE card, which is the
   * opposite of "the photograph recedes inside a static card", and it has been
   * removed with this element's reinstatement.
   *
   * Optional because a tile mounted outside a wall — a unit harness, a future
   * seam — has no flight and therefore no ghost to keep.
   */
  ghostSrc?: string | null
  /**
   * The PRE-BAKED DEFOCUS of the same outgoing picture — a URL, non-null only
   * while a page flight is in the air.
   *
   * It is an ordinary `<img>` over a small AVIF (`/api/thumbnail?…&blur=16`), and
   * the flight ramps nothing but its `opacity`. That is the whole point: a live
   * `filter: blur()` inside a box that animates is re-rastered every frame and cost
   * this gesture two thirds of its frames, while a decoded bitmap is free to
   * composite. The endpoint (`routes/media.py`, `services/thumbnail.py`) bakes it
   * under its own cache key, so it never aliases the sharp thumbnail.
   *
   * Stamped by `use-grid-transition` in `leave` and left alone through `morph` (see
   * `TransitionSlot.blurSrc`), cleared on landing — so the node's life is exactly
   * the flight's. `null` under `prefers-reduced-motion`, where the composable never
   * enters a phase at all.
   */
  blurSrc?: string | null
}>(), {
  cardStyle: DEFAULT_CARD_STYLE,
  density: 'm',
  ghostSrc: null,
  blurSrc: null,
})

const emit = defineEmits<{
  /** The tile was activated. The GRID owns `paged`, so it owns the lightbox call. */
  open: [index: number]
}>()

/**
 * A resolved slot plus the string the reader sees. `tag` is untouched — it is the
 * identity, the `:key`, and the only member anything filters on — so the decode
 * lives here, on the way to the label, and never inside {@link pickPriorityTags}.
 */
interface PaintedChip extends PriorityTag {
  /** {@link decodeTagEntities} of {@link PriorityTag.tag}. Render-only. */
  readonly label: string
}

/**
 * The strip's four NAMED slots — artist, copyright, character, and the most
 * popular general tag on the same post — in that render order, with every slot
 * the post could not fill simply ABSENT.
 *
 * This used to be "the first `MAX_CHIPS = 5` renderable segments of the CSV",
 * which on the live corpus is `1girl`, `absurdres` and `3d` on ~96% of cards
 * while `shexyo` and `bleach` — the two tags that actually identify the post —
 * lose to them by position. The picker is `use-gallery-priority-tags.ts` and it
 * carries the reasoning; what this file owns is the WIRING: no local CSV split,
 * no second copy of the `META_TAGS` gate, no cap, and no `isVideo` branch — a
 * video tile's chips are chosen by exactly the same call as an image tile's.
 *
 * ── AND WHY THE LABEL IS THE KEY WITH ITS ENTITIES RESOLVED ───────────────────
 * The corpus carries scraper escapes inside the key — `lana&#039;s_mother_(pokemon)`
 * — and this strip used to print them. Decoding is what makes them readable;
 * `tagDisplayName` is deliberately NOT applied, because that one also collapses
 * underscores and drops the trailing qualifier, and both are part of what this
 * strip has always painted. The decode is the same helper the sidebar chip takes.
 */
const chips = computed<readonly PaintedChip[]>(() =>
  pickPriorityTags(props.item, props.categories).map((slot) => ({
    ...slot,
    label: decodeTagEntities(slot.tag),
  })),
)

/** The row's own pixels. `undefined` for `0/0`, which is UNKNOWN, not square. */
const orientation = computed(() => orientationOf(props.item.width, props.item.height))

/**
 * How many rows the strip is ESTIMATED to occupy: the `(density, orientation)`
 * budget, capped by the rows its own slots need. Published as `data-chip-lines`.
 *
 * This is the PRE-MEASURE answer and nothing more — the stylesheet does not clamp
 * to it, and `captionHeight` prefers the measured strip height. It survives
 * because it is the only answer available before a single tile has been laid out.
 */
const stripLines = computed<number>(() =>
  galleryChipLines(props.density, orientation.value, chips.value.length),
)

/** The `type` column's domain is `image | video`. It selects the BADGE, nothing else. */
const isVideo = computed(() => props.item.type === 'video')

/**
 * The rows the caption is ESTIMATED to paint: the strip's own estimate, with no
 * media-type branch. A clip reserves the same rows as a photo tile.
 *
 * It was `galleryCaptionLines(props.item.type, …)` until the owner reversed
 * legacy's mutual-exclusion ternary on 2026-10-14 — see `galleryCaptionLines` for
 * the decision.
 */
const captionLines = computed<number>(() => galleryCaptionLines(stripLines.value))

/**
 * `--gv-meta-colour` for one slot: the FAMILY TOKEN first, the server's hex as
 * its fallback. Token first is the whole point — `--cat-artist` … `--cat-meta`
 * are the build's live tag palette (`mediavault/style.css:97-101`, with light
 * overrides at `:180-184`) and they are correct for a tag the taxonomy knows
 * without asking the endpoint for it. The hex stays as the fallback so a family
 * the token layer does not cover still paints with the colour the server sent,
 * and the final `white` is the chip's own neutral for an uncategorised tag — a
 * colour is never invented here, because a fabricated one reads as a real tag
 * taxonomy the endpoint never returned.
 *
 * Built by TEMPLATE, never as five literals: one name per family would make the
 * token list a second, competing list of priorities (`MediaVaultCatTokens`).
 */
function slotPaint(slot: PriorityTag): string {
  return `var(--cat-${slot.family}, ${slot.colour ?? 'white'})`
}

/**
 * THE TILE CHIP IS THE SIDEBAR CHIP (owner, 2026-11-14: «чипс из сайдбара был
 * точно такой же, как чипс тега в гриде… точь-в-точь по коду просто идентичны»).
 *
 * The paint used to be a CSS formula of the tile's own — `color-mix(… 50%, white)`
 * over a hardcoded `rgba(6,8,12,0.88)` scrim — while the sidebar went through the
 * shared `tagChipWash`. Two formulas meant two colours, two contrast floors and
 * the light-theme bug the owner photographed. There is now ONE call:
 * `tagChipWash(hex, selected, CHIP_ALPHA, uiTheme)`, the same helper and the same
 * alpha the sidebar uses, so the pair cannot drift again.
 *
 * The BOX stays in CSS (`.gv-chip`): `padding`, `font-size`, `line-height` and
 * `border-radius` are what `GALLERY_CHIP_ROW_HEIGHT` and the packer reserve, and
 * this change is about the paint, not the geometry.
 *
 * The hex is resolved here because `tagChipWash` parses a colour, and the strip's
 * `--cat-*` fallback is a CSS variable it cannot read: the seed's hex is used when
 * the payload has one, else the shared fallback map for the family.
 */
function chipPaint(slot: PriorityTag): CSSProperties {
  const hex = slot.colour ?? FALLBACK_CAT_COLORS[slot.family] ?? '#888888'
  // Gallery Obsidian: every tile chip — `below`, `card`, `simple` — takes the
  // sidebar's exact inline paint (`sidebarChipPaint`): tagChipWash at 0.12 plus
  // the 0.5px text stroke that gives the sidebar its weight and contrast. The
  // box geometry stays the tile's own (pinned by the caption packer); only the
  // paint is unified. Other routes/themes keep the old branch below.
  if (typeof document !== 'undefined' && document.documentElement.dataset.gvTheme === 'obsidian') {
    const wash = tagChipWash(hex, isTagSelected(slot.tag), 0.12, uiTheme.value)
    return {
      color: wash.color,
      background: wash.background,
      WebkitTextStroke: wash.WebkitTextStroke,
    }
  }
  // ── WHERE THE SIDEBAR'S PAINT IS CORRECT, AND WHERE IT IS NOT ───────────────
  // The owner asked for the tile chip to be «точь-в-точь» the sidebar chip, and in
  // `below` it now is: the caption plate is `--v2c-surface`, the ground is a known
  // token, and the shared helper measures the ink against exactly that.
  //
  // `card` and `simple` are a DIFFERENT ground: the chip composites over a 72%
  // scrim on top of a PHOTOGRAPH, and the photograph can be anything. Measured
  // with the helper's ink there: 2.59:1 at one chip row and 1.01:1 at four —
  // because the helper lifts a colour to clear a dark GROUND, while the old
  // formula mixed 50% toward WHITE, which is what survives an arbitrary photo.
  // So those two modes keep that formula in CSS, and only the family token is
  // handed down here. This is not drift: it is the one difference the ground
  // forces, and `GalleryTileCaptionLegibility.test.ts` measures both paths.
  if (props.cardStyle !== 'below') return {}
  const wash = tagChipWash(hex, isTagSelected(slot.tag), 0.12, uiTheme.value)
  return { color: wash.color, background: wash.background }
}

/**
 * The uppercase extension in a video tile's format badge, parsed off `name`
 * the way `gallery.js:381` does — `(file.name || '').split('.').pop()`.
 *
 * `EXT` is the fallback for a name with no dot, and it is also the only form
 * this can take if the wire ever stops carrying one: `GalleryFile` has no `ext`
 * column and no `mime` to fall back on (`types.ts:41`), so the filename is the
 * only place an extension exists at all. Rendering the real one rather than the
 * literal word keeps the badge saying which format the clip is — which is the
 * whole reason the reference spells it out (`gallery.js:392`).
 *
 * It is NO LONGER the caption's text: since 2026-10-14 it lives in the top-right
 * badge, and the tag strip is not replaced by it.
 */
const extension = computed(() => (props.item.name.match(/\.([^.]+)$/)?.[1] ?? 'EXT').toUpperCase())

/** The preview `<img>` stays mounted for the life of the tile; nothing swaps its `src`. */
const source = computed(() => previewUrl(props.item))

/**
 * ── SFW MODE: THE TILE IS THE VIEWER'S DOOR, NOT ITS OWN REVEAL ─────────────
 * When the shared switch is on and THIS path has not been revealed, the tile
 * draws no plate of its own and its activation is UNCHANGED: it opens the
 * lightbox, exactly as it always did, and the photograph inside that viewer is
 * masked in turn. But the reveal itself is ONE state for the FILE (2026-11-29):
 * a plate pressed here unmasks the same file in the viewer, and a plate pressed
 * there unmasks this tile. See `shared/sfw`'s header.
 *
 * WHY THE REVEAL IS NOT HERE ANY MORE. It used to be: the first activation
 * lifted the mask instead of opening the viewer. Two consequences killed that.
 * The owner's report — «при нажатии на фото открывается лайтбокс, но фото в нём
 * тоже блюр» — is the interaction: the PICTURE is the door to the viewer and the
 * «Show photo» plate is the thing that reveals the tile in place. And a plate
 * with its own `<button>` cannot live inside this cell: the cell's own controls are
 * buttons too (the picture, the chips), HTML forbids a button inside a button, and
 * a `<span role="button">` would be a fake control with no keyboard activation and
 * no tab stop. So the plate is a real button rendered by `GalleryGrid.vue` over the
 * packed cell, a SIBLING of this element and keyed by `path`, and this file keeps
 * only the mask it paints.
 *
 * Read from the shared module directly (not a prop) for the same reason
 * `density` / `cardStyle` are threaded and the store is not: the switch is one
 * global value, and thirty tiles must not each hold a stale copy of it.
 */
const sfwMasked = computed<boolean>(() => isSfwMasked(props.item.path, 'tile', props.item.rating ?? null))

/** One activation, one meaning: open this tile in the shared lightbox. */
function onActivate(): void {
  emit('open', props.placement.index)
}

/**
 * ── A CHIP CLICK IS NOT A TILE CLICK (2026-11-09, refocused 2026-11-10) ──────
 * The owner's rule: «нажал на тег — … плюс тег выделяется … Можно выбрать
 * несколько». So a click on a caption chip must not open the viewer — a reader
 * picking two chips off two tiles would otherwise be thrown into the lightbox on
 * the first one.
 *
 * Since 2026-11-10 it also FILTERS THE WALL IN PLACE, and that is the owner's
 * correction: «ПРИ ВЫБОРЕ ТЕГОВ, ПОИСК ДОЛЖЕН ПО ЛОКАЛЬНОЙ ГАЛЕРЕЕ ДЕЛАТЬСЯ, А НЕ
 * ЧЕРЕЗ SEARCH». This tile writes the SHARED selection and nothing else; the
 * mirror in `use-gallery-tag-selection.ts` carries it into the store's tag filter,
 * which is the one input to `filtered`. Writing the store from here would be a
 * second owner for one filter and would drag Pinia into a component that today
 * takes props only.
 *
 * TWO REASONS THE CLICK CANNOT REACH THE TILE, AND BOTH MATTER. The chips are not
 * INSIDE the picture button any more (that nesting was invalid HTML — see the
 * template), so their click never reaches it in the first place; `.stop` keeps
 * that true as a statement of intent rather than as the mechanism, and it is what
 * would still be correct if a container-level handler ever appeared.
 */
function onChipClick(tag: string): void {
  toggleSelectedTag(tag)
}

/**
 * `--gv-bg-pos` per orientation, verbatim from `mediavault.css:138-140` — the same
 * three positions `TileBackdrop` publishes for the layer beneath the photograph.
 *
 * It is a SECOND literal because a custom property inherits DOWN the tree and not
 * sideways: the backdrop element that publishes it is a SIBLING of `.gv-media`, so
 * the blurred copy inside the media box cannot read what that element wrote.
 * Publishing the SAME two names from the SAME `source` computed is the fix, and
 * `GalleryTileCaptionBlurSurface` pins the two maps equal by reading both files,
 * so the duplication cannot drift into two different background positions.
 */
const BACKDROP_POSITION: Readonly<Record<Orientation, string>> = {
  landscape: 'center bottom',
  portrait: 'right center',
  square: 'center',
}

/**
 * The two custom properties the media box's `::before` — the blurred copy of this
 * tile's own photograph that the tag strip sits on — reads as its background.
 *
 * Nothing is fetched twice: the URL is the `source` the preview `<img>` already
 * requests, so it is one entry in the HTTP cache and one decode, consumed by two
 * elements. An empty `source` publishes NOTHING rather than `url("")`, which
 * browsers resolve against the document URL and would turn into a spurious
 * request — the same reason `TileBackdrop` mounts with `v-if="source"`.
 */
const backdropSource = computed<Record<string, string>>(() => {
  if (source.value === '') return {}
  const known = orientation.value
  return {
    '--gv-backdrop-image': `url("${source.value}")`,
    ...(known === undefined ? {} : { '--gv-bg-pos': BACKDROP_POSITION[known] }),
  }
})

/**
 * The hover `<video>`'s source. Deliberately NOT `originalSrc`: that ref only
 * becomes set once an original has DECODED, and a video tile never decodes one —
 * the video element is its own hover layer. Binding it there would mount a video
 * with no source at all.
 */
const hoverSource = computed(() => originalUrl(props.item))

/**
 * Todo 10. `useHoverPreview` owns the dwell timer, the staleness token, the
 * page-wide decode cap and the video lifecycle; this file only binds the five
 * members it returns. It is called from `setup()` so its unmount teardown is
 * registered with THIS component.
 */
const { originalSrc, originalState, videoActive, setVideo, setTile } = useHoverPreview({ item: () => props.item })

/**
 * Template refs are auto-unwrapped in `<script setup>`, so a `:ref` binding needs
 * a function to write through rather than the ref object itself.
 * `GalleryGrid.setWall` uses the same pattern for the wall element.
 */

/**
 * ── THE LONG-PAGE PAN (2026-11-23) ──────────────────────────────────────────
 * OWNER: «навёл на мангу в гриде — и она прокручивается, типа как предпросмотр
 * видео». A still taller than 21:9 was centre-cropped by the server, so its tile
 * shows the first slice of a page and nothing else. While a pointer rests on it,
 * the ORIGINAL pans from its top to its bottom and back, slowly, on a loop.
 *
 * IT REUSES THE HOVER PIPELINE RATHER THAN ADDING A LOADER. `planLongPagePan`
 * decides "is this a page, how far, how long"; everything that gets the bytes
 * there — the 200ms dwell, the staleness token, the crossfade, the page-wide
 * decode cap — is `useHoverPreview` and `OriginalRegistry` unchanged. The pan is
 * therefore only ever visible while `data-state === 'ready'`, which is the same
 * condition that paints the full-resolution layer: no second trigger, no second
 * decode, and the six pinned hover semantics are untouched by construction.
 *
 * IT IS ANIMATION, NOT LAYOUT. The distance and the duration are two custom
 * properties; the travel itself is one `@keyframes` on `transform: translate3d`
 * in the sheet below, inside a `prefers-reduced-motion: no-preference` gate, so
 * a reduced-motion reader keeps the static crop and the browser never animates
 * `top`, `object-position` or `filter`.
 *
 * `null` — no attribute, no properties, no animation — for a video, a normal
 * picture, `0/0`, `fixed` + `contain` (the whole file already fits) and an
 * overflow of zero. The returned plan is pure arithmetic over the `Placement`,
 * so this performs no measurement and adds no ResizeObserver to the wall.
 */
const pan = computed(() =>
  planLongPagePan(props.item, props.placement.width, props.placement.height, props.fit),
)

/**
 * The original layer's visibility is the CSS projection of one state value, so
 * the fade is a pure `opacity` transition on a node that already exists and is
 * already the size of its box. No `transform` is written here: the placement
 * transform and J5/J6 own that property on `.gv-tile`, and a third writer for
 * `transform` on the media box is exactly what the file header warns against.
 *
 * The two `--gv-pan-*` properties are written here rather than on `.gv-tile`
 * because they describe THIS layer and a custom property inherits down the tree
 * — the same reason `.gv-media` publishes the backdrop pair for its own
 * `::before`. They are plain numbers in `px` / `ms`, never a transform: the
 * animation below is the only writer of `transform` on this element, which is
 * what keeps the pan on the compositor.
 */
const originalStyle = computed<Record<string, string>>(() => {
  const plan = pan.value
  return {
    objectFit: props.fit,
    objectPosition: 'top',
    ...(plan === null
      ? {}
      : {
          '--gv-pan-distance': `${plan.distancePx.toFixed(2)}px`,
          '--gv-pan-duration': `${Math.round(plan.durationMs)}ms`,
        }),
  }
})

/**
 * The reserved caption row: `0` in `card` / `simple`, and in `below` exactly what
 * `GalleryGrid` handed the packer as `extraHeights` for THIS tile.
 *
 * `galleryCaptionHeightFor` is that agreement: it returns the tile's MEASURED
 * strip height when `stripHeight` carries one, and the pure
 * `galleryCaptionHeight(lines)` estimate otherwise. The grid calls the same
 * function through `captionHeightForPath` when it builds `extraHeights`, so the
 * box cannot be shorter than the space the next tile was placed after — nor
 * longer, which would be a dead band. A tile with nothing to say reserves `0`
 * either way.
 */
const captionHeight = computed<number>(() =>
  props.cardStyle === 'below'
    ? galleryCaptionHeightFor(props.stripHeight, captionLines.value)
    : 0,
)

/**
 * Write the strip element up to whoever is measuring. Called by Vue with the
 * element on mount, with `null` on unmount, and with the new element when the
 * tile is re-keyed — so it never observes anything itself and cannot leak one.
 */
function setStrip(element: Element | ComponentPublicInstance | null): void {
  const target = element instanceof HTMLElement ? element : null
  props.stripRef?.(target, props.item.path)
}

/**
 * `below` only — the IMAGE box's height, and `0` in the two overlay modes where
 * `.gv-media` IS the tile box.
 *
 * It is `props.placement.height`: the same number `mediaStyle` writes onto
 * `.gv-media` and `metaStyle` writes as the caption's `top`. One number read
 * three times, so the backdrop's bound, the image's box and the caption's top
 * edge cannot drift apart.
 *
 * `TileBackdrop` needs it because in this mode the TILE is taller than its
 * image, so a backdrop bounded by the tile is a blurred layer sitting under a
 * text row. `0` — passed rather than omitted — is what keeps `card` / `simple`
 * on the tile-sized, fully bleeding backdrop their overlay strips need.
 */
const mediaBoxHeight = computed<number>(() =>
  captionHeight.value > 0 ? props.placement.height : 0,
)

/**
 * The tile's own box: the Placement's geometry, and the two custom properties the
 * stylesheet reads off this element.
 *
 * THE FLIGHT'S GEOMETRY IS PUBLISHED HERE, which is what lets `morph` glide at all:
 * `--gv-x` / `--gv-y` plus the inline `width` / `height` are what the phase rule in
 * `GalleryGrid.vue` transitions, and all of them are a function of the Placement
 * alone. Nothing about the photograph is written here any more — the old veil
 * published `--gv-veil-image` and a second `--gv-bg-pos` because its pseudo belonged
 * to this element; that pseudo is gone, and `.gv-media` publishes `--gv-bg-pos` for
 * its own `::before` (custom properties inherit DOWN the tree and never back up, which
 * is why a copy inside the media box could never have read a value written here).
 */
const box = computed<Record<string, string>>(() => ({
  width: `${props.placement.width}px`,
  // OCCUPIED height, not the media height: in `below` mode the caption is a row
  // INSIDE this box, under the picture (`metaStyle` puts it at
  // `placement.height`), and the packer already reserved the same 28px for it
  // through `MasonryOptions.extraHeights`. The two numbers come from one constant
  // (`GALLERY_BELOW_CAPTION_HEIGHT`), so the box cannot be shorter than the space
  // the next tile was placed after.
  height: `${props.placement.height + captionHeight.value}px`,
  '--gv-x': `${props.placement.x}px`,
  '--gv-y': `${props.placement.y}px`,
  // A short, capped stagger so a page change reads as a wave rather than thirty
  // tiles snapping at once. It rides the same entrance animation and is gated by
  // the same reduced-motion block, so it costs no extra behaviour.
  '--gv-enter-delay': `${Math.min(props.placement.index, 24) * 9}ms`,
}))

/**
 * The media box. Its containing block is now the PICTURE BUTTON (`hitStyle` is
 * `placement.height`), so `inset: 0` already stops at the image's bottom edge and
 * the caption row below it is not this box's business any more.
 *
 * The inline `height` in `below` is therefore belt-and-braces rather than the
 * mechanism that used to resolve the over-constrained case (CSS 2.1 §10.6.4 drops
 * `bottom`): it restates the button's own height so a future change to the button's
 * box cannot silently stretch the picture over the caption. One number, two
 * declarations, both from the Placement.
 *
 * It also publishes the backdrop custom properties in EVERY mode, not just `below`:
 * the blurred copy inside this box is generated only for `card` / `simple`, but the
 * `var()`s that read them are on a rule the cascade evaluates regardless, and a
 * `below` tile must not depend on a variable that only some modes publish.
 */
const mediaStyle = computed<Record<string, string>>(() => ({
  ...backdropSource.value,
  ...(captionHeight.value > 0 ? { height: `${props.placement.height}px` } : {}),
}))

/**
 * `below` only. The caption's own top edge is the image's bottom edge, and its
 * height is the reserved row. Both are inline because both come from the
 * Placement, which is the same number the packer used — no second measurement and
 * no rounding disagreement between what is painted and what was reserved.
 */
const metaStyle = computed<CSSProperties>(() =>
  captionHeight.value > 0
    ? {
        top: `${props.placement.height}px`,
        height: `${captionHeight.value}px`,
      }
    : {},
)

/**
 * ── THE PICTURE BUTTON'S BOX (2026-11-09) ───────────────────────────────────
 * `placement.height` and nothing else: the button IS the photograph, so it is
 * exactly the box the packer reserved for the image. In `card` / `simple` that
 * is the whole tile (`captionHeight` is `0` there), and in `below` it stops at
 * the image's bottom edge — the caption row below it is a plate with text on it,
 * not part of the picture, so it is not part of the control either.
 *
 * An inline height rather than `inset: 0` on the tile box, because in `below` the
 * tile is TALLER than its image. The width is 100% in the sheet: the packer gives
 * every tile its column's full width.
 */
const hitStyle = computed<Record<string, string>>(() => ({
  height: `${props.placement.height}px`,
}))

</script>

<template>
  <!--
    ── A CONTAINER, NOT A BUTTON (2026-11-09) ──────────────────────────────────
    This element used to BE the `<button>` that opens the viewer, and the tag
    chips in its caption are `<button aria-pressed>`s. A button inside a button is
    invalid per the HTML content model, and the accessibility tree's answer for it
    is undefined — the same objection that already moved the SFW plate out of here
    and made it a real `<button>` SIBLING (`GalleryGrid.vue`'s `.gv-sfw-reveal`
    cell). So the tile is a `<div role="listitem">` holding three peers:

      1. `TileBackdrop` — the blurred copy of this tile's own thumbnail (paint
         only, `aria-hidden` inside, `pointer-events: none`);
      2. `button.gv-tile__hit` — the photograph. It is the control that opens the
         viewer, it is the Tab stop, and its accessible name is the file name. The
         whole media layer set lives inside it, so the picture is what you press;
      3. `span.gv-meta` — the caption strip, a sibling of the button. Its chips are
         real `<button aria-pressed>`s with stops of their own.

    WHY THAT ORDER: DOM order is Tab order, so the picture comes first (the primary
    action, and the thing a reader lands on when scanning the wall), then the chips
    that belong to it, then — because `GalleryGrid` renders it after the tile — the
    SFW reveal plate for that cell. Reading order is the same: the photograph, the
    tags that describe it, then the control that unblurs it. Putting the plate
    between the two halves of a tile would split one item's content across an
    unrelated control; it looks like a peer of the tile, and in the DOM it is one.

    `role="listitem"` sits on THIS element and no longer replaces a button role. It
    used to sit on the button itself, which meant a screen reader was told "list
    item" where the sighted reader saw a control — the button role was being
    deleted by the listitem role. Both are now true at once, and the wall's
    `role="list"` still has the children it requires.

    The lightbox restores `document.activeElement` on close, which is what a
    focusable element under the pointer is for: the picture button takes that focus
    and `DemoLightboxOverlay` still has something real to restore.
  -->
  <div
    class="gv-tile"
    role="listitem"
    :data-card-style="cardStyle"
    :data-density="density"
    :data-orientation="orientation ?? 'unknown'"
    :data-chip-lines="captionLines"
    :data-path="item.path"
    :data-pan="pan === null ? undefined : 'long'"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
    :style="box"
    :ref="setTile"
  >
    <!--
      The blurred backdrop, FIRST so it paints first. A sibling of `.gv-media`,
      not a child of it: legacy puts `.file-card-bg` beside `.file-card-content`
      inside one body box (`mediavault.css:106-124`) and lets `z-index` 0 / 1
      decide the order, and mirroring that keeps the media layer's own children
      exactly as the hover-swap layer order documents them.

      `source` is the SMALL preview. It is passed rather than recomputed so the
      backdrop and the preview `<img>` below are provably the same bytes.

      `media-height` is `0` in `card` / `simple`, which is the whole of why those
      two modes are untouched: `0` leaves the backdrop sized by its own `inset`
      and bleeding 30px past the tile, exactly as legacy's `.file-card-bg` does,
      and the scrim it sits behind is deliberately over the IMAGE.
    -->
    <TileBackdrop :item="item" :source="source" :media-height="mediaBoxHeight" />

    <!--
      ── THE PICTURE BUTTON ────────────────────────────────────────────────────
      One control, one meaning: open this file in the shared lightbox. It is the
      tile's ONLY Tab stop for the picture and its box is exactly the media box
      (`hitStyle` = `placement.height`), so pressing anywhere on the photograph —
      including the caption band in `card` / `simple`, where the strip is
      `pointer-events: none` over it — lands here.

      `aria-label` is the file name, and it is the tile's accessible name now: the
      `<img>` inside carries `alt=""` + `aria-hidden` because a name said twice is
      noise. `cursor` / `padding` / `border` are neutralised in the sheet so the
      control looks like the photograph it covers and not like a UA button.

      `@click` — and NOT on the container — is what keeps a chip click out of the
      viewer even after the chips stop being descendants of a button.
    -->
    <button
      class="gv-tile__hit"
      type="button"
      :aria-label="item.name"
      :style="hitStyle"
      @click="onActivate"
    >
      <!--
        The media box is sized ENTIRELY by the Placement. `.gv-media` is the stable
        class todo 10's hover composable targets when it mounts the always-present
        original layer underneath this `<img>`.

        It is INSIDE the picture button, so `inset: 0` resolves against that
        button's box — which is the image box in every mode — and the flight's
        `scale()` / `blur()` on this element still move the picture and only the
        picture.

        `pointerenter` / `pointerleave` are attached IMPERATIVELY by
        `useHoverPreview` to the TILE (`setTile`), not bound here, because a coarse
        pointer must end up with no pointer listener at all. The button is a
        descendant, so its pointer events reach the tile by bubbling.
      -->
      <span class="gv-media" :style="mediaStyle">
      <!--
        THE GHOST. The photograph THIS CARD IS LEAVING, painted over the live
        `<img>` for the length of a page flight and faded 1 → 0 across `morph` — the
        "beautiful fade from the old photo to the new one" the owner asked for, and it
        happens under a blur, so what the reader sees is one soft picture dissolving
        into another.

        It is a child of `.gv-media` and NOT a layer over the card. The card is not the
        subject of this gesture: the picture recedes INSIDE a card that does not move,
        so the copy has to be in the same box as the photo it copies — which is also
        what makes it scale and blur with it for free, since the flight's
        `transform` / `filter` are on `.gv-media` itself.

        FIRST among the media box's element children, so `::before` (generated, so it
        is ahead of every node whatever the markup says) stays the first painted
        layer and this one lands at step 6 just above the in-flow preview — above the
        photograph, below the hover original, below the chips. It is
        `position: absolute` for exactly that reason: an in-flow `<img>` here would
        paint in the same step as `.gv-img` and, being earlier in DOM order, would be
        covered by it.

        `object-fit` / `object-position` are the live image's own (`fit` inline,
        `top` crop in the sheet). A ghost cropped differently from the picture it
        covers would shift the moment the swap happened, which is the one artefact a
        crossfade cannot hide.

        `alt=""` plus `aria-hidden`: it is the same content as the preview `<img>`
        below, once. A second announced copy of the filename would be noise, and the
        tile's accessible name comes from the live image.
      -->
      <img
        v-if="ghostSrc"
        class="gv-ghost"
        :src="ghostSrc"
        :style="{ objectFit: fit }"
        alt=""
        aria-hidden="true"
        decoding="sync"
      />

      <!--
        THE PREVIEW. `alt=""` + `aria-hidden` (2026-11-09): the picture button
        wrapping this box carries the file name as its `aria-label`, and this image
        is the visible content of that control. Naming it here as well would
        announce "a.png, a.png" — one name per control.

        It is also no longer the tile's name source; the button's label is.
      -->
      <img
        class="gv-img"
        :src="source"
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        :fetchpriority="priority ? 'high' : 'low'"
        :style="{ objectFit: fit }"
      />

      <!--
        The ORIGINAL layer. Mounted for the life of the tile and never
        re-created — including before anything has loaded. An element created at
        hover time has no box until its first layout, so the fade would start
        from a pop. A `v-if` here would be precisely the on-demand creation this
        avoids, and it would also make `data-state` unobservable while loading,
        which is the state the browser uses to count in-flight decodes.

        Its `src` is withheld until `useHoverPreview` authorises the decode, and
        `undefined` renders as NO attribute — so an unwired tile issues no
        request at all. Binding it later costs nothing: the bytes are already
        decoded and cached by then.

        It sits after the preview in DOM order, so it paints ON TOP of it while
        it is transparent (the preview stays the base layer) and covers it once
        `data-state="ready"` lifts its opacity. The badge and the metadata strip
        carry `z-index` 2 and 1 and therefore still paint above both.

        `decoding="sync"` rather than `async`: the bitmap is already in the
        decode cache when the src lands, so this cannot stall the main thread,
        and it removes the one-frame window where an async decode would let the
        fade start over an empty layer.
      -->
      <img
        class="gv-original"
        :src="originalSrc"
        :style="originalStyle"
        :data-state="originalState"
        alt=""
        aria-hidden="true"
        decoding="sync"
      />

      <!--
        The hover video. `muted` is asserted again by the composable on mount,
        `preload="none"` keeps a tile that is never hovered from buffering, and
        `aria-hidden` keeps a decorative second copy of the tile's content out of
        the accessibility tree — the preview `<img>` already carries the name.
      -->
      <video
        v-if="videoActive"
        :ref="setVideo"
        class="gv-video"
        :src="hoverSource"
        muted
        playsinline
        loop
        preload="none"
        aria-hidden="true"
        tabindex="-1"
      />

      <!--
        THE FORMAT BADGE: play triangle AND extension, one element, top-right.

        OWNER DECISION 2026-10-14, and it reversed legacy. `gallery.js:392` made
        the label and the tag strip MUTUALLY EXCLUSIVE — a clip painted
        `▶ EXT` where its chips would be, on the rationale that four named slots
        over a poster image is noise where a format name is information. The
        owner decided the opposite: a video tile shows its tags exactly like a
        photo tile, AND the format stays visible. Both facts are true at once, so
        they no longer compete for one slot in the caption — the label moved HERE,
        into the badge that already sat at top-right, and the strip below renders
        for clips exactly as it does for images.

        Legacy was not followed here for two reasons, both about what the two
        pieces of information actually are. The tags IDENTIFY the post and are the
        only route to filtering it, so losing them to a format string makes a clip
        unsearchable from the wall; and the format was never competing for the
        caption's space in the first place, because the badge is a different
        corner of the box. The mutual exclusion was a layout consequence that got
        mistaken for a content rule.

        ONE badge, not two overlays: the triangle and the extension are the same
        fact about the same clip, and two boxes at the same corner with two
        backgrounds is one box too many.

        `aria-hidden` is KEPT, and it now covers the extension too. That is a real
        change and it is the intended one: the format is decorative next to the
        preview `<img>`'s own `alt`, which already carries the filename, so reading
        a clip out as "… MP4" on top of its name would be noise rather than
        information. `pointer-events: none` is kept for the same reason it was here:
        the badge is wider now, and it must not swallow any part of the tile's own
        click.

        The triangle is the inline SVG polygon, never the literal glyph
        `gallery.js:392` emits: a text character standing in for an icon is banned
        here, and `U+25B6` additionally font-substitutes on several platforms.
      -->
      <span v-if="isVideo" class="gv-badge" aria-hidden="true">
        <span class="gv-ext">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" focusable="false">
            <polygon points="5,3 19,12 5,21" />
          </svg>{{ extension }}
        </span>
      </span>
      </span>
    </button>

    <!--
      ── THE BAKED DEFOCUS: THE WHOLE PLACE IN THE FRAME, NOT THE PICTURE ────────
      The same photograph out of `/api/thumbnail?…&blur=16` — a small bitmap the
      server bakes under its own cache key — ramped by `opacity` alone across the
      page flight (`ui/GalleryGrid.vue`'s phase rules; the compositor owns the ramp,
      which is why this node can exist at all — see that file's VEIL block for the
      two filters this replaced).

      IT IS A SIBLING OF THE PICTURE BUTTON, NOT A CHILD OF `.gv-media`, AND THAT IS
      THE OWNER'S SECOND COMPLAINT FIXED. «я хочу чтобы не просто фото, а МЕСТО В
      РАМКЕ ПОД ФОТО, блюрилось» — as a child of the media box it took that box's
      `scale(var(--gv-scale))` with it, so the defocused picture contracted to 75 %
      and the ring it opened showed the card's PLATE: a sharp edge around a blurred
      photograph, in every one of the three card styles. A blurred copy that SHRINKS
      can never cover the place the shrinking exposes.

      So the defocus no longer scales. It is `inset: 0` on the TILE — the whole card
      face, `below`'s caption band included — and it stays put while the sharp
      `.gv-media` contracts underneath it. What the reader sees is one continuous
      defocused place: the photograph recedes INTO its own blur, the frame is that
      blur, and there is no seam anywhere because there is only ONE layer.

      WHY NOT A SECOND BLURRED LAYER FOR THE FRAME: two copies of one picture at two
      scales (a contracted one over a full-size one) meet in a visible content step
      at the contracted edge — a picture-inside-a-picture, which is exactly the
      "blurred photo with sharp edges around it" defect one layer further out. One
      composition or none.

      PAINT ORDER: after the button (`z-index: 1`, the same level as `.gv-media` and
      therefore above it by DOM order) and before `.gv-meta` (`1`, later), so the
      chips stay sharp and legible over a defocused place — text is not part of the
      photograph. During `morph` the page changes UNDER this layer, which is the
      point of the beat, and `reveal` fades it away to resolve the arriving picture.

      `object-fit: cover` ALWAYS (never the `fit` prop), and that is deliberate: the
      frame has to be filled by the picture on every side, including the letterbox
      bars of a `contain` cell in `fixed` mode — those bars are the "place in the
      frame" this layer exists to defocus.

      `decoding="async"` and no `loading` hint: the visible page is warmed on idle
      (`warmIdle`), so this is normally a decode-cache hit; when it is not, the layer
      arrives a frame late rather than blocking the swap. `alt=""` + `aria-hidden`
      because it is the same picture twice, once.
    -->
    <img
      v-if="blurSrc"
      class="gv-defocus"
      :src="blurSrc"
      alt=""
      aria-hidden="true"
      decoding="async"
    />

    <!--
      ── THE CAPTION IS A SIBLING OF THE PICTURE BUTTON ──────────────────────────
      It used to live INSIDE `.gv-media`, which is why the media box was both the
      caption's containing block and its clipper (and why `below` needed an
      `overflow: visible` exception). Now it is a peer of the button: the chips are
      `<button aria-pressed>`s, and a button may not be a descendant of a button.

      WHAT THAT COSTS, recorded rather than discovered later:
        · the chips are a SIBLING of the photograph, so they are never inside the
          box that contracts: a page change keeps the tags legible while the
          picture recedes. Their GROUND is not sharp any more (2026-11-15) — the
          flight's baked defocus covers the whole card face, `below`'s caption band
          included, and in that mode `.gv-meta`'s plate goes translucently over it
          (`ui/GalleryGrid.vue`, the caption-wash block);
        · the chips paint above the picture button by `z-index` (`.gv-meta` is 1,
          the button is `auto` at step 6 of this tile's own context) instead of by
          being the last child of the media box. `.gv-badge`'s 2 still sits inside
          the media box's own context, which is where that badge lives.
    -->
    <span class="gv-meta" :style="metaStyle">
      <!--
        ONE strip, for every tile kind. There is no `v-if="isVideo"` here any
        more and there must not be one added back: a clip's chips come from the
        same `pickPriorityTags` call as an image's, are clamped by the same
        `data-chip-lines` budget, and reserve the same caption rows
        (`galleryCaptionLines` takes no media type at all). The format label
        lives in the badge above, so nothing is displaced by rendering this.

        NO `aria-hidden` — it was there while the strip was always-on decoration.
        In `simple` the strip is REVEALED by interaction, and a revealed element
        that is hidden from the accessibility tree is a keyboard affordance that
        reaches sighted users only: the exact "no screen-reader path" the KB
        records. The chips are real content (a real vocabulary tag the reader can
        filter on), so they are in the tree in all three modes — and now on video
        tiles too, which is the accessibility floor this change restores.
        `pointer-events: none` on `.gv-meta` below keeps the strip's empty ground
        from swallowing the tile's own click; the chips themselves restore
        `pointer-events: auto` and are the only thing here that takes a press.

        `chip.label`, not `chip.tag`: the key carries scraper HTML escapes
        (`lana&#039;s_mother_(pokemon)`) and this is the one place they are
        resolved for a reader. The `:key` stays `chip.tag` — the identity, and
        the only member anything filters on.
      -->
      <span class="gv-chips" :ref="setStrip">
        <button
          v-for="chip in chips"
          :key="chip.tag"
          class="gv-chip"
          type="button"
          :data-tag="chip.tag"
          :title="chip.tag"
          :aria-label="t('mv.gallery.tagToggle', { tag: chip.tag })"
          :aria-pressed="isTagSelected(chip.tag)"
          :style="{ ...chipPaint(chip), '--gv-meta-colour': slotPaint(chip) }"
          @click.stop="onChipClick(chip.tag)"
        >{{ chip.label }}</button>
      </span>
    </span>

    <!--
      THE SFW PLATE IS NOT HERE ANY MORE — `GalleryGrid.vue` renders it, one real
      `<button>` per masked cell, OUTSIDE this element and keyed by `path`.

      It has to be outside: it is the cell's own control, this element is the cell,
      and a control that replaces another control's picture is a sibling of it, not
      a child — which is now true of the caption's chips too. Keeping the plate out
      here also leaves `button.gv-tile__hit` meaning exactly one thing — open the
      viewer — which is the interaction the owner asked for: the picture is the
      door, the plate is the reveal. See the `sfwMasked` note in the script.
    -->
  </div>
</template>

<style scoped>
/* ---------- the box ---------- */
.gv-tile {
  position: absolute;
  left: 0;
  top: 0;
  /*
    The placement transform is declared HERE, driven by the `--gv-x` / `--gv-y`
    custom properties the Placement writes inline — NOT as an inline
    `transform`. An inline declaration outranks every stylesheet rule, so an
    inline transform would make the `:hover` rule below a silent no-op: the tile
    would sit perfectly still under the cursor and the defect would be invisible
    in any screenshot. `width` / `height` stay inline because nothing overrides
    them.
  */
  /*
    THE PLACEMENT IS `translate`, NOT `transform` — and that is load-bearing, not
    style. Individual transform properties compose as
    translate → rotate → scale → transform, i.e. the placement matrix is OUTERMOST,
    so a `scale` on this element grows the card about its own centre. When the
    placement lived in `transform` instead, the hover's `scale: 1.02` composed
    OUTSIDE the translation and multiplied it: a card at x=912, y=516 moved
    +18 px right and +10 px down on hover, and the further down the wall it sat the
    further it flew — the owner's «чем ниже фотография, тем страннее она себя
    ведёт… уезжает вниз и вправо». Measured before this fix at 1440x900: hover on a
    card at (1204, 702) moved it to (1220, 709).
  */
  translate: var(--gv-x) var(--gv-y);
  display: block;
  padding: 0;
  overflow: hidden;
  text-align: left;
  color: var(--v2c-on-surface);
  cursor: pointer;

  /*
    LEGACY, `mediavault.css:74`: an 8px radius on a `1px solid var(--border)`
    hairline. `--radius-md` resolves to exactly 12px and vision 2f's own 28px
    belongs to the 240px+ portal cards; 12px sat between the two and matched
    neither, which is what J4 recorded. The TOKEN is untouched — `--radius-md` is
    still 12px and other surfaces still read it — this tile simply stops reaching
    for it, because it now has a sourced number to reach for instead.
  */
  border-radius: 8px;
  border: none;
  /* `outline` instead of `border`: the packer's width/height are the tile's
     OUTER box, and a border is part of that box under the global
     `border-box`. Painting it as an outline keeps the reserved geometry exact
     (no 2px drift into the 8px gutter) while the negative offset keeps the
     hairline inside the tile. */
  outline: 1px solid var(--border);
  outline-offset: -1px;

  /*
    Flat surface, and deliberately NO blur of the WALL behind the tile. 30–90
    tiles each re-blurring the animated blob background is the one place where
    copying vision 2f literally is guaranteed jank. The backdrop this file now
    mounts is a different property with a different cost profile: it blurs its
    OWN copy of the thumbnail, one small surface per row — see `TileBackdrop.vue`
    for the full distinction.

    No resting shadow either. Legacy declares none (`mediavault.css:75`); the
    hairline above is the only separator until hover, exactly as it is there.
  */
  background: color-mix(in srgb, var(--v2c-surface) 88%, transparent);

  /* J5 — hover moves `scale` and nothing else.
     IT USED TO BE `transform`, AND THAT WAS A VISIBLE DEFECT AT THE END OF EVERY
     GESTURE. The flight's `morph` clears `transform` and carries the placement on
     `translate` + `scale` instead (see `GalleryGrid.vue`'s BOX MORPH), so when the
     phase returned to `idle` this element's `transform` went from `none` back to
     `translate3d(--gv-x, --gv-y)` — a CHANGE, which a `transition: transform` picks
     up. Measured on the live wall (Firefox, 1440x900): one frame after landing, all
     THIRTY cards read `left/top` of the wall's own origin and then slid diagonally
     back into their boxes over 120 ms — 66 / 50 / 84 ms frames while the whole wall
     re-rasterised in motion. That is the "дёрганая" the owner reported, and it was
     nowhere near the gesture he was looking at.
     The transition is therefore on `scale`, which is the only property hover moves.
     `transform` still changes at that boundary and now snaps instead of animating —
     which is invisible by construction, because the two representations describe the
     same rectangle: `translate: x y` with `scale: 1` and `transform: translate3d(x, y)`
     put the box in exactly the same place. */
  transition: scale 120ms ease-out;

  /*
    THE CARD'S STACKING IS LOCAL TO ITSELF. `.gv-tile` creates an isolated context so
    everything the card paints — its own plate, its photograph, its chips and a
    LEAVING card's fading ghost — orders itself inside one box and never against a
    neighbouring card. Two absolutely positioned tiles whose `z-index` both resolved
    against the wall would also order themselves by DOM index, which is a wall-order
    accident, not a decision.
    `isolation` rather than `z-index: 0` on the tile: it creates the context
    WITHOUT claiming a level on the wall, so the tiles keep stacking in DOM order.
  */
  isolation: isolate;

  /* J6 — entrance. No stagger: 30–90 tiles would each be arriving after their
     own image had already painted. `backwards`, never `both` — a forwards fill
     keeps writing `transform` after the animation ends and pins the hover rule
     shut. Legacy writes `both` (`mediavault.css:311`) because its cards sit in
     normal flow; here the tile is absolutely placed, so a forwards fill would
     hold every tile at its entrance transform permanently. */
  animation: gv-page-fade-in 460ms cubic-bezier(0.16, 1, 0.3, 1) var(--gv-enter-delay, 0ms) backwards;
}

/*
  Re-states the placement, because the rule above is what positions the tile.
  Legacy's hover is `border-color: var(--accent)` plus `0 2px 8px var(--shadow)`
  (`mediavault.css:78`) — the elevation is a HOVER state here, not a resting one,
  so this rule is the only place that shadow is declared.
*/
.gv-tile:hover {
  /* The GROWTH is the `scale` property and nothing else. The placement is NOT
     re-stated here: it lives in `translate` on the base rule, which composes
     outside `scale`, so the card grows from its own centre and stays where it is.
     Re-stating a `transform` here would put the scale back inside the placement
     matrix and multiply the card's own coordinates by 1.02 — the fly-away this
     rule exists to prevent. `transform-origin` stays the default `50% 50%`; the
     flight is the only state that moves it (to `0 0`) and it is `inert` while it
     does. */
  scale: 1.02;
  outline-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 2px 8px var(--v2c-shadow);
}

.gv-tile:has(> .gv-tile__hit:focus-visible) {
  box-shadow:
    var(--focus-ring),
    0 2px 8px var(--v2c-shadow);
}

/*
  ── THE PICTURE BUTTON (2026-11-09) ─────────────────────────────────────────
  The control that opens the viewer, and the only thing in the tile that is one
  (the chips are controls of their own, in the caption beside it).

  SIZE: `inset: 0 0 auto 0` + the inline `height` from `hitStyle` — the packed
  image box. `position: absolute` rather than a wrapper in flow, so the media box
  inside it keeps its `inset: 0` contract and nothing about the packed geometry
  moves (`inset` resolves against this box, which IS the image box in every mode).

  IT RESETS LIKE A CONTROL: a `<button>` arrives with the UA's `padding`, `border`,
  background and `text-align`, and all four would land inside the box the packer
  reserved. `font: inherit` is not tidiness either — the UA assigns form controls a
  `font` SHORTHAND, which outranks inheritance, so without it this button computes
  the platform UI font instead of `--font` (the defect `GalleryUiFormControlFonts`
  was written for; `.gv-view :deep(button)` also covers it, and this is the local
  belt to that braces).

  `outline: none` on the resting state, and the RING IS DRAWN ON THE TILE
  (`:has(> .gv-tile__hit:focus-visible)` above). A ring on this button would be
  clipped to nothing: its box is the tile's own box in `card` / `simple`, and
  `.gv-tile`'s `overflow: hidden` clips every descendant's ink at that edge — a
  3px outer box-shadow would have zero visible pixels. The tile's shadow is the
  element's own, which its own `overflow` never clips.

  `cursor: pointer` stays on the tile too, so the caption's empty ground reads as
  part of the same target — which it is: it is `pointer-events: none` over the
  button and the press falls through to it.
*/
.gv-tile__hit {
  position: absolute;
  inset: 0 0 auto 0;
  display: block;
  width: 100%;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  outline: none;
}

/* ---------- media ---------- */
/*
  THE FLIGHT SUBJECT. This box is `inset: 0` inside the card and holds one picture,
  so it is the thing that shrinks (`scale(--gv-scale)`) during `leave`, stays there
  through `morph`, and returns to `scale(1)` in `reveal`. The phase rules live in
  `GalleryGrid.vue` — the wall owns `data-phase` — and this block owns only the
  resting state they start from, which is why it declares no `filter` of its own
  (`GalleryTileCaptionLegibility` asserts that). The flight's `filter: blur()` is
  gone as of 2026-11-14; see `GalleryGrid.vue`'s VEIL block.
*/
.gv-media {
  position: absolute;
  inset: 0;
  /*
    Above the backdrop, at legacy's own 1 (`mediavault.css:122`). Stated rather
    than inherited: the backdrop is `z-index: 0`, and two positioned siblings
    that both said `auto` would resolve by DOM order alone.
  */
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* The RESTING transform, and the value every phase interpolates FROM or TO: the
     `leave` / `morph` rules replace it with `scale(var(--gv-scale))` and `reveal`
     returns to `scale(1)`. Written as a full function list rather than `none`,
     because a `none` start value cannot be interpolated into a `scale()`.
     DELIBERATELY NO `transition` HERE: each phase declares its own, so the shift
     between `leave`'s curve and `reveal`'s is a property of the phase and not
     something this rule has to be edited to change. */
  transform: translate(0, 0) scale(1);
}

/*
  ── `below`: THE MEDIA BOX NO LONGER HAS TO STOP CLIPPING ─────────────────────
  It used to. `.gv-meta` was ``.gv-media`'s CHILD, so that box was both the
  caption's containing block and its clipper, and in `below` the caption's own
  `top` (`props.placement.height`) is EXACTLY this box's height — all 28px of the
  row fell outside the clip and painted nothing. Measured on the running app at
  277px, `below`, one tile: `.gv-media` rect y 138..337 and `.gv-meta` rect y
  337..365, two disjoint boxes, and a screenshot of the second shows the blurred
  backdrop and nothing else. The fix at the time was
  `.gv-tile[data-card-style='below'] .gv-media { overflow: visible }`.

  THAT EXCEPTION IS GONE (2026-11-09), because its cause is gone: the caption is a
  SIBLING of the picture button now (the chips are `<button>`s, and a button may
  not live inside a button), so nothing has to escape this box any more. It keeps
  `overflow: hidden` in every mode — which is also what clips `.gv-media::before`'s
  `inset: 0 -30px` horizontal bleed — and a mode-specific exception that relaxes a
  clip nothing crosses is exactly the kind of rule that hides the next defect.
  `GalleryTileBelowCaptionSurface` was rewritten with it: it now asserts the
  caption is NOT a descendant, which is the fact that made the exception obsolete.
*/

/* ---------- no flight veil: the photograph recedes, the card does not ---------- */
/*
  A `.gv-tile::after` veil used to live here: a full-bleed blurred copy of the
  outgoing photograph painted over the WHOLE card. It is DELETED, and the reason is
  the owner's own description of the gesture — «фото внутри карточки уменьшается.
  Карточка — нет». A layer that covers the card, its plate, its caption and its
  badge, and grows to full opacity, is the opposite of that: it makes the CARD the
  subject of the flight, which is what pass 2 shipped and what this pass reverses.

  What replaced it, both inside the media box so they move with the picture:
    · the contraction — `scale(--gv-scale)` on `.gv-media` (`GalleryGrid.vue`). A
      Gaussian lived here until 2026-11-14 and was retired by measurement;
    · the ghost — `img.gv-ghost` in `<template>` above, the same outgoing picture,
      opaque through `leave` and faded 1 → 0 across `morph`.

  It also had no reason to survive as a rule "used by nothing": its only reader of
  `--gv-veil-image` was itself, so the tile no longer publishes that property, and
  the tile's `isolation: isolate` is now the whole of what keeps one card's paint
  inside its own box.
*/

/*
  THE 9:21 TOP-CROP. The box is sized at the CAPPED ratio, so a taller source
  (a 9:120 webtoon) overflows under `cover`, and `object-position: top` reveals
  its head. No `aspect-ratio` — see the script header. `object-fit` is bound
  inline from the `fit` prop: `cover` in masonry, the store's choice in fixed.
*/
.gv-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
}

/*
  ── THE GHOST: THE PHOTOGRAPH THIS CARD IS LEAVING ──────────────────────────
  Mounted only while a page flight is in the air (`v-if="ghostSrc"`), inside
  `.gv-media`, FIRST among its element children — so `::before`, which is generated
  as the first child box whatever the markup says, still paints below it.

  `position: absolute` + `z-index: 0` PUTS IT AT STEP 6 of `.gv-media`'s stacking
  context: ABOVE the in-flow `.gv-img` (step 3) and therefore above the arriving
  photograph, BELOW `.gv-original` / `.gv-video` (step 6, later in tree order) and
  below `.gv-meta` (1) and `.gv-badge` (2). An in-flow `<img>` here would paint in
  the same step as the preview and, sitting earlier in DOM order, would be covered by
  it — the ghost would never be seen and the crossfade would silently not happen.
  This is the one place the layer order is chosen rather than inherited.

  THE HOVER LAYER ABOVE IT IS NOT A LEAK, and the arithmetic is why: the original is
  the same photograph at a higher resolution, it is only ever up while a pointer is on
  THAT tile, and the wall is `inert` for the whole flight so no hover can begin.
  A hover that was already live when the pager was pressed is gone by the swap frame
  at the latest — its own fade is 180ms and `leave` is 380ms, so `.gv-original` is at
  `0` long before `morph` writes the new page. Lifting the ghost over it would buy
  nothing and would put a full-bleed copy above a layer the hover contract pins.

  `opacity: 1` is the RESTING value: on the first flight frame the slot already has
  its own outgoing picture stamped, so the copy is opaque the instant it exists and
  the swap underneath it is invisible. It is the `morph` rule in `GalleryGrid.vue`
  that drives 1 → 0 on `--gv-morph`, and the `reveal` rule that pins the 0 so the
  outgoing picture cannot flash back when the phase flips. All three live in the same
  file as the wall's `data-phase` for the reason the wall's `:deep()` note gives.

  `object-fit: cover` here is the fallback for a mount that arrives without the inline
  binding, exactly as `.gv-original` carries one: the inline `objectFit` is the tile's
  `fit` prop, so a ghost in `fixed` mode crops exactly as the picture it covers does.
  `object-position: top` is the 9:21 top-crop the preview uses — a ghost cropped
  differently would visibly shift on the swap frame.

  No `transition` of its own, no `filter` of its own: it is inside the media box, so
  it takes the flight's scale and blur from its parent and must never be a third
  writer for either.
*/
.gv-ghost {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
  z-index: 0;
  opacity: 1;
  pointer-events: none;
}

/*
  THE BAKED DEFOCUS (`.gv-defocus`) — the layer that gives the page change its lens
  back without a `filter`, and that defocuses the WHOLE PLACE rather than the
  photograph.

  A `filter: blur()` on the media box is a filter LAYER inside a box that animates,
  and this engine re-rasterises such a layer every frame: measured on the built
  bundle, 30 of them cost the flight p50 50 ms against a 17 ms budget, and every
  cheaper arrangement of the same idea (`blur(2px)`, a 25%-sized plate scaled back
  up, one wall-sized Gaussian) measured the same, because the price is the SURFACE
  COUNT and not the radius. A decoded bitmap is not a filtered surface, so the whole
  reason the defocus was retired does not apply to this node: it is an ordinary
  `<img>` whose `opacity` the wall ramps (the ramp itself was measured free — a FLAT
  plate with the identical ramp measured the flight exactly).

  IT IS BOUND TO THE TILE, NOT TO THE MEDIA BOX, and its `inset: 0` is therefore the
  whole card face — the photograph, the ring that opens around it AND, in `below`,
  the caption band's area. That is the 2026-11-15 change: inside `.gv-media` it
  inherited `scale(var(--gv-scale))`, so the defocused picture contracted to 75 % and
  the ring showed the card's sharp plate — «не просто фото, а МЕСТО В РАМКЕ ПОД ФОТО
  должно блюриться». Unscaled, it is the one continuous composition the reader sees
  while the sharp picture recedes into it. `object-fit: cover` unconditionally, so the
  place is filled on every side even where the photograph is letterboxed.

  It sits at `z-index: 1`: the same level as `.gv-media`, and above it because it
  comes later in the DOM (`.gv-media` is inside the button). `.gv-meta` is `1` too
  and later still, so the chips stay sharp and legible over a defocused place. The
  `.gv-badge` is INSIDE the media box and therefore scales and sits under this layer
  for the length of the flight — which is correct: it labels the photograph, and the
  photograph is what is being defocused.

  NO `transition` and NO `filter` are declared here, deliberately. The opacity ramp
  belongs to the wall's phases (`ui/GalleryGrid.vue`), which is where every other
  flight rule lives and the only file that owns `data-phase`; and a `filter` here
  would reintroduce exactly the layer this node exists to replace. The three tile
  suites count `transition:` declarations in this sheet (`motions(TILE_CSS) === 4`),
  which is one more reason the ramp is not here.
*/
.gv-defocus {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
  z-index: 1;
  opacity: 0;
  pointer-events: none;
}

/*
  THE HOVER ORIGINAL (todo 10).

  Absolutely positioned and out of flow, so mounting it changes nothing about how
  the preview is laid out, and it never writes `transform` — the placement
  transform and J5/J6 own that property on `.gv-tile`, and this file must not
  become a third writer for it.

  The shared rule carries the BOX and the anchoring only. `object-fit` is NOT in
  it, and that is the 2026-10-12 fix: the two layers that share this box crop
  differently, for reasons that have nothing to do with each other, and the single
  `cover` this rule used to declare for both was only ever correct for one of them.
  Each takes its own value in the two rules below, so neither can be changed
  without the other being looked at.

  `transition: opacity` only. A transition that also animated `transform` here
  would run against the tile's own hover scale.
*/
.gv-original,
.gv-video {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-position: top;
  pointer-events: none;
}

/*
  THE ORIGINAL CROPS EXACTLY AS THE PREVIEW DOES, and `cover` is right here.

  `object-fit` / `object-position` are bound inline from the same `fit` prop as the
  preview, so the original is cropped by EXACTLY the rule that crops the preview.
  A 9:120 original under a different crop would drift out of the box the moment it
  faded in, which is the one artefact a crossfade cannot hide. The sheet value is
  the fallback for a mount that somehow arrives without the inline binding — the
  preview `<img>` carries its own `object-fit: cover` in `.gv-img` above.
*/
.gv-original {
  object-fit: cover;
  opacity: 0;
  /* J8 — 180ms. Shorter than J5's 120ms would feel, longer than J5's would
     finish before the tile has finished growing, which reads as a stutter.

     `filter` rides the SAME declaration because the SFW mask blurs this layer
     too (it is the full-resolution copy the hover mounts over the preview), and
     the mask has to arrive and leave on a short transition instead of a pop. It
     is an extension of an existing declaration rather than a new rule: this
     file's motion count is pinned at 4 by three suites. */
  transition: opacity 180ms var(--ease-out), filter 180ms var(--ease-out);
}

.gv-original {
  opacity: 0;
  /* J8 — 180ms. Shorter than J5's 120ms would feel, longer than J5's would
     finish before the tile has finished growing, which reads as a stutter.

     `filter` rides the SAME declaration because the SFW mask blurs this layer
     too (it is the full-resolution copy the hover mounts over the preview), and
     the mask has to arrive and leave on a short transition instead of a pop. It
     is an extension of an existing declaration rather than a new rule: this
     file's motion count is pinned at 4 by three suites. */
  transition: opacity 180ms var(--ease-out), filter 180ms var(--ease-out);
}

/* The single condition for showing the original. Everything else — a failed
   decode, a stale completion, a request the cap dropped — leaves the state at
   `idle` and the preview visible. */
.gv-original[data-state='ready'] {
  opacity: 1;
}

/*
  ── THE LONG-PAGE PAN ────────────────────────────────────────────────────────
  OWNER (2026-11-23): «навёл на мангу в гриде — и она прокручивается, типа как
  предпросмотр видео». A still taller than 21:9 is centre-cropped by the server
  (`services/thumbnail.py`), so its tile shows the first slice of a page. While a
  pointer rests on it, the ORIGINAL pans from its top to its bottom and back.

  WHY THE ORIGINAL AND NOT THE PREVIEW: the rest of the page is not in the
  preview's bytes — the server cropped them away. The bytes are the ones the
  hover pipeline already decodes, so this adds no request, no loader and no
  second decode; `planLongPagePan` (`core/preview/long-page-pan.ts`) owns the
  threshold, the distance and the duration, and this block owns the paint.

  WHY `height: auto` AND `bottom: auto`. `translateY` can only reveal the page if
  the element is as tall as the page. The shared rule above sizes the layer to the
  box (`height: 100%`) with `object-fit: cover`, which is right for every other
  still and crops this one; `height: auto` on a `width: 100%` image restores the
  source's own ratio, and `object-fit: cover` then crops nothing because the box
  and the bitmap agree. The TOP stays pinned (`inset: 0` gives `top: 0`), so the
  frame the reader already sees at rest — the first slice — is exactly frame 0 of
  the pan and the swap into it cannot jump. `bottom: auto` is restated because
  `inset: 0` also sets it, and an over-constrained replaced element resolves
  `height: auto` by rules nobody wants to depend on.

  COMPOSITOR ONLY: one `translate3d` on `transform`. Never `top`, never
  `object-position`, never `filter` — the last two are layout / rasterisation
  work per frame, and this project has already paid for that mistake once
  (`GalleryGrid.vue`'s VEIL block: a filtered surface inside an animating box is
  re-rasterised every frame, and the price is the surface COUNT).

  THE LOOP IS A PING-PONG, NOT A JUMP CUT: `alternate` reverses the leg, so the
  strip travels down, holds, travels back up, holds, and repeats. A reset to the
  top would read as a glitch at 200 px/s; the 4% tail at each end is a ~0.6s hold
  on the corpus' typical 14s leg, which is what makes the turn look intended.
  `infinite` is the requirement — a preview that stops halfway reads as a bug.

  ON POINTER LEAVE THE PAN IS GONE, NOT REVERSED: `data-state` returns to `idle`
  synchronously (`useHoverPreview.stopVideo` / `onLeave`), which removes this
  selector, which drops the animation and restores `transform: none` — the top of
  the page — in the same frame. That is also why nothing here declares a
  `transition` on `transform`: a reverse animation is the one thing the owner
  asked not to see, and the tile's motion-declaration count is pinned at 4 by
  three suites.

  REDUCED MOTION IS AN OPT-IN GATE, NOT A CANCELLATION. The rule lives inside
  `@media (prefers-reduced-motion: no-preference)`, so a reduced-motion reader
  never gets the declaration at all: no animation, no `height: auto`, the static
  21:9 crop exactly as before. This is the opposite shape of the three `reduce`
  gates further down and it is deliberate — default to the static state, opt in
  to motion, rather than declaring motion and then cancelling it.

  SFW-MASKED TILES DO NOT PAN. The mask puts a 22px `filter` on this very layer,
  and animating a filtered surface re-rasterises it per frame — the cost this
  project already measured and retired once. A blurred strip panning is also of
  no use to the reader it is blurred for.

  WHAT IT CANNOT BE MEASURED ON: `happy-dom` has no layout engine and no
  animations, so `GalleryTileLongPagePan.test.ts` pins the NUMBER (the plan, the
  custom properties, the attribute) and the SHEET, and the geometry was checked
  in Firefox against the live server. Never quote the suite as visual proof.
*/
@keyframes gv-long-page-pan {
  0%,
  4% {
    transform: translate3d(0, 0, 0);
  }
  96%,
  100% {
    transform: translate3d(0, calc(-1 * var(--gv-pan-distance, 0px)), 0);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .gv-tile[data-pan='long']:not([data-sfw-mask='true']) .gv-original[data-state='ready'] {
    height: auto;
    bottom: auto;
    animation: gv-long-page-pan var(--gv-pan-duration, 6000ms) linear infinite alternate;
  }
}

/*
  ── `contain`, NOT `cover`: THE VIDEO BOX IS A GUESS AND THE CLIP IS NOT ──────
  THE DEFECT (owner, 2026-10-12: «превью видео обрезано»). Measured, in the source's
  own terms, because the two candidates the symptom fits are distinguishable here
  and neither needs a browser to tell them apart:

    * EVERY video row in the live corpus is `width`/`height` = `0/0` — all 85 of
      them, because the column defaults to 0 and nothing probes a clip's real size
      (`media_helpers.py:230-236` returns `(0,0)` when it cannot). So
      `getThumbRatio(0, 0)` returns `DEFAULT_RATIO` (`thumb-ratio.ts:67-70`) and the
      packer writes a SQUARE box: `height = colWidth / 1`
      (`masonry.ts:221`). The box this element fills is therefore a NEUTRAL GUESS,
      not a measurement of the clip.
    * the still behind it is NOT a 21:9 crop. `_THUMB_RATIO_LIMIT` and the
      centre-crop that uses it (`config.py:148`, `thumbnail.py:78-87`) are in the
      IMAGE branch of `_make_thumbnail_bytes`; the video branch is
      `ffmpeg -vf scale=360:-1` (`thumbnail.py:46-51`), which preserves the clip's
      own ratio exactly. So the still and the clip agree with each other and both
      disagree with the box.

  Under `cover` that disagreement is paid in the clip's own pixels: a 16:9 clip in a
  square box is scaled to the box's height and loses ~44% of its width, a 9:16 clip
  loses ~44% of its height, and the amount is unknowable from here because the box
  is a guess. `contain` is the only value that guarantees the whole clip is inside
  the box at EVERY unknown ratio, and it is legacy's own answer for this exact
  surface — `static/css/mediavault.css:159-160` puts `object-fit: contain` on the
  hover preview's `img` AND `video` over an `inset: 0` overlay.

  `object-position: top` is inherited from the shared rule and is still right: with
  `contain` the leftover space is the bars, and flush-to-top is the only asymmetry
  a 9:21-capped box ever asks for.

  THE BARS SHOW THE STILL THROUGH THEM, which is deliberate and unchanged: this
  element is transparent, so between the mount and the first decoded frame — and in
  the bars for as long as the clip is a different shape from the guess — the
  preview shows instead of nothing. That is the same "show the preview until you
  have something better" rule the original layer follows, and it is why `background`
  stays absent here. `background: #000` would remove the bars' content and restore
  the black flash this rule exists not to have: the source needs a frame before the
  element has anything to paint.
*/
.gv-video {
  object-fit: contain;
}

/* ---------- the blurred copy: the tag strip's actual backdrop ----------
   ── THE REJECTED ATTEMPT, AND WHY ITS REASONING WAS RIGHT ─────────────
   OWNER DECISION 2026-10-14: «и ты сделал только затемнение, блюра нету».
   Measured in Chromium at 1440x900: `backdropAboveMedia: false`,
   `filter: blur(16px) brightness(0.5) saturate(0.5)`, and a screenshot of
   a crisp photograph under a dark gradient with no blur anywhere. Correct.

   The previous pass diagnosed the cause precisely: `.gv-backdrop` is
   `z-index: 0`, `.gv-media` is `z-index: 1` at `inset: 0` with a 100%×100%
   `<img>` inside it, so the blur was FULLY OCCLUDED, and its repair was to
   fade the photograph out over the caption band with a `mask-image` so the
   layer underneath showed through.

   That repair cannot work, and the reason is worth keeping: fading a layer
   makes whatever is BEHIND it visible, and what is behind the photograph is
   the tile's own 88% plate over the animated blob wall plus that same
   occluded backdrop — so the band read as a cross-fade to the background,
   which is indistinguishable from a dark gradient. A layer nobody can see
   is not a treatment, however accurate the note describing it is.

   ── SO THE COPY IS ON TOP, AND IT IS A PSEUDO OF THE MEDIA BOX ─────────
   Legacy does it the other way round (`mediavault.css:106-124`):
   `.file-card-body` is a LATER SIBLING of the thumbnail, so the body paints
   on top of the picture, and the body's own blurred background copy covers
   it exactly in the caption region. The port added a sharp preview layer
   between them and that layer ate the effect.

   The fix restores the order, inside `.gv-media`'s own stacking context.
   `.gv-media` is `position: absolute; z-index: 1`, so CSS 2.1 Appendix E
   orders its descendants as:

       step 3  in-flow, non-positioned        ← `.gv-img`
       step 6  positioned, stack level 0      ← `::before`, `.gv-original`, `.gv-video`
       step 7  positive stack levels          ← `.gv-meta` (1), `.gv-badge` (2)

   A positioned `z-index: 0` `::before` is generated as the FIRST child box
   whatever the markup says, so it lands at step 6: above the in-flow
   preview, below the later hover layers, below the caption. That is the
   only slot in the tile where a blurred copy is over the photograph AND
   under the chips, and it is exactly the slot the scroll-painting order
   already gave `.gv-backdrop` inside legacy's body.

   A PSEUDO rather than a `<span>`, because `GalleryCoreHoverPreview` pins
   `.gv-media`'s ELEMENT CHILDREN exactly (`['gv-img','gv-original',
   '.gv-meta']`, and the video tile's five). A generated box is invisible to
   that list, to `use-hover-preview`, and to the accessibility tree — and it
   costs no node per tile on a wall that renders 200.

   ── WHY NOT `.gv-meta`'s OWN stacking context ──────────────────────────
   It was tried first and rejected on arithmetic. `.gv-meta` is `z-index: 1`
   and therefore a stacking context, and a child at `z-index: -1` inside it
   paints ABOVE its own background — which is the scrim. Putting the blur
   over the scrim lifts the ground from 0.28 to 0.51 sRGB across the ramp and
   costs contrast exactly where the composition `chipFill ∘ scrim ∘
   blurredCopy` has to hold; the same layer one level down, under the
   scrim, measures 7.67:1 / 5.70:1 instead of 7.48:1 / 5.57:1.

   It would also have covered the hover original: `.gv-meta`'s context paints
   at step 7, above `.gv-original` at step 6, so a blur inside it would sit
   over the crossfading full-resolution layer. Here it does not.

   ── THE BAND IS ITS ALPHA, NOT THE PHOTOGRAPH'S ────────────────────────
   The mask moved from the three photo layers ONTO this layer, and that
   relocation is the mechanism rather than a detail. The copy's own alpha is
   shaped, so the band is a blurred copy of the picture instead of a hole in
   it; the photograph beneath is never faded, so nothing is dropped and the
   `opacity: .85` this layer carries composits against sharp pixels rather
   than against the tile plate.

   The two numbers are the ones already measured for this band. The
   percentage arm of each is what keeps a SHORT tile honest: a density-`s`
   landscape tile is about 89px tall, where an uncapped 56 + 40 would leave
   32px of sharp photo and the whole tile soft — so the band becomes 30px
   and the ramp 20px. On the 199px portrait tile the browser measured it is
   the full 56 + 40. A mask cannot affect layout, so unlike the caption
   reservation these two numbers can never produce an overlap; they are a
   paint decision.

   ONE RULE, TWO SELECTORS, and NOT a custom property. A `--gv-caption-band`
   token would be the `--v2c-accent` defect in a new coat:
   `GalleryPortTokensAndBackground`'s containment test only accepts tokens
   declared in `mediavault/style.css`, in `ui/GalleryView.vue`'s view-local
   block, or written at runtime, and a token declared here would make every
   consumer depend on this one scoped sheet reaching it.

   `below` is deliberately ABSENT, and it is absent by SELECTOR rather than
   by a `display: none` that would still generate the box: its caption is a
   row BELOW the media box on an opaque `--v2c-surface` plate, so there is no
   photograph under that text for a blur to replace, and a blur there is the
   measured `GalleryTileBelowCaptionSurface` defect again. */
.gv-tile[data-card-style='card'] .gv-media::before,
.gv-tile[data-card-style='simple'] .gv-media::before {
  content: '';
  position: absolute;

  /*
    HORIZONTAL BLEED ONLY, and the asymmetry is deliberate. `background-size:
    cover` and the `to top` mask BOTH resolve against this box, so a vertical
    bleed would slide the whole band 30px up the tile and off the strip. Left
    and right DO need it: `blur(16px)` samples real pixels right up to the
    clip edge, and without the overflow the wash ramps toward transparency
    over the last few pixels and reads as a vignette (`mediavault.css:110`).
    The tile's own `overflow: hidden` clips it back.
  */
  inset: 0 -30px;

  /* Step 6 — above the in-flow preview, below the hover layers and the caption. */
  z-index: 0;
  background-image: var(--gv-backdrop-image);
  background-repeat: no-repeat;
  background-size: cover;
  background-position: var(--gv-bg-pos, center bottom);

  /*
    The SAME two declarations `.gv-backdrop` carries, and pinned equal to it by
    `GalleryTileCaptionBlurSurface` §3: `blur(16px)` is legacy's own
    (`mediavault.css:113`) and `brightness(0.5) saturate(0.5)` is vision2f's
    `HomeVision2f.vue:541-543` — the background layer under a text surface,
    dimmed and desaturated so what sits on top of it does not have to fight it.

    A `filter`, which blurs and recolours THIS ELEMENT'S OWN pixels. NOT
    `backdrop-filter`, which re-samples the animated blob wall behind every one
    of 200 tiles; that is banned outright on gallery surfaces and both sheets
    assert its absence. `opacity: .85` is legacy's own and is kept so the two
    copies of this wash cannot drift into looking like two systems.

    The RADIUS does not move. Legibility here is a LUMINANCE problem, not a
    detail-frequency one: `blur(16px)` on a ~200px preview has already destroyed
    every high-frequency edge there is, and the quantity that decides whether a
    tag reads is how much of the photograph is suppressed under it. Raising the
    radius would cost real paint on every tile in the wall and move the contrast
    by nothing.
  */
  filter: blur(16px) brightness(0.5) saturate(0.5);
  opacity: 0.85;
  pointer-events: none;

  /*
    The band, INVERTED against the mask the photograph used to carry.

    The old mask belonged to a layer being faded OUT, so it read `transparent` at
    the bottom edge and opaque above the ramp — correct for "erase the photo where
    the caption is". This layer is faded IN, so it reads the other way: fully opaque
    over the strip and dissolving to nothing over the next 40px, which is what lets
    a blurred band meet a sharp photograph without a seam. Legacy needed no mask at
    all for this — `.file-card-body` clips its `-30px` wash to the caption box, so
    the wash was simply the caption band — and the ramp is this port's one addition,
    because here the band is a fraction of a tile rather than the whole box.

    The direction is load-bearing and inverted-by-accident is a real failure mode: a
    copy that is transparent AT THE BOTTOM paints nothing under the chips, which is
    the owner's original complaint wearing a different hat.
  */
  mask-image: linear-gradient(
    to top,
    #000 0,
    #000 min(56px, 34%),
    transparent calc(min(56px, 34%) + min(40px, 22%))
  );
}

/* ---------- format badge (videos only) ---------- */
/*
  Since 2026-10-14 this box carries BOTH the play triangle and the extension — it
  used to hold only the triangle, and the extension lived in the caption in its
  place (legacy's mutually-exclusive ternary). So the fixed 20px square is gone:
  `min-width` keeps the triangle-only case at exactly the 20px it always was, and
  the horizontal padding is what lets a three-letter format widen it.

  Everything that placed it is unchanged — absolute, `top: 8px`, `right: 8px`,
  `z-index: 2`, so it still paints above the crossfading original layer and
  `below`'s re-anchored caption — and `pointer-events: none` is load-bearing
  precisely BECAUSE the box is now variable-width: a static 20px square could not
  reach the click handler anyway, but a box that grows with its text can.
*/
.gv-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  pointer-events: none;
}

/* ---------- metadata strip ---------- */
/* The scrim IS this element's background, so it is exactly as tall as the chips
   plus one gutter — it cannot over-darken a short tile or under-reach a tall one.

   ── THE PLATEAU IS WHAT MAKES A TAG READABLE ─────────────────────────────────
   Ported from ONE reference, the vision2f home page,
   `mediavault-home-pages/src/vision2f/HomeVision2f.vue` — the darkening half of
   its caption treatment, and only that half:

     :527  `/* darkening overlay — removed, darkening on icon-box and chip only *\/`
            — the whole-tile overlay was DELETED on purpose. Only the surface that
            carries text is darkened. So nothing here dims the photograph.
     :595-607  `.v2c-icon-box::before { inset: 0; background: rgba(0,0,0,0.55) }`
            with its content lifted above by `z-index` — a flat dark scrim on the
            one element that needs it.

   Both halves land here WITHOUT the extra element: this scrim already IS the
   background of the box that carries the chips, so it needs no `::before` and
   there is no content to lift. What needed porting was the SHAPE.

   The old ramp `rgba(0,0,0,0.62) → rgba(0,0,0,0)` is `to top`, so it puts its full
   alpha at the strip's BOTTOM edge and NOTHING at the top — and the chips sit at
   the TOP of this strip, under `.gv-meta`'s 6px padding plus `.gv-chips`' 2px
   margin. Measured, that ramp was at alpha 0.146 across a one-row chip box and
   0.053 across a four-row box: it was spending itself in the padding ABOVE the
   text, which is the one place no text is. The owner's «затемнение + размытие,
   чтобы теги норм было видно» is exactly this.

   The three stops below are a PLATEAU that covers the chip box, and a ramp
   confined to the padding above it:

     0% → 80%     rgba(0, 0, 0, 0.72)   under the chips
     80% → 92%    0.72 → 0.46           the ramp
     92% → 100%   0.46 → 0              …which still REACHES ZERO, so the strip keeps
                                        dissolving into the photograph instead of
                                        drawing a 34px bar with a straight upper
                                        border over every bright tile

    `80%` is derived, not tasted. A one-row strip is `6 + 2 + 18 + 6` = 32px, the
    top of the chip box is 24px up, i.e. at 0.75 — so the plateau begins 1.6px above
    the text and the 6.8px ramp lands entirely on the padding over it. On a taller
    strip the same percentages put the top row slightly lower into the ramp, which
    is the right direction: a taller strip (a wrapped chip makes `.gv-chips` 36px)
    carries proportionally more of its own padding above the text.

    The chip's height entered this arithmetic twice and moved both numbers the
    right way. The row was 14px under legacy, 20px under the vision2f pill and is
    18px now that the chip carries the sidebar's geometry, so the strip shrank from
    34px to 32px and the top chip row moved from 0.765 of the strip to 0.75 —
    nearer the plateau, not further from it. A retune that took the chip back to 34
    would need this comment's first paragraph re-derived too; the suite recomputes
    both.

   MEASURED, worst case = a pure-white photograph, swept over every pixel of every
   chip box, 1–4 rows, all five tag families, BOTH themes:

     before    dark  6.32:1   light  4.73:1   ← light sat 0.23 over WCAG AA 4.5
     after     dark  7.42:1   light  5.53:1
     scrim α   0.146 → 0.053 becomes 0.720 → 0.471

   `__tests__/GalleryTileCaptionLegibility.test.ts` recomputes every one of those
   numbers out of this declaration, so a later retune that costs contrast goes red
   there instead of being noticed at 1440x900.

   `below` is untouched BY CONSTRUCTION: the per-mode rule at `:904` restates
   `background` as the opaque `--v2c-surface` plate, so none of this reaches it —
   there is no photograph under that row to darken, and over-darkening a plate is
   the one thing this treatment must never do. */
.gv-meta {
  position: absolute;
  inset: auto 0 0 0;
  z-index: 1;
  display: flex;
  padding: 6px;
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.72) 0%,
    rgba(0, 0, 0, 0.72) 80%,
    rgba(0, 0, 0, 0.46) 92%,
    rgba(0, 0, 0, 0) 100%
  );
  pointer-events: none;
}

/*
  ── `card`: STATED, NOT INHERITED ────────────────────────────────────────────
  This is what the base `.gv-meta` already paints, so the declaration is
  redundant today. It is here because the OTHER TWO MODES ARE INVISIBLE WITHOUT IT:
  `simple` hides the strip at rest and `below` re-anchors it, and a rule that is
  "whatever the base happens to say" is a third mode that can only be changed by
  editing the base — which is how a `card` tile silently becomes a `simple` one the
  next time the shared strip is restyled. One line, and the mode becomes greppable.
*/
.gv-tile[data-card-style='card'] .gv-meta {
  opacity: 1;
  transform: none;
}

/*
  ── `simple`: THE REVEAL, AND IT IS NOT HOVER-ONLY ───────────────────────────
  `.gv-tile` is a `<button>`, so it is genuinely focusable and `:focus-visible` fires
  on it. That is the whole keyboard answer, and it is a DIFFERENT mechanism from the
  recorded defect the KB writes down: that one drove `:focus-within` from chips that
  were non-focusable `<span>`s, so the pseudo never matched anything a keyboard could
  reach. This drives the reveal from the FOCUSABLE ELEMENT ITSELF.

  A tile with no renderable tags has nothing to reveal, and `chips` is empty for
  ~96% of the live corpus (`META_TAGS` — `src/app/config.py:43`), so the strip is an
  empty flex row: it costs 6px of gradient at rest and nothing legible. It is NOT
  `display: none` and NOT `visibility: hidden` in the hidden state — both would remove
  it from the accessibility tree and re-create the very defect above.

  `transform` on this element only. `.gv-tile` owns the placement transform and J5/J6
  write it; the strip is a different box, and the 3px slide is what makes the reveal
  read as "it settled into place" rather than as a fade alone.

  ── THE TIMING, AND WHY IT IS NOT `--transition` ───────────────────────────────
  OWNER DECISION 2026-10-14: «слишком резко» — the reveal was too abrupt. Two
  numbers moved and one did not:

    duration    200ms → 360ms   (1.8×)
    travel        6px →   3px   (half)
    easing      `--ease-out` UNCHANGED — `cubic-bezier(0.22, 1, 0.36, 1)`
               (`GalleryView.vue:284`), the build's own token, still read in
               `var(--token, <literal>)` form.

  `360ms` sits inside the band Material and Apple both use for a LARGE surface
  appearing — 400ms is Material's "emphasized" standard, 300ms its "medium" — and
  the ceiling is set by the fact that this one transition runs BOTH ways: the same
  declaration hides the strip again on pointer-out, and past ~400ms a reader who has
  already moved on is watching a caption fade for a tile they are not pointing at.
  `3px` is half the old travel and is about a quarter of one 12px chip row, so the
  slide reads as a settle; at 6px it was a jump of more than half a line height
  inside 200ms. Together they cut the peak travel rate from 30px per 100ms to 8.3 —
  a 3.6× softening — which is what "softer" has to mean if the curve is fixed.

  `--transition` (`mediavault/style.css:55`) is `0.2s ease`, and it is NOT read
  here, deliberately: a token that RESOLVES makes this declaration's own fallback
  dead, so `var(--transition, 360ms ease)` would still compute to 200ms and the
  source would read as if the change had been made. That is a control-feedback
  token — a button press, a hover tint, a chip — and this is a whole strip of a
  photograph appearing under a pointer, which is a different kind of motion and
  wants a different duration. `--ease-out` is the design-system half of the
  contract and it IS read; only the length is local.
*/
.gv-tile[data-card-style='simple'] .gv-meta {
  opacity: 0;
  transform: translateY(3px);
  transition:
    opacity 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

/*
  Two triggers, one declaration. Both must be here for the reveal to be reachable.

  ── `:focus-within`, NOT `:focus-visible` (2026-11-09) ────────────────────────
  `:focus-visible` used to be on `.gv-tile` because the TILE was the `<button>`.
  It is a `<div>` now, so that pseudo can never match it again and the reveal would
  have silently become hover-only — the recorded defect, one mechanism later.

  The record says `:focus-within` was the BROKEN half once, and it was: it was
  driven by chips that were non-focusable `<span>`s, so it never matched anything a
  keyboard could reach. That precondition is gone — the picture button and every
  chip are real `<button>`s inside this element — so `:focus-within` is now exactly
  the right question to ask of the container: "is a keyboard user standing on any
  control of this tile?" Focusing the picture reveals the strip; tabbing on into a
  chip keeps it revealed, which is the only way a keyboard reader can SEE the chip
  they are standing on.
*/
.gv-tile[data-card-style='simple']:hover .gv-meta,
.gv-tile[data-card-style='simple']:focus-within .gv-meta {
  opacity: 1;
  transform: translateY(0);
}

/*
  ── `below`: THE CAPTION IS A ROW, NOT AN OVERLAY ────────────────────────────
  `top` / `height` are inline (`metaStyle`) because both are Placement arithmetic —
  the same `placement.height` the packer reserved 28px of space after. `inset:
  auto 0 auto 0` is what lets the inline `top` place the row: with both `top` and
  `bottom` at `auto` and a height set, the box would otherwise fall to its static
  position, which for a caption means the TOP of the tile.

  The plate is the tile's OWN surface rather than the scrim gradient: there is no
  image behind this row to darken, so a gradient would be a 28px band of nothing.
  `--transition` / `--ease-out` are not involved — this mode does not animate, it
  exists.

  ── AND IT IS OPAQUE, NOT THE TILE'S 88% ─────────────────────────────────────
  `.gv-tile`'s own plate is `color-mix(… var(--v2c-surface) 88%, transparent)`
  because a blurred wash is supposed to read through it — in `card` / `simple`
  that 12% is the backdrop showing at the corners. In `below` there is nothing
  behind this row to reveal: `TileBackdrop` is bounded to the media box (it is
  handed `mediaHeight` and stops at the image's own bottom edge), so the row's
  backdrop is the 88% PLATE over the animated blob wall and nothing else. Leaving
  the translucency here would mean the only thing the 12% buys is a moving
  gradient under 10px type, so the plate is solid: one declared value, and the
  row's contrast no longer depends on what `--v2c-bg` is painting behind it.

  The literal fallback is the build's own `var(--token, <literal>)` contract —
  a bare `var()` would be CYCLIC if `--v2c-surface` were ever removed, dropping
  the whole declaration and leaving the caption on the backdrop again.
*/
.gv-tile[data-card-style='below'] .gv-meta {
  inset: auto 0 auto 0;
  align-items: center;
  padding: 0 6px;
  background: var(--v2c-surface, #1a1c26);
}

/*
  ── THE STRIP IS SIZED BY WHAT IT PAINTS, NOT BY A ROW COUNT ────────────────
  This block used to declare a line clamp:

      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;              // + per-`data-chip-lines` overrides

  and it was INERT. Measured in Chromium at 1440x900, `below`, 90 tiles: the
  computed `display` of `.gv-chips` is `flow-root`, not `-webkit-box`, so the
  clamp counted nothing while `overflow: hidden` cropped the surplus — 66/90 tiles
  clipped at `s`, 42/90 at `m`, 69/90 at `l`, and one of four chips visible at
  worst. A clamp that cannot take effect is worse than no clamp: the declaration
  reads like a guarantee and is not one.

  So the clamp is GONE, and with it the two `[data-chip-lines='n']` rules that fed
  it. The owner's rule is that content is never dropped, and a clamp is dropping
  content by design — so no row of this strip is bounded by anything except its
  own content.

  `display: block` is stated rather than inherited: `.gv-meta` is a flex
  container, so the box would blockify anyway, and saying so makes the strip's
  formatting context explicit to the next reader. Its height is its CONTENT's —
  no declared `height`, no `max-height`, which is the only reason a
  `ResizeObserver` measurement of it can be trusted as the reservation
  (`use-gallery-caption-measure.ts`).

   `line-height` is this element's own row height and is EQUAL to
   `GALLERY_CHIP_ROW_HEIGHT`, which is why the two are asserted against each other
   rather than against a prose claim. It reads `18px`, and it has read three
   values in this file's life: `14px` under legacy's `1px 5px` chip,
   `20px` under the vision2f pill's `4px 12px`, and `18px` now that the chip
   carries the sidebar's `2px 6px` padding and `1px` margin. Each move went
   through this constant rather than being squeezed back into the padding, because
   the reservation has to be RAISED when the chip's box grows — the wall repacks
   once (`use-gallery-caption-measure.ts`) and converges. So the chain is one
   chain: chip `line-height: 12px` + 2 + 2 + 1 + 1 = an 18px box →
   `GALLERY_CHIP_ROW_HEIGHT` 20 → 18 → 22 → this `line-height` 20px → 18px → 22px →
   `GALLERY_BELOW_CAPTION_HEIGHT` 34 → 32 → 36.
   `GALLERY_CAPTION_GUTTER` (14) and `GALLERY_CAPTION_STRIP_MARGIN` (2) describe
   `.gv-meta` and this element, never the chip, so neither moved.

   Compensating the padding instead was the rejected half of the choice, twice:
   `padding: 1px 12px` was not the pill's chip, and `padding: 2px 3px` would not
   be the sidebar's. The chip may not be re-cut to keep a caption number still —
   the caption's box is measured rather than guessed
   (`use-gallery-caption-measure.ts`), so the wall repacks once and converges, and
   a smaller chip is the owner's actual ask («всё равно место не хватает»).

  `margin-top` is legacy's (`mediavault.css:132`), spent ONCE — which is why the
  caption's reserved box is the measured strip plus one margin
  (`GALLERY_CAPTION_STRIP_MARGIN`) and not the margin per row.
*/
.gv-chips {
  display: block;
  overflow: hidden;
  line-height: 22px;
  margin-top: 2px;
  min-width: 0;
}

.gv-chip {
  /*
    `currentColor` in the `background` resolves against the `color` declared
    above it on the same element, so the 12% tint is derived from the tag's own
    colour — legacy's `hexToRgba(colour, 0.12)` (`tags.js:37`) over the tile's
    own plate, which is the same tint at a different ground. The `white` fallback
    is the neutral path for a tag the seed's `categories` map does not cover —
    the variable is simply left unset.

    The `color` line is NOT legacy's raw category hex (`tags.js:37`). It is the
    mockup's measured 50%-toward-white legibility transform, and it stays: it is
    what holds the 4.1186:1 floor `seed.ts` derives.

    `-webkit-text-stroke` is explicitly ZEROED (owner decision 2026-10-28): the
    stroke was painting a ring in the tag's own colour, which on the tile's dark
    plate read as the wrong-coloured outline the owner rejected
    («обводка не в тот цвет, либо выруби обводку»). The declaration is kept as an
    explicit `0` rather than deleted so no UA or later legacy port can reintroduce
    one silently, and the contrast floor above is carried by the ink alone.
  */
  /* The `card` / `simple` ground: a 72% scrim over a photograph, where the ink
     must survive an ARBITRARY picture, so it is mixed 50% toward white rather
     than lifted to clear one known token. `below` overrides this inline with the
     sidebar's own `tagChipWash` paint — see `chipPaint`. */
  color: color-mix(in srgb, var(--gv-meta-colour, white) 50%, white);
  background: color-mix(in srgb, currentColor 12%, rgba(6, 8, 12, 0.88));

  -webkit-text-stroke: 0;

  /*
    ── THE CHIP IS THE SIDEBAR'S CHIP ───────────────────────────────────────────
    OWNER DECISION 2026-10-14, and it reversed a shipped one. The strip spent the
    day as a vision2f pill — `padding: 4px 12px`, `font-size: 11px`,
    `font-weight: 600`, `letter-spacing: 0.04em`, `border-radius: 20px` and a 10px
    inter-chip pitch, ported from
    `mediavault-home-pages/src/vision2f/HomeVision2f.vue`'s `.v2c-chip`
    (`:636-648`) and its pill row (`:716`) — and the owner rejected it:
    «теги делай не pills, а как в сайдбаре» and «всё равно место не хватает».

    THE REFERENCE IS THIS PROJECT'S OWN LIVE CHIP, not a mockup: the sidebar's
    `.gv-chip`, which `corners.css:60-71` holds as a VERBATIM reproduction of
    `static/css/base.css:241`'s `.tag-chip`. Ported line by line, with the source
    line next to the value:

      `padding: 2px 6px`        `corners.css:62`   (was the pill's `4px 12px`)
      `font-size: 12px`          `corners.css:65`   (was `11px`)
      `font-weight: 500`         `corners.css:66`   (was `600`)
      `border-radius: 4px`       `corners.css:63`   (was `20px`)

    `letter-spacing` is GONE rather than reset: `base.css:241` has none, and it was
    one of the two declarations that spent width the strip did not have.

    `font-weight: 400` (owner decision 2026-10-28) is one step below the
    sidebar's 500: the owner asked for «чуть меньше жирным», and the lighter stem
    still clears the same 4.1186:1 ink floor because the 50%-toward-white colour
    did not move. The stroke that used to fatten the stem is gone (see above), so
    the weight is the only thing left controlling the glyph's apparent thickness.

    The 1px VERTICAL margin stays load-bearing where under the pill it was zero:
    at 12px type inside an explicit `line-height: 12px` the glyph ink box is the
    line box, and the margin box below reserves 18px for it.

    NOW PORTED TOO, because this chip became a `<button>` (2026-11-09): the
    sidebar's `border: none` and `text-align: left` (`GallerySidebar.css:429-436`,
    `:453-470`) are repairs for a form control — a `<button>` keeps
    `border: 2px outset ButtonBorder` and `text-align: center` from the UA sheet
    whether the author wants them or not. The chip had to become a real control so
    a reader can MARK a tag without opening the viewer (see `onChipClick`), so the
    two repairs are now required here as well: without `border: none` the UA's 2px
    outset edge lands INSIDE the 18px box this strip is measured at, and the
    caption arithmetic silently gets 4px taller. `pointer-events: auto` is the
    third: `.gv-meta` is `pointer-events: none` so the strip cannot swallow the
    tile's own click, and a control that cannot receive a click is not one.

    The sidebar's `transition: opacity 0.15s ease` stays unported — the state
    change here is a paint swap on click, and motion is not this change's to add
    (`GalleryUiFxMotionGates`).

    `GalleryTileChipSidebarGeometry.test.ts` asserts every one of these against the
    sidebar's OWN sheet rather than against a literal, so the two chips cannot
    drift apart again.
  */
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 12px;
  font-weight: 400;
  border: none;
  text-align: left;
  pointer-events: auto;

  /*
    The chip is an INLINE BLOCK, not a flex item. The 4px `gap` of the sidebar's
    chip ROW (`GallerySidebar.css:413-417`, `display: flex; gap: 4px`) is folded
    onto the right margin here, because this strip is a block of inline-blocks and
    `gap` has no row to live on — the same move legacy's `gap: 2px`
    (`mediavault.css:131`) already made, at the sidebar's width.

    `margin: 1px 5px 1px 1px` is therefore the sidebar's `margin: 1px`
    (`corners.css:64`, restated at `GallerySidebar.css:490`) on three sides and
    `5px` on the right, so the RENDERED pitch is `5 + 1 = 6px` — the pitch the
    sidebar actually paints, which is `gap 4 + margin-right 1 + margin-left 1`,
    and which that sheet's own comment spells out at `:409-412` («The gap ALONE is
    not the chip pitch: base.css:241's `margin: 1px` adds to it, for 6px»). Six
    against the pill's ten is 4px per chip, and the padding change is another 12.

    It cannot overflow the strip: in inline layout the space an inline-block may
    occupy already excludes its own margins, so `max-width: 100%` below can never
    push a chip past the strip's right edge for `overflow: hidden` to crop.

    `line-height: 12px` is what makes the reservation true. It is EXPLICIT, not
    inherited, and it is the one number here the SIDEBAR cannot supply: the sidebar
    chip has no `line-height` and takes the UA's `normal`, which is a font-metric
    answer the packer cannot know before layout. The chip box is therefore exactly
    `12 + 2 + 2 + 1 + 1 = GALLERY_CHIP_ROW_HEIGHT` (18) at the base 12px AND at
    density `s`'s 9px, whatever the font size is.

    `vertical-align: top` stops the inline-block's baseline from adding descender
    space under the line box, which would make every painted row taller than the
    row the packer reserved.
  */
  display: inline-block;
  vertical-align: top;
  margin: 1px 5px 1px 1px;
  line-height: 12px;

  /*
    ── A PHYSICALLY LONG LABEL WRAPS; IT IS NEVER SHORTENED ────────────────────
    This rule used to end in the truncation trio:

        max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;

    and it dropped characters. Measured in Chromium at 1440x900, `below`: a chip
    wider than its own tile lost the tail of its tag, and `kono_subarashii_sekai_
    ni_shukufuku_wo!` — ~150px of text inside a 148px content box at density `s` —
    lost most of itself. The owner's rule is that content is never dropped to fit,
    so the constraint stays and only the failure mode changes: the chip still may
    not exceed the strip, and reaching that limit now produces a SECOND LINE.

    Three declarations, each load-bearing, and none of them is "delete the ellipsis
    and hope":

      `max-width: 100%`   — UNCHANGED. The chip may still not widen its tile, so
                            the packer's box and the wall's column count are
                            unaffected. This is the constraint; only its
                            consequence changed.
      `white-space: normal` — STATED, not merely omitted. `corners.css:69` still
                            declares a GLOBAL `.gv-chip { white-space: nowrap }`,
                            it is still in the cascade, and this rule has to
                            outrank it rather than merely not repeat it.
      `overflow-wrap: anywhere` — makes an UNBREAKABLE label break at the box edge
                            instead of overflowing it. `break-word` would not do:
                            the sidebar chip is a flex item whose automatic minimum
                            size is its min-content, and only `anywhere` lowers
                            that minimum so the label can wrap inside `max-width`.

    `overflow: hidden` is GONE with the ellipsis — it was only ever the other half
    of the crop — and `GalleryUiCaptionMeasure.test.ts` pins that absence.

    THE PACKER IS UNAFFECTED, and that is not a hope. A wrapped chip is a taller
    chip, so the caption is taller, and `use-gallery-caption-measure.ts` measures
    the painted `.gv-chips` box with one shared `ResizeObserver` and
    `galleryCaptionHeightFor` prefers that measurement over the chip-count
    estimate. The strip declares no `height` and no `max-height`, so its height IS
    its content's — which is the only reason the measurement can be trusted as the
    reservation. `GalleryTagLabelDecoding.test.ts` §7 pins the reservation against
    a taller measured strip.
  */
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

/* ── THE CHIP'S NON-COLOUR CUES (2026-09) ────────────────────────────────────
   Both STATES — rest and selected — are painted by `chipPaint()` through the same
   `tagChipWash` the sidebar uses, so the two chips are the same colour by
   construction rather than by matching two CSS formulas (owner, 2026-11-14).

   What stays here is everything that is NOT colour, because it is what makes the
   state readable without it: the ring, the weight. `[aria-pressed]` is the state
   carrier, and the ring plus 700 are two independent cues — colour is never the
   only one. */
.gv-chip[aria-pressed='true'] {
  box-shadow: 0 0 0 1px currentColor;
  font-weight: 700;
}



/* A chip is focusable, so it needs its own ring — the tile's is on the tile. */
.gv-chip:focus-visible {
  outline: 2px solid var(--focus-ring, currentColor);
  outline-offset: 1px;
}

/*
  Density `s` drops the CHIP, never the content — and it drops TYPE ONLY.

  It declares `font-size` and NOTHING else, which is the load-bearing part: the
  chip's `line-height: 12px`, `padding: 2px 6px` and `margin: 1px 5px 1px 1px`
  above are explicit, so this step's smaller type lands in the SAME 18px box the
  packer reserved. Restating any of them here would re-cut the row at exactly the
  density whose painted height is no longer its measured one, and
  `GalleryTileChipSidebarGeometry.test.ts` pins that it does not.

  The step also had to survive the pill restyle that preceded it, which made every
  chip WIDER: 11px type with 0.04em of tracking inside `12px` of inline padding
  plus a 10px gap spends ~46px more per chip than the `10px` / `1px 5px` / 2px gap
  did. That is the arithmetic the owner rejected with «всё равно место не хватает»,
  and the sidebar's chip reverses it: `12px` type with NO tracking inside `6px` of
  inline padding plus a 6px pitch. Measured at 160px there are 148px of inner width
  after `.gv-meta`'s 6px padding, so a pair of `inoue_orihime`-length chips fits on
  one line at `s` with room to spare — where the pill needed a second line for the
  pair. A second line is still a legal answer, because the strip is not clamped and
  the caption is measured. What is forbidden is the other repair: `nowrap`,
  `overflow: hidden` and an ellipsis all keep the box tidy by DROPPING TAGS, which
  is the defect that was replaced. `s` keeps its two-line portrait / `unknown`
  budget for exactly that reason (`use-gallery-card-style.ts`'s `LINE_BUDGET`).
*/
.gv-tile[data-density='s'] .gv-chip {
  font-size: 9px;
}

/*
  The badge's OWN label — the triangle plus the uppercase extension. It is no
  longer the video tile's stand-in for the strip (legacy's `.video-label`,
  `gallery.js:392`): the chips render underneath it on a clip too, so this is a
  format badge and nothing more.

  `inline-flex` is what puts the polygon and the text on one baseline instead of
  letting the 10px type dictate the 10px box's line box; `gap` is the 3px that
  separates them. The `font-size` / `font-weight` pair is unchanged from when this
  styled a caption row — legacy leaves `.video-label` unstyled, and the strip's own
  10px / 500 is what keeps the two from reading as different systems now that they
  sit in the same corner of the same box. `nowrap` because a broken "MP/4" is
  worse than a badge that overflows its corner into nothing.
*/
.gv-ext {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: #fff;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}

/* ---------- SFW mode ---------- */
/*
  The mask is CSS over ALREADY-LOADED bytes. Nothing about the request changes:
  the preview `<img>` is the same `/api/thumbnail` URL, the backdrop copy and the
  hover original are the same files they always were, so this adds no fetch and
  no API branch — it hides what is already in the DOM.

  The mask's blur goes on the LAYERS, not on `.gv-media`. That box is the flight's
  subject: `GalleryGrid.vue` owns every phase rule that touches it, so a resting
  declaration here would either fight those rules or be silently replaced by them
  exactly when the picture is in the air.
  Blurring `.gv-img` / `.gv-original` / `.gv-video` individually also keeps the
  mask on the hover original and the hover clip, which mount on top of the
  preview and would otherwise show the file unobscured under a pointer.

  `filter: blur()` keeps the element's layout box, which is why the caption does
  not reflow: the chip still occupies exactly the rows `data-chip-lines` reserved
  and `use-gallery-caption-measure` measured.

  THE TRANSITION IS NOT DECLARED HERE. `GalleryGrid.vue` owns it, with `:deep()`,
  for the same reason it owns every other `filter` transition on these layers
  (the flight's `leave` / `reveal`), and because the three suites that count this
  file's motion declarations (`GalleryTileCaption{,BlurSurface,Legibility}`) pin
  that count exactly. It is one 180ms `filter` transition, gated there.
*/
.gv-tile[data-sfw-mask='true'] .gv-img,
.gv-tile[data-sfw-mask='true'] .gv-ghost,
.gv-tile[data-sfw-mask='true'] .gv-original,
.gv-tile[data-sfw-mask='true'] .gv-video {
  filter: blur(22px) saturate(0.75);
}

/*
  ── THE TAGS ARE NOT MASKED, AND THE RULE THAT DID IT WAS DELETED ───────────
  `.gv-tile[data-sfw-mask='true'] .gv-chip { filter: blur(6px) }` used to sit
  right here, on the argument that a frosted label keeps the strip's metrics. The
  owner removed that argument on 2026-11-06: «хештеги можно показывать в gallery».
  A tag list is the index of the collection — it is what makes the wall navigable
  — and frosting it left the mode harder to use than no mode at all. The mask now
  covers the PHOTOGRAPH and nothing else, here and in `GallerySidebar.css`; see
  the note in `shared/sfw/index.ts` before re-adding it, and note that the
  lightbox's `.tag-chip` rule is untouched on purpose (its surface is its own).
*/

/* ---------- entrance (J6) ---------- */
/*
  Legacy: `@keyframes pageFadeIn { from { opacity:0; transform:translateY(6px) }
  to { opacity:1; transform:translateY(0) } }` (`mediavault.css:312`). The
  duration and easing are ported verbatim; the `to` keyframe is NOT, because
  legacy's cards are in normal flow and an implicit `to` here would be the
  packer's per-tile translate.

  So this is not literally `pageFadeIn`, and it is not named as though it were.

  IT ANIMATES `scale`, NOT `transform` — and that is a bug fix, not a tidy-up.
  The tile's placement lives in `translate: var(--gv-x) var(--gv-y)` (see the
  `.gv-tile` rule), and individual transform properties compose
  translate → rotate → scale → transform. A keyframe that restated the offset as
  `transform: translate3d(...)` therefore applied it TWICE: measured on the live
  wall at 1440×900, every tile landed on a 456 px pitch in a 228 px grid for the
  first ~2 seconds of a load — the owner's «один, пропуск, два, пропуск».
  Animating `scale` alone leaves the placement where the packer put it.
*/
@keyframes gv-page-fade-in {
  from {
    opacity: 0;
    filter: blur(14px);
    scale: 0.9;
  }
  55% {
    opacity: 1;
  }
  to {
    opacity: 1;
    filter: blur(0);
    scale: 1;
  }
}

/* ---------- reduced motion ----------
   Three SEPARATE blocks so that disabling one gate disables exactly one behaviour.

   ORDER IS LOAD-BEARING: `use-hover-preview.spec.ts:692` finds this file's gates
   with `lastIndexOf('@media (prefers-reduced-motion: reduce)')` and asserts the
   tail it finds is the `.gv-original` one. Append a fourth block below and that
   spec silently starts reading a different gate — so a new gate goes in its own
   component (as the backdrop's does, in `TileBackdrop.vue`) or above the last.

   No gate touches `display`, `visibility` or `opacity`. A motion gate that
   hides content leaves a reduced-motion reader with no grid at all. */
@media (prefers-reduced-motion: reduce) {
  .gv-tile {
    animation: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gv-tile {
    transition: none;
  }

  /*
    The `simple` card style's reveal rides in this block rather than a fourth one,
    and deliberately so. `GalleryUiFxMotionGates.test.ts` pins the per-file gate
    COUNT in `ui/` exactly, and its stated reason is that a new local gate means a
    locally re-implemented animation. This is not one: it is the tile's OWN
    hover/focus transition, the same interaction J5's hover scale belongs to and the
    same block that already cancels it, and the only thing being neutralised is the
    strip's slide-and-fade. Splitting it out would buy one developer more precision
    at the cost of tripping a suite that reads this file by its gate list.

    `transition: none` and not `opacity: 1`: the reveal still HAPPENS, it just
    arrives without motion — a reduced-motion reader keeps the tags on focus, which
    is the accessibility floor, and does not lose them to a gate that hides content.
  */
  .gv-meta {
    transition: none;
  }
}

/* A THIRD, separate block so disabling the hover crossfade disables exactly one
   behaviour and leaves the tile's own entrance and hover transitions alone.
   `transition: none` and not `opacity: 1`: this must neutralise the ANIMATION
   only. The decode, the dwell and the staleness guard all still run, because
   reduced motion is about motion, not about function. */
@media (prefers-reduced-motion: reduce) {
  .gv-original {
    transition: none;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   NO HOVER, NO HIDDEN STRIP (2026-11-25)
   ═══════════════════════════════════════════════════════════════════════════
   `simple` — the default card style, since `show_gallery_tags` ships `False` —
   reveals `.gv-meta` on `:hover` / `:focus-within`. On a phone neither trigger is
   reachable: there is no hover, and a tap on the tile opens the lightbox rather
   than revealing anything. So the strip is permanently visible on any device
   without a hovering pointer.

   This is the guide's own rule rather than an invention — `natural-interactions`
   requires that details revealed on hover "must also appear on keyboard focus and
   be visible by default on devices without hover", and `form-factor-adaptation`
   makes the media query the switch. `(pointer: coarse)` is OR'd in for the hybrid
   laptop that reports `hover: hover` while its finger still cannot hover; the rule
   only ever ADDS visibility, so it cannot take a pointer path away.

   The `transition` declared above is left in place: with opacity pinned at 1 it
   has nothing to animate, and a second rule removing it would be a second answer
   to the same state. No `@media (prefers-reduced-motion)` block is added — this is
   not motion. */
@media (hover: none), (pointer: coarse) {
  .gv-tile[data-card-style='simple'] .gv-meta {
    opacity: 1;
    transform: none;
  }
}
</style>