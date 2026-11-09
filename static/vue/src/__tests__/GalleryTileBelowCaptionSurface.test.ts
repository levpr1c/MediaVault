import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'

import { cssBlock, declaration, readUi, stripComments } from './galleryCss'
import TileBackdrop from '../mediavault/views/gallery/ui/TileBackdrop.vue'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import { GALLERY_BELOW_CAPTION_HEIGHT } from '../mediavault/views/gallery/ui/use-gallery-card-style'
import type { GalleryStyleMode } from '../shared/galleryCardStyle'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — in `below`, the caption is a ROW on the tile's own
 * surface, not a caption painted over the tile's blurred backdrop.
 *
 * ── THE MEASURED DEFECT ────────────────────────────────────────────
 * Browser, `below`, one tile, 277px wide:
 *
 *   .gv-tile     BUTTON  y 137..364  h 227   overflow: hidden
 *   .gv-backdrop SPAN    y 108..393  h 285   filter: blur(16px)  opacity .85
 *   .gv-media    SPAN    y 138..337  h 199   ← the image box
 *   .gv-meta     SPAN    y 337..365  h  28   ← the caption row
 *   .gv-chips    SPAN    y 342..360   "1girls · ass · blush · breasts · closed_eyes"
 *
 * The layout arithmetic is CORRECT — 227 = 199 + 28, the caption is below the
 * image, tile overlaps are 0 — and the paint was wrong twice over:
 *
 *   1. `.gv-meta` USED TO BE a CHILD of `.gv-media`, so `.gv-media` was its
 *      clipper. Its own inline `top` is `placement.height` — EXACTLY the media
 *      box's height — so the entire 28px row fell outside the clip and painted
 *      NOTHING. The two rects above are disjoint: that is what a clipped child
 *      looks like. (Fixed then with `overflow: visible` on the media box in
 *      `below`.)
 *   2. `.gv-backdrop` is a child of the TILE, not of `.gv-media`, and its
 *      `inset: -30px` sizes it to the tile — so `blur(16px)` reaches 30px below
 *      the image, straight under the text that was supposed to be there.
 *
 * Defect 2 is why `card` and `simple` must keep looking exactly as they do: in
 * those modes the strip overlays the bottom of the IMAGE, so a backdrop behind
 * it is the design (legacy's `.file-card-bg`, `mediavault.css:106-124`).
 *
 * ── DEFECT 1'S CAUSE IS GONE (2026-11-09), AND SO IS ITS FIX ───────
 * The caption is no longer a descendant of `.gv-media` at all: the chips are
 * `<button aria-pressed>`s and the picture is a `<button>` too, so the caption is
 * a SIBLING of the picture button (a button inside a button is invalid HTML). That
 * removes the clip by STRUCTURE instead of by exception, and the
 * `.gv-tile[data-card-style='below'] .gv-media { overflow: visible }` rule was
 * deleted with it — the media box now keeps `overflow: hidden` in every mode, the
 * way `card` / `simple` need it. §1 below asserts the new nesting, which is the
 * fact that made the exception obsolete.
 *
 * ── WHY SOURCE + A MOUNT, AND WHY NOT A LAYOUT ASSERTION ───────────
 * happy-dom has no layout engine and no cascade: it cannot tell us what is
 * painted. What it CAN prove is real: the inline styles Vue actually wrote and
 * the real DOM nesting, which is most of this defect (the box the browser
 * reported is the box these styles produce). The cascade — the media box's clip
 * and the plate's opacity — is asserted against the stylesheet TEXT with the
 * repo's own `cssBlock` / `declaration` helpers, for the same reason every other
 * gallery guard does. Nothing here claims the row LOOKS right.
 */

const TILE = readUi('GalleryTile.vue')
const TILE_CSS = stripComments(TILE)
const BACKDROP = readUi('TileBackdrop.vue')
const BACKDROP_CSS = stripComments(BACKDROP)

const TILE_STYLES = readFileSync(
  join(import.meta.dirname, '..', 'mediavault', 'style.css'),
  'utf8',
)

/** The measured tile: 277px wide, a 199px image, a 28px caption row. */
const IMAGE_HEIGHT = 199
const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 277, height: IMAGE_HEIGHT, column: 0 }

