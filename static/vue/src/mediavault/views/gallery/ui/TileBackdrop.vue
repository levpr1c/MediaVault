<script setup lang="ts">
/**
 * The blurred-thumbnail backdrop — the legacy gallery's `.file-card-bg`
 * (`mediavault.css:109-117`), ported whole.
 *
 * ── WHY IT IS ITS OWN FILE ──────────────────────────────────────────────────
 * The tile is at the project's pure-LOC ceiling and this layer is additive. It
 * is also genuinely separable: it reads two fields off the row (`width` /
 * `height`), takes the preview URI as a prop, and owns every rule that decides
 * where a blurred copy of the thumbnail sits. None of that is packer geometry,
 * so nothing in this file can move a tile or resize one.
 *
 * ── A PRE-BAKED BLUR BITMAP, NOT A `filter` ─────────────────────────────────
 * The blur is real AVIF from `/api/thumbnail?…&blur=16` (`blurUrl`), not a CSS
 * filter over the sharp preview. `filter: blur()` used to sit on this rule and it
 * was measured OUT (2026-11-29). Chromium, 390×844 CSS px at DPR 3, software
 * raster (`--disable-gpu`, ONE raster thread), the live 30-tile page, 3000 px of
 * scripted scroll, TEN interleaved pairs on the same page (condition toggled
 * between rounds so the shared machine's load hits both sides):
 *
 *     `filter: blur(16px) brightness(.5) saturate(.5)` ground
 *         median `RasterTask` 46.9 ms   (range 30.0 – 362.2 across load spikes)
 *     baked-bitmap ground (this file)
 *         median `RasterTask` 24.8 ms   (range 14.0 – 52.3)
 *     paired median ratio 2.10×  (1.77 – 6.93)
 *
 * The absolute numbers move with the machine's load; the RATIO is the result, and
 * it is ONE surface per tile — a tile-sized `filter` layer that `.gv-media` covers
 * completely once the photograph paints.
 *
 * `core/data/media.ts` records the same law from the page flight («the price is
 * the number of filtered SURFACES, not the radius»), and `blurUrl` is the answer
 * it already ships: a blur baked once, server-side, into a bitmap the wall warms
 * for every on-screen tile before a flight needs it. So this element spends no
 * filter, allocates no filter surface, and asks for no URL the wall was not
 * already fetching.
 *
 * `backdrop-filter` remains banned on every gallery surface, and it was never
 * this layer's property: it re-samples everything painted BEHIND the element —
 * the wall — which is the jank the project refused when it declined to copy
 * vision 2f's glass tiles literally. After this change there is no `filter` on
 * this layer at all.
 *
 * ── IT ADDS NO CONTAINING BLOCK ─────────────────────────────────────────────
 * `inset: -30px` resolves against the nearest positioned ancestor. Legacy's
 * `.file-card` is `position: relative` (`mediavault.css:76`); here the packer
 * has already made `.gv-tile` `position: absolute`, so this is mounted as a
 * DIRECT CHILD of the tile and inherits exactly that one containing block — no
 * ancestor gains `position: relative` for it. The inset therefore bleeds 30px
 * past the packed box and is clipped away by the tile's existing
 * `overflow: hidden`: it cannot change the tile's computed height, cannot
 * contribute a scrollbar, and re-measures nothing.
 *
 * ── `mediaHeight` — WHEN THE TILE IS TALLER THAN ITS IMAGE ───────────────────
 * In `card` / `simple` the image IS the tile, so the tile-sized bleed is right:
 * the strip overlays the bottom of the photo and a blurred wash behind it is the
 * intended design (legacy's `.file-card-bg`, `mediavault.css:106-124`).
 *
 * `below` (`GalleryTile.vue`) is the one mode where that is false. The tile box
 * is `placement.height + GALLERY_BELOW_CAPTION_HEIGHT`, so an unbounded backdrop
 * covers a 28px row BELOW the image — text on `blur(16px)`, measured unreadable.
 * `mediaHeight` is the image box's own height; a positive value bounds this layer
 * to it, and `0` (the default, and what the two overlay modes pass) means exactly
 * what it always meant: bleed on all four sides, the legacy behaviour.
 *
 * The bound is written as an inline `height` rather than a custom property
 * because there is nothing for a stylesheet rule to override here — `top: -30px`
 * is the sheet's own and the row-major/packer stylesheets never touch this
 * element — and because a bounded backdrop must resolve against the IMAGE box
 * rather than the tile's content box, which is 2px shorter (`.gv-tile` is
 * `box-sizing: border-box` with a 1px border, `mediavault/style.css:32`). An
 * `inset`- or `height: 100%`-based bound would land 2px off; `top` + an explicit
 * height is exact and needs no knowledge of the tile's border at all.
 */

import { computed } from 'vue'

import { blurUrl } from '../core/data/media'
import type { GalleryFile } from '../core/types'
import { orientationOf, type Orientation } from './use-gallery-priority-tags'

