/**
 * GUARD — the chrome's notch is FULLY SUPPRESSED when there is no pager, and the
 * flight that gets it there is gated.
 *
 * ── THE DEFECT ─────────────────────────────────────────────────────────────────
 * Measured in Chromium at 1440px with one result on screen (sidebar chip
 * `geulimykun (1)`): `document.querySelector('.gv-pagination')` is `null`, and a
 * white rounded box roughly 410px wide sits at y ≈ 110–160, hanging below the
 * toolbar with nothing in it. The toolbar's bottom edge was not clean.
 *
 * Two causes, and the second was hiding the first:
 *
 *   1. `GalleryChrome.vue`'s `read()` BAILED OUT when the pager's card was not in
 *      the document, so `measured.pagerWidth`/`pagerHeight` kept their last real
 *      values (442 × 38) and the outline went on drawing a 474 × 54 notch around a
 *      pager that no longer existed.
 *   2. The `outline` computed ALSO returned an empty path whenever
 *      `pagerWidth <= 0`, which suppressed the whole silhouette — panel included —
 *      rather than just the notch. So "the pager is absent" had no middle answer:
 *      either a stale tab or no toolbar at all.
 *
 * ── WHAT IS PROVEN HERE, AND WHY IT IS PROVEN FROM THE PATH ────────────────────
 * happy-dom has no layout engine, so a rectangle assertion would pass for any
 * stylesheet and no stylesheet at all. What it CAN do is run arithmetic, and the
 * arithmetic here is the answer: `buildChromeShape` is pure, and the closed notch
 * has a checkable property that does not need a renderer — **the outline's lowest
 * point is the panel's own bottom edge, and not one pixel below it.**
 *
 * So this file parses the built `d` and takes its maximum y. That is a real
 * geometric assertion about the real path, not a proxy for one, and it is the same
 * property the screenshot showed broken.
 *
 * ── WHY THE MOUNTED HALF FORCES REDUCED MOTION ─────────────────────────────────
 * The flight is a `requestAnimationFrame` tween, and a test that waits on wall-clock
 * frames is a flaky test. Under `prefers-reduced-motion: reduce` the component SNAPS
 * — which is the shipped behaviour for those readers anyway — so the mounted half
 * asserts the two END STATES deterministically, through the real component, with the
 * real `ResizeObserver` mount and the real `read()`.
 *
 * It also proves the gate is WIRED rather than present: a component that read the
 * query and then ignored it would pass a source grep and fail here.
 */

