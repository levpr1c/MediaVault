/**
 * The LONG-PAGE PAN on a gallery tile (owner, 2026-11-23: «навёл на мангу в
 * гриде — и она прокручивается, типа как предпросмотр видео»).
 *
 * ── WHAT THIS SUITE CAN AND CANNOT PROVE ────────────────────────────────────
 * `happy-dom` has no layout engine and runs no animations, so nothing here can
 * observe a strip moving. What it pins is the two halves the browser reads:
 *
 *   1. the NUMBER — `core/preview/long-page-pan.ts` decides "is this a page, how
 *      far does it travel, how long is one leg", and the tile publishes that as
 *      `data-pan` plus two custom properties on the always-mounted original;
 *   2. the SHEET — one `translate3d` keyframe, inside a
 *      `prefers-reduced-motion: no-preference` gate, keyed on
 *      `[data-state='ready']` so the pan cannot outlive the hover that started
 *      it.
 *
 * The geometry was measured in Firefox against the live server (1440×900 and
 * 2560×1080). A green run here is necessary and not sufficient: never quote it
 * as visual proof.
 *
 * ── WHY THE THRESHOLD CASES ARE THE LIVE CORPUS' OWN NUMBERS ────────────────
 * 1080 × 14211 is a real row (the typical strip: aspect 13.16) and
 * 1280 × 38293 is the tallest row in the database (aspect 29.92), so the clamp
 * assertions are made against files that a reader can actually hover rather than
 * against invented ones.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { stripComments } from './galleryCss'
import {
  PAN_MAX_DURATION_MS,
  PAN_MIN_ASPECT,
  PAN_MIN_DURATION_MS,
  isLongStill,
  panDurationMs,
  planLongPagePan,
} from '../mediavault/views/gallery/core/preview/long-page-pan'
import {
  HOVER_DWELL_MS,
  HOVER_MEDIA_QUERY,
  originalRegistry,
} from '../mediavault/views/gallery/core/preview/use-hover-preview'

/* ── fixtures ───────────────────────────────────────────────────────────────── */

/** A long page: the typical strip in the live corpus (aspect 13.16). */
const page: GalleryFile = {
  path: 'gallery/1075136.picsmall.jpg',
  name: '1075136.picsmall.jpg',
  tags: '',
  type: 'image',
  width: 1080,
  height: 14211,
  mtime: 1_700_000_000,
  source_site: 'rule34',
  fetched: false,
}

/** The tallest row in the live DB (aspect 29.92) — the clamp's worst case. */
const tallest: GalleryFile = {
  ...page,
  path: 'gallery/6e067d0b62170e0ab6919ba60b03a498.jpeg',
  name: '6e067d0b62170e0ab6919ba60b03a498.jpeg',
  width: 1280,
  height: 38293,
}

/** An ordinary portrait photograph — the shape that must NOT pan. */
const photo: GalleryFile = {
  ...page,
  path: 'gallery/row-0.jpg',
  name: 'row-0.jpg',
  width: 1000,
  height: 1500,
}

const video: GalleryFile = {
  ...page,
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  type: 'video',
  width: 1080,
  height: 14211,
}

/**
 * The box the packer hands a tile: a 220px column at the 21:9 floor, i.e. the
 * `Placement` a long still actually gets (`masonry.ts` divides the column by
 * `getThumbRatio`, which floors the ratio at 9/21).
 */
const BOX = { width: 220, height: 94 } as const

/* ── 1. the pure plan ───────────────────────────────────────────────────────── */