const props = withDefaults(
  defineProps<{
    /**
     * The row. `width` / `height` decide the `background-position`, and `path` is
     * what `blurUrl` bakes the blur from; the sharp URI still arrives as its own prop.
     */
    item: GalleryFile
    /**
     * The item's SMALL preview URI — the PRESENCE check, not the bitmap: an empty
     * string means "this row has no thumbnail", and this layer does not mount for
     * it. The pixels come from `blurUrl(item)` (the baked twin of this same preview,
     * `core/data/media.ts`), never from the original: a blurred wash pays 13× the
     * decode per tile for detail the blur destroys.
     */
    source: string
    /**
     * `below` only. The IMAGE box's height in CSS pixels, or `0` for the two
     * overlay modes where the image is the whole tile and the backdrop is left
     * bleeding 30px past it exactly as legacy does.
     */
    mediaHeight?: number
  }>(),
  // `0` is the default rather than a required prop, so the two overlay modes —
  // and any caller not threaded yet — keep the legacy unbounded bleed rather
  // than mounting a backdrop sized to nothing.
  { mediaHeight: 0 },
)

/**
 * The bleed `inset: -30px` gives this layer, in the ONE place the bounded branch
 * below needs it as a number rather than a declaration. `-30` puts this layer's
 * top edge 30px above the tile's padding box, so a `height` of
 * `mediaHeight + BACKDROP_BLEED` ends the layer's bottom edge EXACTLY on the
 * image's bottom edge: `top + height = -30 + mediaHeight + 30 = mediaHeight`.
 *
 * The bleed BELOW the image is deliberately dropped. Its whole job (see the
 * `inset` note in the sheet below) is to give the 16px blur real pixels to
 * sample right up to the clip edge — and under the image there is no clip edge
 * worth softening, because the next thing down is the caption's own opaque
 * plate. `__tests__/GalleryTileBelowCaptionSurface.test.ts` reads the `-30px`
 * out of the stylesheet and asserts the two numbers agree, so this constant
 * cannot drift from the declaration it mirrors.
 */
const BACKDROP_BLEED = 30

/**
 * `--bg-pos` per orientation, verbatim from `mediavault.css:138-140`. A
 * landscape tile keeps its horizon on the floor line; a portrait tile hugs its
 * right edge, which is where the subject survives the centre crop; a square
 * takes the plain centre.
 */
const BACKGROUND_POSITION: Readonly<Record<Orientation, string>> = {
  landscape: 'center bottom',
  portrait: 'right center',
  square: 'center',
}

const orientation = computed<Orientation | undefined>(() =>
  orientationOf(props.item.width, props.item.height),
)

/**
 * The image rides in on a custom property rather than as an inline
 * `background-image`, which is exactly how the reference does it: `gallery.js:401`
 * writes `style="--thumb:url(...)"` and the stylesheet consumes it
 * (`tagfetch.css:150`). Two reasons to keep that shape rather than inline the
 * declaration directly:
 *
 *   · it is the mechanism `--gv-bg-pos` uses too, so both halves of the backdrop
 *     are published the same way and read in the same place;
 *   · a custom property is stored as an unparsed token stream, so a percent-
 *     encoded `data:` URI survives intact — and it stays readable from a unit
 *     test. Setting `background-image` inline drops such a value outright in
 *     `happy-dom`, which would make the preview-not-original rule untestable.
 *
 * The URL is quoted because a seed preview is a percent-encoded `data:` URI;
 * `encodeURIComponent` escapes the double quote, so the quotes here are the only
 * delimiters and no value can terminate the declaration early.
 *
 * `--gv-bg-pos` is published ONLY when the orientation is known, so an unknown
 * row reaches the stylesheet with the variable unset and takes the fallback the
 * rule already declares. Legacy spells it `--bg-pos`; the `gv-` prefix is this
 * project's convention for custom properties a component publishes, and nothing
 * outside this element reads either one.
 *
 * `height` is published ONLY in `below`. `0` — the default, and what `card` and
 * `simple` pass — omits the key entirely, so the sheet's `inset: -30px` keeps
 * owning all four edges and those two modes are byte-for-byte unchanged.
 *
 * The bitmap published is the PRE-BAKED defocused twin (`blurUrl`), not the sharp
 * preview: see the sheet's WHY (`filter` is gone from this layer).
 */
const blurSource = computed<string>(() => blurUrl(props.item))

const style = computed<Record<string, string>>(() => {
  const known = orientation.value
  return {
    '--gv-backdrop-image': `url("${blurSource.value}")`,
    ...(known === undefined ? {} : { '--gv-bg-pos': BACKGROUND_POSITION[known] }),
    ...(props.mediaHeight > 0 ? { height: `${props.mediaHeight + BACKDROP_BLEED}px` } : {}),
  }
})
</script>

<template>
  <!--
    `v-if` rather than a permanently mounted layer at zero opacity: legacy keeps
    a thumbnail-less card's backdrop in the paint tree and only fades it out
    (`mediavault.css:118-120`), which costs a full-size compositing layer for a
    frame it will never show. An item with no preview has nothing to blur, so
    there is nothing to keep.
  -->
  <span v-if="source" class="gv-backdrop" :data-orientation="orientation" :style="style" aria-hidden="true" />