const ROW: GalleryFile = {
  path: 'gallery/row-0.jpg',
  name: 'row-0.jpg',
  tags: '1girls,ass,blush,breasts,closed_eyes',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}

function mountTile(cardStyle: GalleryStyleMode): VueWrapper {
  return mount(GalleryTile, {
    attachTo: document.body,
    props: {
      item: ROW,
      placement: PLACEMENT,
      fit: 'cover',
      priority: false,
      categories: {},
      cardStyle,
    },
  })
}

function mountBackdrop(mediaHeight: number): VueWrapper {
  return mount(TileBackdrop, { props: { item: ROW, source: '/api/thumbnail?path=a.jpg', mediaHeight } })
}

/** A CSS length in px, or NaN — so an assertion on a changed declaration fails numerically. */
function px(value: string | null): number {
  const m = /^(-?[\d.]+)px$/.exec(value ?? '')
  return m === null ? Number.NaN : Number(m[1])
}

/* ── 1 · THE CLIP ────────────────────────────────────────────────── */

describe('below · the caption is a row on the tile, a SIBLING of the picture button', () => {
  it('the caption is NOT nested inside .gv-media — the structural fix, not a clip exception', () => {
    const wrapper = mountTile('below')
    const media = wrapper.get('.gv-media').element
    // 2026-11-09: the chips are `<button aria-pressed>`s, so the strip cannot be a
    // descendant of the picture button and therefore is not a descendant of the
    // media box inside it either. This is the fact that made
    // `overflow: visible` on the media box obsolete.
    expect(media.querySelector('.gv-meta')).toBeNull()
    const tile = wrapper.get('.gv-tile').element
    const meta = wrapper.get('.gv-meta').element
    const hit = wrapper.get('.gv-tile__hit').element
    expect(tile.contains(meta)).toBe(true)
    expect(meta.parentElement).toBe(hit.parentElement)
    // And the backdrop is a child of the TILE, so `overflow: hidden` on the tile
    // — not on the media — is what has ever bounded it.
    expect(tile.querySelector('.gv-backdrop')).not.toBeNull()
    expect(media.querySelector('.gv-backdrop')).toBeNull()
  })

  it('the media box clips in EVERY mode — the `below` exception is deleted with its cause', () => {
    // `card` / `simple` depend on this clip: the scrim IS an overlay inside the
    // image box. `below` used to relax it per-mode because the caption lived
    // inside; it does not any more, and a rule that relaxes a clip nothing
    // crosses is the kind of exception that hides the next defect.
    expect(declaration(cssBlock(TILE_CSS, '.gv-media'), 'overflow')).toBe('hidden')
    expect(
      cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-media"),
      'a `below` media-box rule is back — nothing needs to escape that box any more',
    ).toBe('')
  })

  it('the caption is anchored at the image bottom, and the tile still contains it', () => {
    const wrapper = mountTile('below')
    const meta = wrapper.get('.gv-meta').attributes('style') ?? ''
    expect(meta).toContain(`top: ${IMAGE_HEIGHT}px`)
    expect(meta).toContain(`height: ${GALLERY_BELOW_CAPTION_HEIGHT}px`)
    // The tile box is still media + caption, so the row is inside the tile and
    // the tile's own `overflow: hidden` still clips it.
    const box = wrapper.get('.gv-tile').attributes('style') ?? ''
    expect(box).toContain(`height: ${IMAGE_HEIGHT + GALLERY_BELOW_CAPTION_HEIGHT}px`)
    expect(declaration(cssBlock(TILE_CSS, '.gv-tile'), 'overflow')).toBe('hidden')
    // …and the picture button stops at the image, so the caption is not part of
    // the control that opens the viewer.
    expect(wrapper.get('.gv-tile__hit').attributes('style')).toContain(`height: ${IMAGE_HEIGHT}px`)
  })
})

/* ── 2 · THE SURFACE ──────────────────────────────────────────────── */