describe('long-page pan · the plan is arithmetic, and the threshold has one reason', () => {
  it('a still is a PAGE at aspect 3 and not one at the 21:9 crop bound', () => {
    expect(PAN_MIN_ASPECT).toBe(3)
    expect(isLongStill({ type: 'image', width: 100, height: 300 })).toBe(true)
    expect(isLongStill({ type: 'image', width: 100, height: 299 })).toBe(false)
    // 21/9 — cropped by the server, but still a picture rather than a page.
    expect(isLongStill({ type: 'image', width: 900, height: 2100 })).toBe(false)
    expect(isLongStill(page)).toBe(true)
    expect(isLongStill(tallest)).toBe(true)
    expect(isLongStill(photo)).toBe(false)
  })

  it('never fires on a video, on 0/0, or on a non-finite shape', () => {
    // A clip's still is not cropped by the server (`thumbnail.py`'s video branch
    // preserves the ratio) and the `<video>` is its own hover layer.
    expect(isLongStill(video)).toBe(false)
    expect(isLongStill({ type: 'image', width: 0, height: 0 })).toBe(false)
    expect(isLongStill({ type: 'image', width: 0, height: 900 })).toBe(false)
    expect(isLongStill({ type: 'image', width: Number.NaN, height: 900 })).toBe(false)
  })

  it('travels exactly the overflow of the RENDERED image, not of the source', () => {
    // 220 / 1080 × 14211 = 2894.8px rendered; the box is 94px of it.
    const plan = planLongPagePan(page, BOX.width, BOX.height, 'cover')
    expect(plan).not.toBeNull()
    expect(plan!.distancePx).toBeCloseTo(220 * (14211 / 1080) - 94, 3)
    // Speed is on the SCALED image: 2 894.8px at 240 px/s is 12.06s, still under
    // the 14s ceiling — the clamp only catches the corpus' longest strips.
    expect(plan!.durationMs).toBeCloseTo(plan!.distancePx / 0.24, 0)
    expect(plan!.durationMs).toBeLessThan(PAN_MAX_DURATION_MS)
  })

  it('answers null wherever there is nothing to pan', () => {
    expect(planLongPagePan(photo, BOX.width, BOX.height, 'cover')).toBeNull()
    expect(planLongPagePan(video, BOX.width, BOX.height, 'cover')).toBeNull()
    // `fixed` + `contain` already shows the whole file, so a pan would pan nothing.
    expect(planLongPagePan(page, BOX.width, BOX.height, 'contain')).toBeNull()
    // A degenerate box is not a box.
    expect(planLongPagePan(page, 0, BOX.height, 'cover')).toBeNull()
    expect(planLongPagePan(page, BOX.width, 0, 'cover')).toBeNull()
    // A box taller than the rendered page: no overflow, no plan.
    expect(planLongPagePan({ ...page, height: 300 }, BOX.width, 400, 'cover')).toBeNull()
  })

  it('is proportional to the overflow between the two clamps', () => {
    // 2 000px / 240 px-per-s = 8.33s, inside [2.6s, 14s].
    expect(panDurationMs(2000)).toBeCloseTo(8333.33, 1)
    expect(panDurationMs(400)).toBe(PAN_MIN_DURATION_MS)
    expect(panDurationMs(1_000_000)).toBe(PAN_MAX_DURATION_MS)
    // Total: garbage answers the floor rather than putting NaN in a style string.
    expect(panDurationMs(Number.NaN)).toBe(PAN_MIN_DURATION_MS)
    expect(panDurationMs(-10)).toBe(PAN_MIN_DURATION_MS)
  })
})

/* ── 2. what the tile publishes ─────────────────────────────────────────────── */

const mounted: VueWrapper[] = []

function mountTile(file: GalleryFile, fit: 'cover' | 'contain' = 'cover'): VueWrapper {
  const wrapper = mount(GalleryTile, {
    attachTo: document.body,
    props: {
      item: file,
      placement: { index: 0, column: 0, x: 0, y: 0, width: BOX.width, height: BOX.height },
      fit,
      priority: false,
      categories: {},
    },
  })
  mounted.push(wrapper)
  return wrapper
}

/** happy-dom never fetches, so the registry's `new Image()` is driven by the test. */
function stubImages(): { resolve(): void }[] {
  const pending: { resolve(): void }[] = []
  vi.stubGlobal('Image', function StubImage(): HTMLImageElement {
    const element = document.createElement('img')
    pending.push({ resolve: () => element.dispatchEvent(new Event('load')) })
    return element
  })
  return pending
}

const realMatchMedia = window.matchMedia.bind(window)

beforeEach(() => {
  vi.useFakeTimers()
  originalRegistry.reset()
  // The pan is hover-only BY INHERITANCE: it needs `data-state='ready'`, which
  // needs the pointer listeners, which the composable installs only here.
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string): MediaQueryList => {
    const list = realMatchMedia(query)
    Object.defineProperty(list, 'matches', { value: query === HOVER_MEDIA_QUERY, configurable: true })
    return list
  })
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  window.matchMedia = realMatchMedia
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GalleryTile — a long source paints a pan, a normal photo does not', () => {
  it('marks a long still and publishes the travel and the leg duration', () => {
    stubImages()
    const wrapper = mountTile(page)

    expect(wrapper.get('.gv-tile').attributes('data-pan')).toBe('long')
    const style = wrapper.get('.gv-original').attributes('style') ?? ''
    expect(style).toContain('--gv-pan-distance: 2800')
    expect(style).toContain('--gv-pan-duration: 11670ms')
    // The layer is still cropped as it always was until the gate applies.
    expect(style).toContain('object-fit: cover')
    expect(style).toContain('object-position: top')
  })

  it('publishes nothing at all for an ordinary photograph', () => {
    stubImages()
    const wrapper = mountTile(photo)

    expect(wrapper.get('.gv-tile').attributes('data-pan')).toBeUndefined()
    expect(wrapper.get('.gv-original').attributes('style') ?? '').not.toContain('--gv-pan')
  })

  it('does not pan in `fixed` + `contain`, where the whole file already fits', () => {
    stubImages()
    const wrapper = mountTile(page, 'contain')

    expect(wrapper.get('.gv-tile').attributes('data-pan')).toBeUndefined()
    expect(wrapper.get('.gv-original').attributes('style') ?? '').not.toContain('--gv-pan')
  })

  it('scales the travel with the column, not with the source’s natural pixels', () => {
    stubImages()
    // A 200px column has less overflow than a 220px one for the same file.
    const narrow = mountTile(page)
    const wide = mount(GalleryTile, {
      attachTo: document.body,
      props: {
        item: page,
        placement: { index: 0, column: 0, x: 0, y: 0, width: 300, height: 129 },
        fit: 'cover',
        priority: false,
        categories: {},
      },
    })
    mounted.push(wide)

    const read = (w: VueWrapper): number =>
      Number.parseFloat(/--gv-pan-distance:\s*([\d.]+)px/.exec(w.get('.gv-original').attributes('style') ?? '')?.[1] ?? '')
    expect(read(wide)).toBeGreaterThan(read(narrow))
    expect(read(wide)).toBeCloseTo(300 * (14211 / 1080) - 129, 2)
  })
})

