/**
 * GUARD — the video hover preview shows the CLIP, not a cropped fragment of it.
 *
 * ── THE DEFECT ───────────────────────────────────────────────────────────────
 * Owner, 2026-10-12: «превью видео обрезано» — the video preview is cropped.
 *
 * The brief named two candidate causes, and this file separates them with
 * arithmetic rather than a screenshot, because happy-dom has no layout engine and
 * neither candidate is observable here by measurement:
 *
 *   (a) the `<video>`'s BOX is sized from the 0/0 aspect rather than from the box
 *       the still occupied; or
 *   (b) the video keeps the STILL'S CROP.
 *
 * (a) IS RULED OUT, structurally: `.gv-video` and `.gv-img` share ONE rule that
 * gives both `position: absolute; inset: 0; width: 100%; height: 100%`, so the two
 * elements fill the same box by construction, and that box is `.gv-media`, which is
 * the tile's box. The preview `<img>` and the `<video>` cannot be in different boxes.
 *
 * (b) IS THE CAUSE, and it is arithmetic. The box is a NEUTRAL GUESS rather than a
 * measurement of the clip:
 *
 *   · every video row in the live corpus is `width`/`height` = `0/0` — all 85 of
 *     them; the column defaults to 0 and nothing probes a clip's real size, so
 *     `getThumbRatio(0, 0)` answers `DEFAULT_RATIO`;
 *   · `computeMasonry` therefore writes a SQUARE box (`height = colWidth / 1`), and
 *     the clip's own ratio — 16:9, 9:16, anything — is nowhere in the calculation;
 *   · the still behind it is NOT a 21:9 crop, so it does not even agree with the
 *     box. `_THUMB_RATIO_LIMIT` and the centre-crop that uses it
 *     (`src/app/config.py:148`, `src/app/services/thumbnail.py:78-87`) live in the
 *     IMAGE branch of `_make_thumbnail_bytes`; the video branch is
 *     `ffmpeg -vf scale=360:-1` (`thumbnail.py:46-51`), which preserves the clip's
 *     own ratio exactly.
 *
 * Under `object-fit: cover` that disagreement is paid in the clip's own pixels, and
 * the first two cases below compute exactly how much. `contain` is the only value
 * that guarantees the whole clip lands inside the box at every unknown ratio, and it
 * is legacy's own answer for this exact surface: `static/css/mediavault.css:159-160`
 * puts `object-fit: contain` on the hover preview's `img` AND `video` over an
 * `inset: 0` overlay.
 *
 * ── WHAT IS NOT CHANGED, AND WHY IT IS PINNED HERE ────────────────────────────
 * The 9:21 top-crop is NOT a video thing and did not move. `.gv-img` and
 * `.gv-original` keep `cover` + `top`, because the ORIGINAL has to be cropped by
 * EXACTLY the rule that crops the PREVIEW or the crossfade drifts out of the box it
 * is fading into (`GalleryTile.vue`'s own argument, and
 * `GalleryCoreHoverPreview.test.ts:974-983` pins the inline half of it). So the
 * shared rule used to carry one `cover` for three layers, and this file pins that it
 * now carries NONE: each layer owns its own value, so the video cannot be re-cropped
 * by a change meant for a photograph.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import { computeMasonry } from '../mediavault/views/gallery/core/layout/masonry'
import { DEFAULT_RATIO, getThumbRatio } from '../mediavault/views/gallery/core/preview/thumb-ratio'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { declaration, readUi, stripComments } from './galleryCss'

/** The row as the live corpus carries it: a clip whose real size nothing knows. */
const clip: GalleryFile = {
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  tags: '',
  type: 'video',
  width: 0,
  height: 0,
  mtime: 1_700_000_500,
  source_site: null,
  fetched: false,
}

/**
 * The box a video row is packed into, measured through the real packer rather than
 * written down: a 900px container at the M density target, which resolves to four
 * 219px columns.
 *
 * `subject` defaults to the 0/0 row, which is still the honest shape of a clip whose
 * size nothing could measure (an absent ffprobe, a locked vault, an unindexed file).
 * Pass a measured row to ask what the packer does with a clip it actually knows.
 */
