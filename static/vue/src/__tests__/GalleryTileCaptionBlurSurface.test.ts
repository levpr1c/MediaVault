import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount } from '@vue/test-utils'

import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'
import {
  GALLERY_CHIP_ROW_HEIGHT,
  GALLERY_CAPTION_STRIP_MARGIN,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — the tag strip's blurred backdrop is PAINTED, not merely
 * present in the source.
 *
 * ── THE REJECTED FIRST ATTEMPT ────────────────────────────────────
 * OWNER, 2026-10-14, twice: «и ты сделал только затемнение, блюра
 * нету». The first attempt shipped `blur(16px) brightness(0.5)
 * saturate(0.5)` on `.gv-backdrop` and documented — accurately — that
 * the layer was `z-index: 0` under an opaque `.gv-media` at
 * `z-index: 1`, so it was fully occluded and only ever a decode-window
 * placeholder. Measured in Chromium at 1440x900: `backdropAboveMedia:
 * false`, and a screenshot with a crisp photograph under a dark
 * gradient and no blur anywhere.
 *
 * The documentation was CORRECT and the outcome was still a failure:
 * a layer nobody can see is not a treatment. That is what this suite
 * exists to prevent, and it is a STRUCTURAL assertion on purpose —
 * the claim is about paint order, and paint order is the one thing a
 * screenshot cannot be trusted for.
 *
 * ── WHAT "ABOVE THE PHOTOGRAPH" HAS TO MEAN ───────────────────────
 * A blurred copy has to be VISIBLE, which means it has to paint OVER
 * the photograph in the caption band rather than be revealed through
 * it. `.gv-media` is `position: absolute; z-index: 1`, so it is a
 * stacking context and its descendants are ordered by CSS 2.1
 * Appendix E:
 *
 *   step 1  the context's own background      (`.gv-media`, clear)
 *   step 2  negative-stack children            (none)
 *   step 3  IN-FLOW, non-positioned           ← `.gv-img`
 *   step 6  positioned, stack level 0         ← `::before`, `.gv-original`, `.gv-video`
 *   step 7  positive stack levels             ← `.gv-meta` (1), `.gv-badge` (2)
 *
 * So `z-index: 0` on a positioned `::before` — which is ALWAYS the
 * first child box of `.gv-media` — lands at step 6: above the in-flow
 * preview at step 3, below the later positioned hover layers, and below
 * the caption at step 7. That is the only slot in the whole tile
 * where a blurred copy is above the photograph AND below the chips,
 * and these rows pin all four numbers of it.
 *
 * ── WHY A PSEUDO-ELEMENT AND NOT A NODE ───────────────────────────
 * `GalleryCoreHoverPreview` asserts `.gv-media`'s ELEMENT CHILDREN
 * exactly (`['gv-img','gv-original','gv-meta']`, and the video tile's
 * five). A blurred `<span>` in there would be a fourth layer in the
 * hover crossfade's contract, so the copy is generated instead:
 * `GalleryCoreHoverPreview` cannot see it, `use-hover-preview` cannot
 * disturb it, and it costs no node in the accessibility tree. §1b pins
 * THAT — mounted: no element under `.gv-media` carries the wash.
 *
 * ── WHAT happy-dom CANNOT DO ──────────────────────────────────────
 * It has no layout engine, no cascade and no paint. Nothing here can
 * prove a pixel of blur is visible; what it CAN prove is that the
 * layer exists, that its stacking is the one above, that it reads the
 * existing image source rather than a second one (mounted: the URL on
 * `.gv-media` is the same string `.gv-backdrop` publishes and the
 * `<img>` requests), that `below` does not generate it, and that the
 * caption geometry did not move. The visual confirmation needs a
 * browser, and this suite is the floor under it, not a substitute.
 *
 * ── PROSE vs THE THREE TIERS (2026-11-25) ─────────────────────────
 * Everything below is one of two things, and each `describe` says
 * which: MOUNTED rows assert what the tile renders (the URL pair, the
 * absence of a wash node, the caption's measured height); `contract
 * snapshot:` rows assert the stylesheet, because the artefact IS the
 * stylesheet — a pseudo-element's stacking numbers have no DOM and
 * `getComputedStyle` is `''` under this config. Rows that were neither
 * (gate counters, `innerWidth` bans, and a second copy of the chip
 * geometry owned by `GalleryTileChipSidebarGeometry`) are gone.
 * ═══════════════════════════════════════════════════════════════ */

const TILE_CSS = stripSfcComments(readUi('GalleryTile.vue'))
const BACKDROP_CSS = stripSfcComments(readUi('TileBackdrop.vue'))
const STYLES = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')

/** `pxOf` — a CSS length as a number, or NaN so a moved declaration fails numerically. */
function px(value: string | null): number {
  return Number(/^([\d.]+)px$/.exec(value ?? '')?.[1] ?? Number.NaN)
}

/**
 * The body of the ONE rule whose selector list names `.gv-media::before`.
 *
 * Whitespace-tolerant, because selector lists are wrapped across lines and
 * `cssBlock` would answer `''` for a rule that is right there. Matching the
 * RULE rather than the string also asserts the stronger claim: both modes
 * are generated from one declaration, so a future edit cannot blur `card`
 * and forget `simple`.
 */
function blurRule(): string {
  for (const rule of TILE_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = (rule[1] as string).replace(/\s+/g, ' ').trim()
    if (list.includes('.gv-media::before')) return rule[2] as string
  }
  return ''
}

/** The blur rule's selector list, whitespace-collapsed. */
function blurSelector(): string {
  const m = /([^{}]+)\{[^{}]*background-image:\s*var\(--gv-backdrop-image\)/.exec(TILE_CSS)
  return (m?.[1] ?? '').replace(/\s+/g, ' ').trim()
}

const ROW: GalleryFile = {
  path: 'gallery/row-0.jpg',
  name: 'row-0.jpg',
  tags: '1girls,ass,blush',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}
const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 275, height: 153, column: 0 }

function mountTile(cardStyle: 'card' | 'simple' | 'below', item: GalleryFile = ROW) {
  return mount(GalleryTile, {
    attachTo: document.body,
    props: { item, placement: PLACEMENT, fit: 'cover', priority: false, categories: {}, cardStyle },
  })
}

/** A `url("…")` out of an inline custom property, or `''`. */
function publishedUrl(el: { attributes: (name: string) => string | undefined }): string {
  const style = el.attributes('style') ?? ''
  return /--gv-backdrop-image:\s*url\("([^"]+)"\)/.exec(style)?.[1] ?? ''
}

/** The same, for `--gv-bg-pos`. */
function publishedPosition(el: { attributes: (name: string) => string | undefined }): string {
  return /--gv-bg-pos:\s*([^;]+)/.exec(el.attributes('style') ?? '')?.[1]?.trim() ?? ''
}

const MODES = ['card', 'simple', 'below'] as const

/* ── 1 · THE LAYER EXISTS, AND IT IS A PSEUDO ─────────────────────── */

describe('the blurred copy is one image, and it is not a fourth layer', () => {
  it('contract snapshot: a blurred layer is generated inside the media box', () => {
    // RED until `.gv-media::before` exists. Every other row in this file is
    // downstream of this one: a sheet with no blurred layer cannot be above
    // the photograph in any ordering.
    expect(TILE_CSS, 'no blurred copy is generated inside .gv-media').toContain('.gv-media::before')
    expect(declaration(blurRule(), 'content')).toBe("''")
  })

  it('it is a PSEUDO-ELEMENT: nothing under `.gv-media` carries a wash of its own', () => {
    // Mounted, not grepped. The property is "the copy adds no node": a
    // `<span class="gv-blur">` here would be the fourth layer in
    // `GalleryCoreHoverPreview`'s crossfade contract, and an inline
    // `background-image`/`filter` on any child would make the wash a node
    // whatever its class is called. Both are checked in all three modes.
    for (const mode of MODES) {
      const media = mountTile(mode).get('.gv-media')
      expect(media.find('.gv-blur').exists(), mode).toBe(false)
      for (const child of media.element.querySelectorAll<HTMLElement>('*')) {
        const style = child.getAttribute('style') ?? ''
        expect(style, `${mode} · ${child.tagName}.${child.className}`).not.toMatch(
          /background-image|(?:^|;)\s*filter\s*:/,
        )
      }
    }
  })

  it('the backdrop component is still mounted as a child of the tile — the decode ground', () => {
    for (const mode of MODES) {
      const wrapper = mountTile(mode)
      expect(wrapper.find('.gv-backdrop').exists(), mode).toBe(true)
      expect(wrapper.get('.gv-backdrop').element.parentElement, mode).toBe(wrapper.get('.gv-tile').element)
    }
  })

  /* ── 2 · THE STACKING, AS FOUR NUMBERS ──────────────────────────── */

  it('contract snapshot: the order, bottom to top — photo → blurred copy → scrim + chips → badge', () => {
    // CSS 2.1 Appendix E inside `.gv-media`'s stacking context. These four
    // declarations ARE the fix; the owner's complaint was that no blur was
    // painted, and this is the arithmetic that makes one painted.
    expect(declaration(cssBlock(TILE_CSS, '.gv-media'), 'z-index'), 'the context itself').toBe('1')
    expect(declaration(blurRule(), 'position'), 'the copy must be positioned to reach step 6').toBe(
      'absolute',
    )
    expect(declaration(blurRule(), 'z-index'), 'step 6 — above the in-flow preview').toBe('0')
    expect(declaration(cssBlock(TILE_CSS, '.gv-meta'), 'z-index'), 'step 7 — the chips stay on top').toBe('1')
    expect(declaration(cssBlock(TILE_CSS, '.gv-badge'), 'z-index')).toBe('2')
  })

  it('contract snapshot: the copy is the FIRST box of `.gv-media`, so the hover layers paint above it', () => {
    // `::before` is generated as the first child box whatever the markup says,
    // which is what puts it below `.gv-original` / `.gv-video` inside step 6.
    // Both are asserted as NOT negatively stacked, because a future
    // `z-index: -1` on either would drop the hover layer under the blur.
    expect(declaration(blurRule(), 'z-index')).toBe('0')
    for (const selector of ['.gv-original,\n.gv-video', '.gv-video']) {
      expect(declaration(cssBlock(TILE_CSS, selector), 'z-index'), selector).toBeNull()
    }
    // And the caption is never outranked: no rule may lift a photo layer or the
    // blur above `.gv-meta`'s own 1.
    expect(TILE_CSS).not.toMatch(/\.gv-(img|original|video)[^{]*\{[^}]*z-index\s*:\s*([2-9]|\d\d)/)
  })

  it('contract snapshot: `.gv-backdrop` keeps `z-index: 0` under the media box', () => {
    // The rejected attempt's temptation was to lift THIS layer above the photo.
    // It is still fully occluded and that is still correct: it is the ground the
    // preview paints over while decoding, and the `/api/thumbnail` 404 fallback.
    // The visible wash is the new copy; this one keeps its own job.
    const backdrop = cssBlock(BACKDROP_CSS, '.gv-backdrop')
    expect(declaration(backdrop, 'z-index')).toBe('0')
    expect(declaration(backdrop, 'inset')).toBe('-30px')
    // NO `filter` here any more — the blur is baked into the bitmap (2026-11-29).
    // A full-tile filtered surface cost 2.10× the raster of the same layer as a
    // baked bitmap (46.9 ms → 24.8 ms median, ten interleaved pairs), and this
    // element is completely covered by `.gv-media` once the photograph paints. The
    // dim is now a 50 % black layer in the same `background-image`, which is what
    // `brightness(0.5)` composited to anyway.
    expect(declaration(backdrop, 'filter')).toBeNull()
    expect(declaration(backdrop, 'background-image')).toBe(
      'linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)), var(--gv-backdrop-image)',
    )
    expect(TILE_CSS).not.toMatch(/\.gv-backdrop[^{]*\{[^}]*z-index/)
  })
})

/* ── 3 · ONE IMAGE SOURCE, NOT TWO ──────────────────────────────── */

describe('the blurred copy is the SAME image as the preview, not a second source', () => {
  it('the media box publishes a URL, and it is the URL the preview `<img>` requests', () => {
    // The property is "one resource in the HTTP cache, one decode". Asserting
    // the two strings are EQUAL is the only way to say that: a second `source`
    // computed, or a different size class, would produce two different URLs and
    // a second fetch. `backdropSource` publishes nothing for an empty source,
    // so this is also red if the guard is dropped and the property becomes
    // `url("")` — which browsers resolve against the document URL.
    for (const mode of MODES) {
      const wrapper = mountTile(mode)
      const url = publishedUrl(wrapper.get('.gv-media'))
      expect(url, mode).toMatch(/^\/api\/thumbnail\?path=/)
      expect(url, `${mode} · the copy must reuse the preview's own bytes`).toBe(
        wrapper.get('.gv-img').attributes('src'),
      )
    }
  })

  it('and `.gv-backdrop` publishes the SAME position, but the PRE-BAKED blur url', () => {
    // Two maps in two files (`BACKDROP_POSITION` in the tile, `BACKGROUND_POSITION`
    // in the backdrop). Custom properties inherit DOWN and not sideways, so the
    // media box has to publish its own copy of the pair; this row is what stops
    // the duplication drifting into two different background positions. It used
    // to be a source grep of both files — it now compares the rendered strings.
    const shapes = [
      { width: 1000, height: 1500, position: 'right center' },
      { width: 1600, height: 900, position: 'center bottom' },
      { width: 900, height: 900, position: 'center' },
    ] as const
    for (const shape of shapes) {
      const row = { ...ROW, width: shape.width, height: shape.height }
      for (const mode of MODES) {
        const wrapper = mountTile(mode, row)
        const media = wrapper.get('.gv-media')
        const backdrop = wrapper.get('.gv-backdrop')
        // Same resource/position agreement as before, one deliberate difference:
        // the ground paints the SERVER-BAKED twin (`&blur=16`) so it costs no
        // filter pass, and the wash inside `.gv-media` keeps the sharp preview.
        expect(publishedUrl(backdrop), `${shape.width}x${shape.height} · ${mode}`).toBe(
          `${publishedUrl(media)}&blur=16`,
        )
        expect(publishedPosition(media), `${shape.width}x${shape.height} · ${mode}`).toBe(
          publishedPosition(backdrop),
        )
        expect(publishedPosition(media)).toBe(shape.position)
      }
    }
  })

  it('contract snapshot: the copy reads the custom properties — no literal `url(` of its own', () => {
    expect(declaration(blurRule(), 'background-image')).toBe('var(--gv-backdrop-image)')
    expect(declaration(blurRule(), 'background-size')).toBe('cover')
    expect(declaration(blurRule(), 'background-position')).toBe('var(--gv-bg-pos, center bottom)')
    expect(declaration(blurRule(), 'background-repeat')).toBe('no-repeat')
  })

  it('contract snapshot: the reference layer keeps the filter, the ground does not', () => {
    // `mediavault.css:109-117`: `blur(16px)` at `opacity: .85`. The headline copy —
    // the masked BAND the reader actually sees — keeps both declarations unchanged.
    // The ground is the decode-window layer under it, and it traded its filter for
    // a baked bitmap: the two still agree on `opacity`, and the ONE place they are
    // allowed to differ is the blur mechanism, because the ground is occluded at
    // rest and the band is not. Pinned in both directions so neither can drift.
    expect(declaration(blurRule(), 'filter')).toBe('blur(16px) brightness(0.5) saturate(0.5)')
    expect(declaration(cssBlock(BACKDROP_CSS, '.gv-backdrop'), 'filter')).toBeNull()
    expect(declaration(blurRule(), 'opacity')).toBe(
      declaration(cssBlock(BACKDROP_CSS, '.gv-backdrop'), 'opacity'),
    )
  })
})