import { mount } from '@vue/test-utils'
import { h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryChrome from '../mediavault/views/gallery/ui/GalleryChrome.vue'
import {
  BOWL_FLOOR_SHARE,
  buildChromeShape,
  lerpNotch,
  notchTargetOf,
  NOTCH_CLOSED,
} from '../mediavault/views/gallery/ui/chrome-shape'
import { readUi, stripComments } from './galleryCss'

/**
 * Chromium at 1440px, sidebar open. The panel is the toolbar row's own box and the
 * card is the pager's — the two numbers `GalleryChrome.vue`'s header records.
 */
const PANEL_HEIGHT = 41
const PANEL_WIDTH = 1148
const CARD = { width: 442, height: 38 }

const SHOULDER_DROP = 10
/** The bowl's half-opening — `TRANSITION` in the component. */
const NOTCH_SWEEP = 26
const NOTCH_PAD_BOTTOM = 6
const NOTCH_DEPTH = SHOULDER_DROP + CARD.height + NOTCH_PAD_BOTTOM
/** The flat floor (a share of the pager) plus one sweep either side. */
const NOTCH_WIDTH = CARD.width * BOWL_FLOOR_SHARE + 2 * NOTCH_SWEEP

/** A closed path's shape, spelled out so the test reads as the geometry it checks. */
function shape(notchWidth: number, notchDepth: number, shoulderDrop = SHOULDER_DROP) {
  return buildChromeShape({
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
    notchWidth,
    notchDepth,
    transition: 26,
    shoulderDrop,
    corner: 14,
    radius: 13,
    softness: 0.72,
  })
}

/**
 * The largest y the outline reaches.
 *
 * A walker over the five commands `buildChromeShape` emits, because a regex for
 * "the biggest number in the string" would read the `A` arc's radii as coordinates
 * and prove nothing. `H` and `Z` move no y, `A` ends on one, `C` carries two control
 * points and an endpoint — and a bezier's true extreme is NOT at its control points,
 * so this is an upper bound on the curve rather than its exact maximum. That is the
 * conservative direction here: the assertion below is `maxY === panelHeight`, and an
 * upper bound that equals the panel height proves nothing hangs below it.
 */
function maxY(d: string): number {
  let highest = Number.NEGATIVE_INFINITY
  // Per command, the y values it contributes: `H` and `Z` move none, `A` ends on one,
  // `C` carries two control points and an endpoint.
  const YS: Record<string, number[]> = { M: [1], A: [6], V: [0], C: [1, 3, 5] }
  for (const [, letter, args] of d.matchAll(/([MHAVCZ])([^MHAVCZ]*)/g)) {
    const indices = YS[letter as string]
    if (indices === undefined) continue
    const n = args.trim().split(/[\s,]+/).filter((v) => v !== '').map(Number)
    for (const index of indices) highest = Math.max(highest, n[index] as number)
  }
  return highest
}

/** The single `<svg>`'s drawn height, which is also the space the box reserves. */
function svgBottom(wrapper: ReturnType<typeof mount>): number {
  return Number(wrapper.get('svg.gv-chrome__shape').attributes('height'))
}

/**
 * A path's `d`, or a LOUD failure when the path does not carry one.
 *
 * `attributes()` returns `string | undefined` and this file compiles under `strict`,
 * so the narrow has to live somewhere. It lives HERE rather than at each call site —
 * a bare `!` or `as string` at a call site would coerce a genuinely missing path into
 * an `undefined` that `maxY` then parses into `NaN`, and `NaN` fails every comparison
 * for the wrong reason. A thrown error fails the test on the thing that is actually
 * wrong, which is the project's own convention (`root()` throws on a missing tree).
 */
function pathD(wrapper: ReturnType<typeof mount>, selector: string): string {
  const d = wrapper.get(selector).attributes('d')
  if (d === undefined) throw new Error(`${selector} rendered without a d attribute`)
  return d
}

/**
 * The chrome's `reach` — the eased 0..1 fraction of the notch's flight, read off
 * the notch frame's inline opacity.
 *
 * A runtime read rather than `--gv-chrome-transition`, because this environment
 * DROPS custom properties: Vue writes those with `style.setProperty('--x', …)` and
 * happy-dom's `CSSStyleDeclaration` discards a name it does not model, so the
 * attribute comes back without them. `opacity` is a property it does model, and it
 * is bound to the same `reach` in the same style binding — so this reads the number
 * the path and the margin token are both built from. The binding itself is asserted
 * from source in the last case of this describe, where a drifted expression cannot
 * hide.
 */
function reach(wrapper: ReturnType<typeof mount>): number {
  const frame = wrapper.get('div.gv-chrome__notch')
  return Number(frame.attributes('style')?.replace(/[^0-9.]/g, '') ?? Number.NaN)
}

describe('chrome notch · an absent pager leaves NOTHING below the toolbar', () => {
  it('the closed notch is the panel and nothing else', () => {
    const closed = shape(0, 0, 0)
    expect(closed.bottom).toBe(PANEL_HEIGHT)
    // THE assertion the screenshot failed. Not "the tab is smaller" — the outline
    // does not reach below the toolbar's own bottom edge at all.
    expect(maxY(closed.d)).toBe(PANEL_HEIGHT)
  })

  it('and the hairline is the same figure, one pixel in, not a second box', () => {
    const hairline = buildChromeShape({
      width: PANEL_WIDTH,
      height: PANEL_HEIGHT,
      notchWidth: 0,
      notchDepth: 0,
      transition: 0,
      shoulderDrop: 0,
      corner: 14,
      radius: 13,
      softness: 0.72,
      inset: 0.5,
    })
    expect(hairline.bottom).toBe(PANEL_HEIGHT)
    // `PANEL_HEIGHT - 0.5`, not `PANEL_HEIGHT`: the hairline is the SAME outline at
    // `HAIRLINE_INSET`, so its lowest point is half a pixel inside the fill's. That
    // is the property being asserted — it is one figure, not a box drawn 1px smaller
    // — and it still hangs nothing below the toolbar.
    expect(maxY(hairline.d)).toBe(PANEL_HEIGHT - 0.5)
  })

  it('the open notch is still exactly the anatomy, so the fix did not move the rest', () => {
    const open = shape(NOTCH_WIDTH, NOTCH_DEPTH)
    expect(open.bottom).toBe(PANEL_HEIGHT + NOTCH_DEPTH)
    expect(maxY(open.d)).toBe(PANEL_HEIGHT + NOTCH_DEPTH)
    // One subpath, one `Z`: the invariant that makes the panel and the notch ONE
    // figure, and the reason the flight rebuilds the path instead of transitioning
    // `d`. Splitting them for the animation would put a 1px edge across the seam.
    expect(open.d.match(/Z/g)).toHaveLength(1)
    expect(open.d.match(/M/g)).toHaveLength(1)
    expect(shape(0, 0, 0).d.match(/Z/g)).toHaveLength(1)
  })

  it('every intermediate frame of the flight is a closed figure below the panel', () => {
    // Proves the animation cannot produce the half-collapsed tab the defect was:
    // the depth falls monotonically to the panel's edge and never stalls above it.
    let previous = NOTCH_DEPTH + 1
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
      const frame = lerpNotch({ width: NOTCH_WIDTH, depth: NOTCH_DEPTH }, NOTCH_CLOSED, t)
      const reach = frame.depth / NOTCH_DEPTH
      const built = shape(frame.width, frame.depth, SHOULDER_DROP * reach)
      expect(built.bottom).toBeCloseTo(PANEL_HEIGHT + frame.depth, 6)
      expect(maxY(built.d)).toBeLessThanOrEqual(PANEL_HEIGHT + frame.depth + 1e-6)
      expect(frame.depth).toBeLessThan(previous)
      previous = frame.depth
    }
    expect(previous).toBe(0)
  })
})