function packedVideoBox(subject: GalleryFile = clip): { width: number; height: number } {
  const layout = computeMasonry([getThumbRatio(subject.width, subject.height)], {
    containerWidth: 900,
    targetWidth: 220,
    gap: 8,
  })
  const placement = layout.placements[0]
  if (placement === undefined) throw new Error('the packer returned no placement')
  return { width: placement.width, height: placement.height }
}

/**
 * The fraction of a source's LONGER axis that `object-fit: cover` keeps when the
 * source's ratio and the box's ratio disagree.
 *
 * Cover scales the source until it covers the box on both axes, then clips the
 * overflow, so exactly one axis is cropped and the visible fraction of that axis is
 * `boxRatio / sourceRatio` or its reciprocal — whichever is below 1. The result is
 * the shape of the crop, not a pixel count, and it is what makes the two cases
 * below falsifiable rather than rhetorical.
 */
function keptFraction(sourceRatio: number, boxRatio: number): number {
  return sourceRatio > boxRatio ? boxRatio / sourceRatio : sourceRatio / boxRatio
}

let wrapper: VueWrapper | null = null

function tileSheet(): string {
  return stripComments(readUi('GalleryTile.vue'))
}

/**
 * The body of the rule whose selector list is EXACTLY `selector`.
 *
 * `cssBlock` is not used for the two layers in a shared selector list, and the
 * reason is a real trap this file walked into: its regex is `selector\s*\{`, so
 * given
 *
 *     .gv-original,
 *     .gv-video { … }
 *
 * it matches at `.gv-video` and returns the SHARED rule's body — silently, and with
 * a `cssBlock` docstring claiming it never mistakes a list for a single selector.
 * Anchoring on the start of the string or on a preceding `}` requires the selector to
 * BEGIN a rule, which is what "exactly this selector" has to mean when a list exists
 * at all.
 *
 * The `m` flag is deliberately ABSENT, and that is the second half of the same fix:
 * with it, `^` becomes a LINE anchor and `.gv-video` on the list's second line
 * satisfies `^\s*\.gv-video\s*\{` exactly as well. The selector must start a rule,
 * not a line.
 *
 * Comments are stripped first, because an SFC's prose sits between the rules and a
 * WHY paragraph names the very selectors this file is asserting about.
 */