/* ── 4 · THE BAND, AND WHY IT IS THE MASK'S JOB NOW ─────────────── */

describe('contract snapshot: the copy is bounded to the caption band, and the photograph is not faded', () => {
  const band = declaration(blurRule(), 'mask-image') ?? ''

  it('the band is ON THE COPY — that is the whole difference from the rejected pass', () => {
    // The rejected attempt faded the PHOTOGRAPH out over the band to reveal the
    // layer underneath it. A layer underneath an opaque thing is invisible —
    // which is exactly what the owner measured. The mask now belongs to the
    // layer that is ON TOP, so it is the layer's own alpha that is shaped.
    expect(band, 'the blurred copy carries no band').not.toBe('')
    expect(band).toContain('linear-gradient')
    expect(band).toContain('to top')
    // FADED IN, not faded out: opaque where the chips are, dissolving upward into
    // the photograph. `transparent` at position 0 — the mask the PHOTOGRAPH used
    // to carry — would paint no blur at all where the tags actually sit.
    expect(band).toMatch(/#000\s+0\b/)
    expect(band).toMatch(/transparent\s+calc\(/)
    // Spelled inline, never through a `var()`: a component-local token is the
    // `--v2c-accent` defect in a new coat, and `GalleryPortTokensAndBackground`'s
    // containment test only accepts tokens from `style.css`, `ui/GalleryView.vue`'s
    // view-local block, or a runtime write.
    expect(band).not.toContain('var(')
  })

  it('the band is capped, so a SHORT tile is never all blur', () => {
    // Counted as DISTINCT values, not occurrences: the 56px is written twice
    // (once in the `transparent` stop, once inside the `calc`), so three textual
    // `min()`s describe two numbers.
    const lengths = new Set([...band.matchAll(/min\(\s*(\d+)px\s*,\s*([\d.]+)%\s*\)/g)].map((m) => m[1]!))
    const percents = new Set([...band.matchAll(/min\(\s*(\d+)px\s*,\s*([\d.]+)%\s*\)/g)].map((m) => m[2]!))
    expect([...lengths].sort()).toEqual(['40', '56'])
    expect([...percents].sort()).toEqual(['22', '34'])
    expect(band).toContain('calc(')
  })

  it('`mask-image` appears ONCE in the sheet, and it is the copy\'s', () => {
    // The regression this row exists for: putting the mask back on a photo layer
    // would fade the photograph AND leave a 15% hole under the copy's own
    // `opacity: .85`, and the band would read as a cross-fade to nothing rather
    // than to a blurred copy of the same picture.
    const masks = [...TILE_CSS.matchAll(/mask-image\s*:/g)]
    expect(masks, `mask-image declared ${masks.length}× — one layer may carry it`).toHaveLength(1)
    for (const selector of ['.gv-img', '.gv-original', '.gv-video']) {
      expect(declaration(cssBlock(TILE_CSS, selector), 'mask-image'), selector).toBeNull()
    }
  })

  it('the copy is bounded by the media box and clipped by the tile, never by a width cap', () => {
    // Horizontal bleed only, and that asymmetry is deliberate: `background-size:
    // cover` plus a `to top` mask both resolve against this box, so a vertical
    // bleed would slide the band up by 30px and off the strip. Left and right DO
    // need the bleed — `blur(16px)` needs real pixels right up to the clip edge
    // or the wash reads as a vignette (`mediavault.css:110`).
    // `9999px` and the `max-width` cap are the two shapes this project has
    // rejected; both are asserted absent.
    expect(declaration(blurRule(), 'inset')).toBe('0 -30px')
    expect(declaration(blurRule(), 'pointer-events')).toBe('none')
    expect(TILE_CSS).not.toMatch(/9999px/)
    expect(declaration(cssBlock(TILE_CSS, '.gv-tile'), 'overflow'), 'the clip').toBe('hidden')
    expect(declaration(cssBlock(TILE_CSS, '.gv-tile'), 'max-width')).toBeNull()
  })
})

/* ── 5 · `below` GAINS NOTHING ───────────────────────────────────── */

describe('contract snapshot: `below` does not gain a blur — there is no photograph under that row', () => {
  it('the copy is generated for `card` and `simple` ONLY', () => {
    const selector = blurSelector()
    expect(selector).toContain(".gv-tile[data-card-style='card']")
    expect(selector).toContain(".gv-tile[data-card-style='simple']")
    expect(selector, 'a `below` selector here would blur a caption row on a plate').not.toContain(
      "data-card-style='below'",
    )
  })

  it('and no rule anywhere generates one there', () => {
    expect(TILE_CSS).not.toMatch(/\[data-card-style='below'\][^{]*::before/)
    // The plate stays the opaque surface token with no gradient and no black —
    // `GalleryTileBelowCaptionSurface` §2 owns the plate, and a blur under a
    // 28px row of 10px type is the defect that suite was written for.
    const plate = cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")
    expect(declaration(plate, 'background')).toMatch(/^var\(--v2c-surface,\s*#[0-9a-f]{6}\)$/)
    expect(plate).not.toMatch(/rgba\(0,\s*0,\s*0/)
  })
})

/* ── 6 · NOTHING ELSE MOVED ──────────────────────────────────────── */

describe('what the wash must not cost — the strip, the chip box and the bans', () => {
  it('contract snapshot: the strip still sizes itself by its content, and the reservation holds', () => {
    const meta = cssBlock(TILE_CSS, '.gv-meta')
    const chips = cssBlock(TILE_CSS, '.gv-chips')
    expect(px(declaration(meta, 'padding'))).toBeGreaterThan(0)
    expect(px(declaration(chips, 'margin-top'))).toBe(GALLERY_CAPTION_STRIP_MARGIN)
    expect(px(declaration(chips, 'line-height'))).toBe(GALLERY_CHIP_ROW_HEIGHT)
    // No declared height anywhere on the strip: that is the only reason a
    // `ResizeObserver` measurement of it can be trusted as the packer's
    // reservation (`use-gallery-caption-measure.ts`).
    expect(declaration(chips, 'height')).toBeNull()
    expect(declaration(chips, 'max-height')).toBeNull()
  })

  it('contract snapshot: no `backdrop-filter`, no `backdrop-blur`, in either file', () => {
    // `filter` blurs this layer's OWN pixels. `backdrop-filter` re-samples
    // everything painted behind it — the gallery ground — once per tile, and it
    // is banned outright on gallery surfaces.
    expect(TILE_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
    expect(BACKDROP_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
  })

  it('contract snapshot: the copy is a static wash — no state to animate from', () => {
    // The per-file transition and reduced-motion GATE COUNTS that used to live
    // here are owned by `GalleryUiFxMotionGates` (it asserts the exact map for
    // `GalleryTile.vue` and `TileBackdrop.vue`). What remains is the claim this
    // suite is allowed to make: the new layer added no motion of its own.
    expect(declaration(blurRule(), 'transition')).toBeNull()
    expect(declaration(blurRule(), 'animation')).toBeNull()
  })

  it('contract snapshot: the token layer is untouched — this work invents no token', () => {
    // `--gv-backdrop-image` and `--gv-bg-pos` are RUNTIME-written. A declaration
    // in the global layer would override every tile's inline value with an empty
    // one and the wash would paint no image at all, so the absence is the
    // contract.
    expect([...STYLES.matchAll(/--gv-[a-z-]+\s*:/g)]).toHaveLength(0)
    expect(declaration(blurRule(), '--gv-backdrop-image')).toBeNull()
  })
})