describe('chrome notch · the target is derived from the pager, and zero is an answer', () => {
  it('a measured pager gives the anatomy, unchanged', () => {
    expect(notchTargetOf(CARD.width, CARD.height, NOTCH_SWEEP, SHOULDER_DROP, NOTCH_PAD_BOTTOM)).toEqual({
      width: NOTCH_WIDTH,
      depth: NOTCH_DEPTH,
    })
    // The floor is a SHARE of the pager's width and the test derives it from the same
    // constant the shape does, so retuning the floor (0.58 -> 1 -> 0.84 while the owner
    // picked the silhouette) cannot leave a stale literal behind.
    expect(NOTCH_WIDTH).toBeCloseTo(CARD.width * BOWL_FLOOR_SHARE + 2 * NOTCH_SWEEP, 6)
    expect(NOTCH_DEPTH).toBe(54)
  })

  it('an absent pager gives the CLOSED box, and a half-measured one does too', () => {
    const args = [NOTCH_SWEEP, SHOULDER_DROP, NOTCH_PAD_BOTTOM] as const
    expect(notchTargetOf(0, 0, ...args)).toEqual(NOTCH_CLOSED)
    // Width without height, or the reverse, is a measurement that has not happened
    // yet — not a shape. Letting one through would draw a spike: a full-depth notch
    // squeezed to zero width, which is a different defect in the same place.
    expect(notchTargetOf(CARD.width, 0, ...args)).toEqual(NOTCH_CLOSED)
    expect(notchTargetOf(0, CARD.height, ...args)).toEqual(NOTCH_CLOSED)
    // Negative is not a smaller measurement, it is a missing one.
    expect(notchTargetOf(-1, CARD.height, ...args)).toEqual(NOTCH_CLOSED)
  })

  it('the flight interpolates between the two and clamps at both ends', () => {
    const open = { width: NOTCH_WIDTH, depth: NOTCH_DEPTH }
    expect(lerpNotch(open, NOTCH_CLOSED, 0)).toEqual(open)
    expect(lerpNotch(open, NOTCH_CLOSED, 1)).toEqual(NOTCH_CLOSED)
    // A frame that overshoots by a millisecond lands ON the target.
    expect(lerpNotch(open, NOTCH_CLOSED, 1.4)).toEqual(NOTCH_CLOSED)
    expect(lerpNotch(open, NOTCH_CLOSED, -0.2)).toEqual(open)
    const half = lerpNotch(open, NOTCH_CLOSED, 0.5)
    expect(half.width).toBeCloseTo(NOTCH_WIDTH / 2, 6)
    expect(half.depth).toBeCloseTo(NOTCH_DEPTH / 2, 6)
  })
})