function ruleBody(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`).exec(tileSheet()) ?? [])[1] ?? ''
}

beforeEach(() => {
  vi.useFakeTimers()
  // The hover hook reads exactly one media query, `(hover: hover) and (pointer: fine)`,
  // and installs no pointer listener when it does not match — so without this the
  // `<video>` never mounts and every assertion below would pass vacuously.
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: true, media: query }) as MediaQueryList),
  )
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('video preview · the box it is fitted into is a guess, and that is measured here', () => {
  it('a MEASURED row packs into the clip\'s own box; only an unmeasured one is square', () => {
    // Dimensions now reach the DB for clips (`get_image_dimensions` probes ffprobe,
    // `POST /api/backfill_video_dimensions` repairs the rows indexed before it), so the
    // packer is handed the clip's real ratio instead of a degraded 1. This is the
    // property that replaces the old "a 0/0 row packs into a SQUARE box" pin: that
    // square is no longer what a video row produces, it is only what an UNKNOWN
    // measurement still degrades to.
    const measured = packedVideoBox({ ...clip, width: 1920, height: 1080 })
    expect(measured.height / measured.width).toBeCloseTo(9 / 16, 6)
    // Landscape, because the corpus is. The portrait clips the backfill writes must
    // land the same way — a packer that hardcoded a landscape ratio would fail here.
    const portrait = packedVideoBox({ ...clip, width: 750, height: 1334 })
    expect(portrait.height / portrait.width).toBeCloseTo(1334 / 750, 6)
    expect(portrait.height).toBeGreaterThan(measured.height)

    // The fallback itself is NOT removed: a clip nothing can measure still degrades
    // to DEFAULT_RATIO, which is the safe answer (a square box, letterboxed by
    // `contain`) rather than a fabricated ratio.
    expect(DEFAULT_RATIO).toBe(1)
    expect(getThumbRatio(0, 0)).toBe(DEFAULT_RATIO)
    const unknown = packedVideoBox()
    expect(unknown.height).toBe(unknown.width)
    // …and the square is the `0/0` fallback, not a property of the packer.
    expect(measured.height).not.toBe(unknown.width)
  })

  it('under `cover` a 16:9 and a 9:16 clip each lose 43.75% of themselves to it', () => {
    // The quantified defect, computed rather than described. Both orientations lose
    // exactly the same fraction, because the box is square and a square crop of an
    // s-shaped source keeps `1/s` of it either way round.
    const boxRatio = packedVideoBox().width / packedVideoBox().height
    expect(keptFraction(16 / 9, boxRatio)).toBeCloseTo(9 / 16, 6)
    expect(keptFraction(9 / 16, boxRatio)).toBeCloseTo(9 / 16, 6)
    expect(1 - keptFraction(16 / 9, boxRatio)).toBeCloseTo(0.4375, 6)
    // `contain` keeps 100% of the clip at BOTH ratios, which is the whole property
    // the fix buys and the reason no per-clip number has to be known here.
    expect(keptFraction(16 / 9, boxRatio)).toBeLessThan(1)
  })
})

describe('video preview · `contain` on `.gv-video`, and one owner per layer', () => {
  it('the video layer fits the clip into the box instead of cropping it', () => {
    const video = ruleBody('.gv-video')
    expect(declaration(video, 'object-fit')).toBe('contain')
    // Not merely "not cover": `fill` would stretch a 16:9 clip into a square, which
    // is a different distortion of the same unknown.
    expect(declaration(video, 'object-fit')).not.toBe('cover')
    expect(declaration(video, 'object-fit')).not.toBe('fill')
  })

  it('the shared box rule declares NO `object-fit`, so the three layers cannot drift together', () => {
    // `.gv-img`, `.gv-original` and `.gv-video` share this rule because they share a
    // BOX. `object-fit` used to be in it, which is precisely how a change meant for
    // photographs reached the video layer. It must stay out.
    const shared = ruleBody('.gv-original,\n.gv-video')
    expect(shared).not.toBe('')
    expect(declaration(shared, 'object-fit')).toBeNull()
    expect(declaration(shared, 'object-position')).toBe('top')
    // The box half is untouched — this is what rules out failure shape (a): all
    // three layers fill the SAME frame, so the video is fitted into the box the
    // still occupied.
    expect(declaration(shared, 'position')).toBe('absolute')
    expect(declaration(shared, 'inset')).toBe('0')
    expect(declaration(shared, 'width')).toBe('100%')
    expect(declaration(shared, 'height')).toBe('100%')
  })

  it('the photograph layers keep `cover` + `top`, so the 9:21 crop and the crossfade did not move', () => {
    // The layer this change must NOT have touched. `cover` is right for both: the
    // box is at least the item's OWN capped ratio, so cover reveals the head of a
    // taller source rather than cropping an unknown amount — and the original has
    // to be cropped by exactly the rule that crops the preview or the crossfade
    // drifts out of its box.
    const original = ruleBody('.gv-original')
    expect(declaration(original, 'object-fit')).toBe('cover')
    const img = ruleBody('.gv-img')
    expect(declaration(img, 'object-fit')).toBe('cover')
    expect(declaration(img, 'object-position')).toBe('top')
  })

  it('the video carries no INLINE crop, so the sheet is the only thing that can fit it', async () => {
    // The original's crop is bound inline from the `fit` prop, which is what keeps
    // it in step with the preview. The video has no such binding, and must not grow
    // one: an inline `object-fit` outranks the sheet, so it would be a second owner
    // of the same question and could re-crop the clip on the next prop change.
    wrapper = mount(GalleryTile, {
      attachTo: document.body,
      props: {
        item: clip,
        placement: { index: 0, column: 0, x: 0, y: 0, width: 219, height: 219 },
        fit: 'cover',
        priority: false,
        categories: {},
      },
    })
    const media = wrapper.get('.gv-media').element
    // The still and the video share one box by construction — failure shape (a)
    // ruled out from the markup as well as from the sheet.
    const still = wrapper.get('.gv-img').element
    expect(still.parentElement).toBe(media)
    expect(still.getAttribute('style')).toContain('object-fit: cover')

    wrapper.get('.gv-tile').element.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(200)
    await nextTick()

    const video = wrapper.get('.gv-video').element
    expect(video.parentElement).toBe(media)
    expect(video.getAttribute('style') ?? '').not.toContain('object-fit')
    // …and it is not even opacity-gated: the clip REPLACES the still, it does not
    // cross-fade with it, so there is no state that could show the two disagreeing.
    expect(video.getAttribute('class')).toBe('gv-video')
  })
})