</template>

<style scoped>
/*
  `inset: -30px` BLEEDS the layer 30px past the tile on all four sides, so the
  16px blur samples real pixels right up to the tile's own clip edge. Without the
  bleed the blur would ramp toward transparency over the last ~16px INSIDE the
  tile and the backdrop would read as a vignette instead of a wash
  (`mediavault.css:110`).

  `z-index: 0` with the content layer at 1 is legacy's own split
  (`mediavault.css:116` and `:122`); both numbers are load-bearing and neither
  is a default worth inheriting by accident.

  This rule owns the box UNBOUNDED. When `mediaHeight` is positive the script
  publishes an inline `height` instead, and with `top` also set the over-
  constrained `bottom` is dropped (CSS 2.1 §10.6.4) — so the layer starts 30px
  above the tile and ends on the image's bottom edge instead of the tile's.
*/
.gv-backdrop {
  position: absolute;
  inset: -30px;
  z-index: 0;
  background-image:
    linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)),
    var(--gv-backdrop-image);
  background-repeat: no-repeat;
  background-size: cover;
  background-position: var(--gv-bg-pos, center bottom);
  /*
    ── NO `filter` ON THIS LAYER (2026-11-29, MOBILE SCROLL PASS) ──────────────
    It used to carry `blur(16px) brightness(0.5) saturate(0.5)`. Measured out: the
    file header carries the experiment (ten interleaved pairs, same page) —
    `RasterTask` 46.9 ms as a CSS-filter layer against 24.8 ms as a baked bitmap,
    paired median 2.10×. `core/data/media.ts` had already recorded the same law for
    the page flight («the price is the number of filtered SURFACES, not the
    radius») and answered it with `blurUrl`. This layer now does what the flight
    does. The caption band the reader actually sees — `.gv-media::before` in
    `GalleryTile.vue` — keeps its filter and is UNCHANGED; it is masked to a ~96 px
    strip and was never the expensive one.

    WHY IT IS SAFE FOR THIS LAYER SPECIFICALLY, and it is the whole reason the fix
    lands here and not on the visible wash: `.gv-media` is `z-index: 1` at `inset: 0`
    with a 100 %×100 % `<img>`, so once the photograph has painted it COVERS this
    element completely. It is the ground only while the preview decodes, or when
    `/api/thumbnail` answers with the original and the `<img>` cannot fill the box.
    So the LOOK AT REST is untouched — the pixels behind the photograph are still
    exactly the same wash, and nobody was looking at them.

    THE DIM IS NOW A GRADIENT, NOT A FILTER. `brightness(0.5)` over a surface is
    exactly `50 % black painted over it` (alpha compositing), so the luminance —
    the quantity the measured 6.00:1 → 6.27:1 floor was about — is identical, and
    it costs a second background layer instead of a filter pass. `saturate(0.5)`
    has no filter-free equivalent and is DROPPED: the layer is a decode-window
    placeholder that a photograph covers, and a slightly more chromatic ground for
    one frame is the cheapest thing this fix trades away. Stated, not hidden.

    THE BLUR RADIUS MOVES from a CSS `16px` to the endpoint's own `16`
    (`BLUR_RADIUS` in `core/data/media.ts`, one of `config._THUMB_BLUR_RADII`), baked
    into a bitmap the wall ALREADY warms for every on-screen tile
    (`GalleryGrid.scheduleIdleWarm` pushes `blurUrl(item)` before the flight needs
    it), so this element adds no request the page was not already making.

    The visible caption wash (`.gv-media::before`, `GalleryTile.vue`) KEEPS its
    `filter` and is untouched: it is masked to a ~96 px band, so it measured 8 ms of
    the 96 ms the same experiment attributed — the expensive one was always this
    full-tile ground.

    `brightness()` on this layer cannot burn a tile to black the way it did the
    deleted bento photo zone (`d12cad7`): the darkened surface is a DECODE-WINDOW
    PLACEHOLDER, and darker is the direction this work wants. */
  opacity: 0.85;
  transition: opacity 300ms;
  pointer-events: none;
}

/*
  Legacy's `transition: opacity .3s` is driven by `:has()` fading the layer OUT
  when a row has no thumbnail (`mediavault.css:118-120`) — a load/unload fade,
  not a hover one, and there is no hover rule anywhere on `.file-card-bg`. This
  layer mounts already at its final opacity, so the declaration is carried for
  parity with nothing currently observing it; it is gated below so it can never
  become motion the day some future state starts changing one of these values.

  The gate declares `transition: none` and nothing else — no `display`, no
  `visibility`, no `opacity`. A motion gate that hides content would leave a
  reduced-motion reader with a tile whose backdrop vanished and nothing in its
  place.
*/
@media (prefers-reduced-motion: reduce) {
  .gv-backdrop {
    transition: none;
  }
}
</style>