describe('GalleryTile — the pan lives exactly as long as the hover does', () => {
  it('runs only while the original is `ready`, and a leave reverts to `idle`', async () => {
    const pending = stubImages()
    const wrapper = mountTile(page)

    wrapper.get('.gv-tile').element.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    pending[0]?.resolve()
    await vi.advanceTimersByTimeAsync(0)

    expect(wrapper.get('.gv-original').attributes('data-state')).toBe('ready')

    wrapper.get('.gv-tile').element.dispatchEvent(new Event('pointerleave'))
    await vi.advanceTimersByTimeAsync(0)

    // `idle` is what removes the animation (the rule is keyed on `ready`), so the
    // transform is the resting `none` — the TOP of the page — on the same frame,
    // with no reverse animation. The properties stay: they describe the page.
    expect(wrapper.get('.gv-original').attributes('data-state')).toBe('idle')
    expect(wrapper.get('.gv-original').attributes('style') ?? '').toContain('--gv-pan-distance')
  })
})

/* ── 3. the sheet ───────────────────────────────────────────────────────────── */

function sheet(): string {
  const source = readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'GalleryTile.vue'),
    'utf8',
  )
  // Comments stripped: this file's prose QUOTES the very preludes and selectors
  // asserted below, and `indexOf('@media (prefers-reduced-motion: no-preference)')`
  // would otherwise land in the sentence explaining the gate.
  return stripComments(source.slice(source.indexOf('<style')))
}

/** Body of the first at-rule whose prelude starts with `prelude`, brace-matched. */
function atRuleBody(css: string, prelude: string): string {
  const at = css.indexOf(prelude)
  if (at === -1) return ''
  const open = css.indexOf('{', at)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  return ''
}

describe('GalleryTile sheet — compositor only, gated by an opt-in', () => {
  const css = sheet()

  it('travels on `transform: translate3d` and nothing else', () => {
    const keyframes = atRuleBody(css, '@keyframes gv-long-page-pan')
    expect(keyframes).not.toBe('')
    expect(keyframes).toContain('translate3d(0, 0, 0)')
    expect(keyframes).toContain('translate3d(0, calc(-1 * var(--gv-pan-distance, 0px)), 0)')
    // No layout / rasterisation work per frame: the three banned writers.
    expect(keyframes).not.toMatch(/(^|[\s;{])(top|left|filter|object-position|mask-position)\s*:/)
  })

  it('is inside a `no-preference` opt-in gate, and the static state is the default', () => {
    const gate = atRuleBody(css, '@media (prefers-reduced-motion: no-preference)')
    expect(gate).not.toBe('')
    expect(gate).toMatch(
      /\.gv-tile\[data-pan='long'\]:not\(\[data-sfw-mask='true'\]\) \.gv-original\[data-state='ready'\]\s*\{/,
    )
    expect(gate).toContain('animation: gv-long-page-pan')
    expect(gate).toMatch(/infinite alternate/)
    // `height: auto` is what makes the page taller than its frame, and it must
    // not exist outside the gate: a reduced-motion reader keeps `height: 100%`
    // and the static 21:9 crop.
    expect(gate).toContain('height: auto')
    const outside = css.replace(gate, '')
    expect(outside).not.toContain('animation: gv-long-page-pan')
    expect(outside).not.toMatch(/\.gv-original\[data-state='ready'\][^{]*\{[^}]*height:\s*auto/)
  })

  it('is driven by the hover state, not by `:hover` — a coarse pointer installs no listener', () => {
    // The `:hover` pseudo would fire on a touch device that hover-emulates; the
    // pipeline's own state cannot, because `useHoverPreview` attaches nothing
    // when `HOVER_MEDIA_QUERY` does not match.
    const gate = atRuleBody(css, '@media (prefers-reduced-motion: no-preference)')
    expect(gate).not.toContain(':hover')
  })

  it('leaves the three `reduce` gates and the tile’s motion count untouched', () => {
    expect((css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).length).toBe(3)
    const motions = [...css.matchAll(/(?:^|[;{\s])transition\s*:([^;]*)/g)].filter(
      (m) => !/^\s*none\b/.test(m[1] ?? ''),
    )
    expect(motions).toHaveLength(4)
  })

  it('never reads a viewport and never touches object-position per frame', () => {
    expect(css).not.toMatch(/innerWidth/)
    // The resting crop is declared once, in the shared `.gv-original` rule.
    expect(css).toMatch(/\.gv-original\s*\{[^}]*object-fit:\s*cover/)
  })
})
