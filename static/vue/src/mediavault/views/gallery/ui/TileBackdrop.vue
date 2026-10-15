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
 * ── `filter: blur`, NOT A BLUR OF THE WALL BEHIND ───────────────────────────
 * `filter` blurs THIS ELEMENT'S OWN pixels — the copy of the thumbnail painted
 * into it. That is one blurred surface per row, and it is what the reference
 * does. The other property re-samples everything painted BEHIND an element,
 * which for a tile is the animated blob wall: N tiles each asking the
 * compositor to re-blur the wall underneath is precisely the jank this project
 * banned when it refused to copy vision 2f's glass tiles literally. The
 * distinction is load-bearing, and it is why this is a child CARRYING ITS OWN
 * IMAGE rather than a bare box sitting over the photo.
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

import type { GalleryFile } from '../core/types'
import { orientationOf, type Orientation } from './use-gallery-priority-tags'

const props = withDefaults(
  defineProps<{
    /** The row. Only `width` / `height` are read; the URL arrives as its own prop. */
    item: GalleryFile
    /**
     * The item's SMALL preview URI (`thumbs.ts:76`, ~200px) — never the 720px
     * original. A backdrop is a blurred colour wash: the blur destroys every
     * high-frequency detail the original would have added, so a full-size source
     * per tile buys nothing and costs roughly 13× the decode on a 30-tile page.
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
 */
const style = computed<Record<string, string>>(() => {
  const known = orientation.value
  return {
    '--gv-backdrop-image': `url("${props.source}")`,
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
  background-image: var(--gv-backdrop-image);
  background-repeat: no-repeat;
  background-size: cover;
  background-position: var(--gv-bg-pos, center bottom);
  /*
    ── `brightness` + `saturate`, PORTED — NOT INVENTED ───────────────────────
    `mediavault-home-pages/src/vision2f/HomeVision2f.vue:541-543`:
    `.v2c-tile--on .v2c-glow-wrap { filter: brightness(0.5) saturate(0.5) }` — the
    same two values, on the same role: the BACKGROUND layer under a text surface,
    dimmed and desaturated so what sits on top of it does not have to fight it.

    A `filter`, which blurs and recolours THIS ELEMENT'S OWN pixels. NOT
    `backdrop-filter`, which would re-sample the animated blob wall behind every
    one of 30–90 tiles; that is banned outright in this gallery and both sheets
    assert its absence. `blur(16px)` is what makes this layer a wash at all, and it
    is UNCHANGED on purpose — see the note above the rule for why its own pixels
    are the right ones to blur.

    THE RADIUS DOES NOT MOVE, and that is a measurement rather than a preference.
    Legibility here is a LUMINANCE problem, not a detail-frequency one: `blur(16px)`
    on a ~200px preview has already destroyed every high-frequency edge there is,
    and the quantity that decides whether a tag reads is how much of the photograph
    is suppressed under it. Raising the radius would cost real paint on every tile
    in the wall and move the contrast by nothing. What moved instead is the light:
    `brightness(0.5)` halves whatever preview produced, which is what turns a
    white thumbnail into a mid-grey field the chips can sit on.

    WHAT THIS LAYER ACTUALLY AFFECTS, stated plainly because the stacking makes it
    easy to overstate: `.gv-backdrop` is `z-index: 0` and `.gv-media` is
    `z-index: 1` at `inset: 0` with a 100%×100% `<img>` inside it, so once the
    photograph has painted it COVERS this layer completely. It is the ground only
    while the preview is still decoding, or when a thumbnail 404s and
    `/api/thumbnail` falls back to serving the original. Measured there — that
    worst case over all ten category/theme pairs — the dim lifts the floor from
    6.00:1 to 6.27:1.

    ── AND IT IS NOT THE BLUR THE READER SEES ───────────────────────────────────
    OWNER DECISION 2026-10-14: «и ты сделал только затемнение, блюра нету». An earlier
    version of this note claimed that reach was the WHOLE of the declaration, which
    was accurate about this element and wrong about the design: a wash that only
    exists for the decode window is not a treatment, and the owner's screenshot was
    right — a crisp photograph under a dark gradient, no blur anywhere.

    The visible wash is `.gv-media::before` in `GalleryTile.vue` — a second copy of
    this same image, at the same `inset` bleed, the same filter and the same
    `opacity`, painted at `z-index: 0` INSIDE `.gv-media`'s stacking context, so it
    lands above the photograph and below the caption. This layer stays exactly where
    it is and keeps exactly the job it was written for: it is the ground that exists
    before the photograph does, which is also the only thing that is there when
    `/api/thumbnail` answers with the original instead of a thumbnail.

    So there are TWO blurred surfaces per tile in `card` / `simple`. That is a real
    cost and it is recorded rather than hidden: `filter: blur` on a static
    background is rasterised once into a composited layer rather than re-run per
    frame, which is the entire difference from the banned `backdrop-filter`, but two
    of them is still two of them. `GalleryTileCaptionBlurSurface` §3 pins the two
    copies' `filter` and `opacity` EQUAL, so they cannot drift apart.

    The recorded `d12cad7` failure is not repeated here: `brightness()` on this
    layer cannot burn a tile to black the way it did the deleted bento photo zone,
    because the darkened surface here is a DECODE-WINDOW PLACEHOLDER and darker is
    the direction this work wants. */
  filter: blur(16px) brightness(0.5) saturate(0.5);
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