describe('below · the caption sits on an opaque plate, never on blur(16px)', () => {
  const plate = cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")

  it('the plate is a solid surface, not a gradient and not a translucent mix', () => {
    const background = declaration(plate, 'background') ?? ''
    expect(background).not.toBe('')
    expect(background).not.toContain('gradient')
    // `color-mix(… , transparent)` is the 88% tile plate: in `below` the only
    // thing behind the row is the animated blob wall, and a moving gradient
    // under 10px type is not a legible ground.
    expect(background).not.toContain('transparent')
    expect(background).not.toContain('%')
  })

  it('the plate is the tile surface token, with the build’s own literal fallback', () => {
    // `var(--token, <literal>)` is this build's contract; a bare `var()` would be
    // CYCLIC if `--v2c-surface` were ever removed, which would drop the whole
    // declaration and put the caption back on the backdrop.
    const background = declaration(plate, 'background') ?? ''
    expect(background).toMatch(/^var\(--v2c-surface,\s*#[0-9a-f]{6}\)$/)
    // And the fallback must be the token's real dark value, not a guess.
    const token = /^\s*--v2c-surface:\s*(#[0-9a-f]{6});/m.exec(TILE_STYLES)?.[1]
    expect(token).toBeDefined()
    expect(background).toContain(token as string)
    // …and the light theme has to override it, or the caption is a dark band on a
    // white card.
    expect(/\[data-theme="light"\][\s\S]*?--v2c-surface:\s*#/m.test(TILE_STYLES)).toBe(true)
  })

  it('the plate spans the full tile width at the image bottom', () => {
    // `inset: auto 0 auto 0` clears the base `bottom: 0`. Any narrower and the
    // backdrop would show at the row's sides.
    expect(declaration(plate, 'inset')).toBe('auto 0 auto 0')
    expect(declaration(plate, 'align-items')).toBe('center')
    expect(declaration(plate, 'padding')).toBe('0 6px')
  })

  it('the overlay modes keep their scrim — the plate change is `below` only', () => {
    const base = cssBlock(TILE_CSS, '.gv-meta')
    expect(declaration(base, 'background')).toContain('gradient')
    expect(TILE_CSS).not.toMatch(/\[data-card-style='(card|simple)'\][^{]*\{[^}]*background:\s*var\(--v2c-surface/)
  })
})

/* ── 3 · THE BACKDROP'S EXTENT ────────────────────────────────────── */

describe('the backdrop stops at the image edge in `below`, and only there', () => {
  /** The bleed the sheet bleeds by, read back out of the sheet itself. */
  const sheetBleed = Math.abs(px(declaration(cssBlock(BACKDROP_CSS, '.gv-backdrop'), 'inset')))

  it('the sheet still bleeds on all four sides for the unbounded case', () => {
    expect(declaration(cssBlock(BACKDROP_CSS, '.gv-backdrop'), 'inset')).toBe('-30px')
    expect(sheetBleed).toBe(30)
  })

  it('the bound is `image + the SAME bleed`, so the two spellings cannot drift', () => {
    const bleed = /BACKDROP_BLEED = (\d+)/.exec(BACKDROP)?.[1]
    expect(bleed, 'TileBackdrop must carry the bleed as a number').toBeDefined()
    expect(Number(bleed)).toBe(sheetBleed)
    expect(BACKDROP).toMatch(/props\.mediaHeight > 0 \? \{ height: `\$\{props\.mediaHeight \+ BACKDROP_BLEED\}px` \}/)
  })

  it('`below` hands it the IMAGE height; `card` and `simple` hand it 0', () => {
    expect(TILE).toMatch(/:media-height="mediaBoxHeight"/)
    expect(TILE).toMatch(
      /const mediaBoxHeight = computed<number>\(\(\) =>\s*captionHeight\.value > 0 \? props\.placement\.height : 0,/,
    )
  })

  it('THE ARITHMETIC — a bounded backdrop ends on the image bottom, above the caption', () => {
    const bounded = mountTile('below').get('.gv-backdrop').attributes('style') ?? ''
    const height = px(/height:\s*([^;]+)/.exec(bounded)?.[1] ?? null)
    // top = -bleed (the sheet) + height (inline) → the layer's own bottom edge.
    const backdropBottom = -sheetBleed + height
    const captionTop = px(/top:\s*([^;]+)/.exec(mountTile('below').get('.gv-meta').attributes('style') ?? '')?.[1] ?? null)

    expect(height).toBe(IMAGE_HEIGHT + sheetBleed)
    expect(backdropBottom).toBe(captionTop)
    expect(backdropBottom).toBe(IMAGE_HEIGHT)
    // …and it never reaches the tile's bottom edge, which is what a caption row
    // is. This is the measured defect, as an inequality.
    expect(backdropBottom).toBeLessThan(IMAGE_HEIGHT + GALLERY_BELOW_CAPTION_HEIGHT)
  })

  it('an UNBOUNDED backdrop (card / simple) is byte-for-byte the legacy layer', () => {
    for (const mode of ['card', 'simple'] as const) {
      const style = mountTile(mode).get('.gv-backdrop').attributes('style') ?? ''
      expect(style, `${mode} must publish no height`).not.toContain('height')
      expect(style).toContain('--gv-backdrop-image')
    }
    // `mediaHeight` defaults to 0, so an unwired caller gets the legacy bleed
    // rather than a 0px-tall or unbound layer.
    expect(BACKDROP).toMatch(/\{\s*mediaHeight:\s*0\s*\}/)
    expect(mountBackdrop(0).get('.gv-backdrop').attributes('style') ?? '').not.toContain('height')
    expect(mountBackdrop(IMAGE_HEIGHT).get('.gv-backdrop').attributes('style') ?? '').toContain('height')
  })

  it('the bound is a PROP, not a selector — the backdrop never learns the mode name', () => {
    expect(BACKDROP_CSS).not.toContain('data-card-style')
  })
})

/* ── 4 · THE BANS THAT SURVIVE ────────────────────────────────────── */

describe('the caption row changed no project ban', () => {
  it('no new blur: the backdrop keeps the pre-existing `filter`, nothing gained a backdrop-filter', () => {
    // STALE-PIN REWRITE, 2026-10-14. This row pinned the filter to the literal
    // `blur(16px)`, which is now only its FIRST function: the layer also carries
    // vision2f's `brightness(0.5) saturate(0.5)` (`HomeVision2f.vue:541-543`).
    // The invariant this row protects is unchanged and is now stated in two halves,
    // because "no NEW blur" and "no new BLUR RADIUS" are different claims:
    //
    //   · the radius is still 16px — legibility is a luminance problem, not a
    //     detail-frequency one, so widening the blur would cost paint on every tile
    //     in the wall and move no contrast;
    //   · the only additions are the two pointwise recolouring functions, which
    //     touch this layer's own pixels and are not a resample of anything behind
    //     it — which is the distinction from `backdrop-filter` the whole design rests
    //     on, and which the two absence assertions below re-check.
    //
    // Both are arithmetic in `GalleryTileCaptionLegibility.test.ts`; this row stays
    // the one that says which FUNCTION names are allowed to exist here at all.
    const filter = declaration(cssBlock(BACKDROP_CSS, '.gv-backdrop'), 'filter') ?? ''
    expect(filter).toContain('blur(16px)')
    expect(filter).toBe('blur(16px) brightness(0.5) saturate(0.5)')
    expect(TILE_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
    expect(BACKDROP_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
  })

  it('the tile still clips itself, still has no width cap, and still reads no viewport width', () => {
    const tile = cssBlock(TILE_CSS, '.gv-tile')
    expect(declaration(tile, 'overflow')).toBe('hidden')
    expect(declaration(tile, 'max-width')).toBeNull()
    expect(TILE_CSS).not.toMatch(/innerWidth/)
    expect(TILE_CSS).not.toMatch(/prefers-color-scheme/)
    expect(TILE_CSS).not.toContain('9999px')
  })

  it('both files keep exactly the reduced-motion gates they had', () => {
    // Counted on comment-stripped source, the way `GalleryUiFxMotionGates`
    // does: a WHY paragraph quoting the literal is not a gate, and quoting it
    // is a live trap at `GalleryTile.vue:807`.
    const gates = (src: string): number =>
      (src.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).length
    expect(gates(TILE_CSS)).toBe(3)
    expect(gates(BACKDROP_CSS)).toBe(1)
  })

  it('`card` / `simple` are still distinguished from each other and from `below`', () => {
    expect(declaration(cssBlock(TILE_CSS, ".gv-tile[data-card-style='card'] .gv-meta"), 'opacity')).toBe('1')
    expect(declaration(cssBlock(TILE_CSS, ".gv-tile[data-card-style='simple'] .gv-meta"), 'opacity')).toBe('0')
    // The overlap is won by the packer, not by paint order — a `z-index` here
    // would be the tell that someone papered over it.
    expect(cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")).not.toMatch(/z-index/)
  })
})