describe('chrome notch · the component, under the gate it ships for reduced motion', () => {
  /** A `DOMRect`-shaped stub. happy-dom computes no box, and the whole component is
   *  built on `getBoundingClientRect`, so these four numbers are the mount. */
  function box(width: number, height: number): DOMRect {
    return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  }

  function mountChrome(card: { width: number; height: number } | null) {
    return mount(GalleryChrome, {
      slots: {
        panel: () => h('div', { class: 'gv-toolbar' }),
        notch: () => (card === null ? null : h('div', { class: 'gv-pagination__card' })),
      },
    })
  }

  beforeEach(() => {
    // The gate is what makes the two end states observable without waiting on
    // wall-clock frames — and asserting through it is also how this file proves the
    // gate is read rather than merely present.
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) => ({ matches: query.includes('prefers-reduced-motion'), media: query }) as MediaQueryList,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function stubMeasurements(card: { width: number; height: number } | null): void {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
      const el = this as Element
      if (el.classList.contains('gv-pagination__card')) return box(card?.width ?? 0, card?.height ?? 0)
      if (el.classList.contains('gv-chrome__panel')) return box(PANEL_WIDTH, PANEL_HEIGHT)
      if (el.classList.contains('gv-chrome')) return box(PANEL_WIDTH, PANEL_HEIGHT)
      return box(0, 0)
    })
  }

  async function settled(card: { width: number; height: number } | null) {
    stubMeasurements(card)
    const wrapper = mountChrome(card)
    // `onMounted` reads once; the watcher on the derived target is `pre`-flushed, so
    // one tick runs the flight and one renders it.
    await nextTick()
    await nextTick()
    return wrapper
  }

  it('with a pager it draws the full anatomy, exactly as before', async () => {
    const wrapper = await settled(CARD)
    expect(svgBottom(wrapper)).toBe(PANEL_HEIGHT + NOTCH_DEPTH)
    expect(reach(wrapper)).toBe(1)
    expect(maxY(pathD(wrapper, 'path.gv-chrome__fill'))).toBe(PANEL_HEIGHT + NOTCH_DEPTH)
  })

  it('with NO pager it draws the panel alone — the empty white tab, gone', async () => {
    const wrapper = await settled(null)
    // The reserved box is the panel's own height: no 54px of silhouette is still
    // holding space for a pager that is not on the page.
    expect(svgBottom(wrapper)).toBe(PANEL_HEIGHT)
    // …and `reach` is 0, which is what the notch frame's `margin-top` token is
    // multiplied by: the 10px of shoulder drop that used to sit under the toolbar
    // goes with the tab rather than leaving a step where it was.
    expect(reach(wrapper)).toBe(0)
    const fill = maxY(pathD(wrapper, 'path.gv-chrome__fill'))
    const edge = maxY(pathD(wrapper, 'path.gv-chrome__edge'))
    expect(fill).toBe(PANEL_HEIGHT)
    expect(edge).toBe(PANEL_HEIGHT - 0.5)
  })

  it('and the panel is STILL painted when there is no pager', async () => {
    // The half of the defect that was hiding: the old guard blanked the whole
    // silhouette. The toolbar keeps its surface; only the notch answers to the pager.
    const wrapper = await settled(null)
    const d = pathD(wrapper, 'path.gv-chrome__fill')
    expect(d).not.toBe('')
    expect(d.startsWith('M')).toBe(true)
    // …and its four corners are still the panel's own radius, drawn as asked.
    expect(d).toContain('A13 13')
  })

  it('the gate is read per flight, from the query the project names', () => {
    const source = readUi('GalleryChrome.vue')
    expect(source).toContain('(prefers-reduced-motion: reduce)')
    // NOT a viewport query: this build permits exactly one JS media query and it is
    // `(hover: hover) and (pointer: fine)` in the hover-preview hook.
    expect(source).not.toMatch(/matchMedia\(\s*['"`]\((?:min|max)-width/)
    expect(source).not.toMatch(/innerWidth|innerHeight/)
  })

  it('the silhouette and the notch frame are driven by the SAME `reach`', () => {
    // The one thing `reach` cannot be allowed to drift on: the path's `shoulderDrop`
    // and the CSS token the pager's frame is offset by are multiplied by the same
    // number, so the glass the pager sits in cannot be a frame behind the edge drawn
    // around it. Asserted as the three expressions, because `reach` is a `ref` and
    // `.value` is the only thing that makes them one value rather than three reads.
    const source = stripComments(readUi('GalleryChrome.vue'))
    expect(source).toContain('shoulderDrop: SHOULDER_DROP * k')
    expect(source).toContain('transition: TRANSITION * k')
    expect(source).toContain("'--gv-chrome-transition': `${SHOULDER_DROP * reach}px`")
    expect(source).toContain(':style="{ opacity: reach }"')
  })
})
