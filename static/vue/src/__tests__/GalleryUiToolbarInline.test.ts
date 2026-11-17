/**
 * THE INLINE TIERS — the component half (owner, 2026-11-18).
 *
 * `GalleryCoreToolbarTiers.test.ts` pins the pure decision; this suite pins what
 * the STRIP does with it. happy-dom has no layout engine, so the geometry is
 * FAKED, not assumed: `Element.prototype.getBoundingClientRect` is replaced by a
 * model of the row — the strip's children laid out with the real flex arithmetic
 * (8px gaps, 1px dividers carrying −6px margins on both sides, per the measured
 * 5px boundary in `SettingsToolbar.css`) and per-group widths from the SAME
 * tables the pure suite computes its spans from. The model reads the live DOM to
 * decide a group's shape (trigger present = collapsed), so after every tier
 * change the numbers are re-derived from what actually rendered — the same
 * self-consistency the real browser gives the component.
 *
 * What the fake CANNOT prove is written down, not hinted at: happy-dom never
 * paints, and no green run here is visual evidence. The real 3440×1440 /
 * 2560×1080 / 1440×900 reads are the browser session, quoted in the report.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'

/**
 * The same tables `GalleryCoreToolbarTiers.test.ts` builds its spans from:
 * flat: 300/260/420/500 · trigger: 110/120/150/150 · base 425.
 */
const FLAT_W: Record<string, number> = { folder: 420, site: 500, sort: 300, 'per-page': 260 }
const TRIGGER_W: Record<string, number> = { folder: 150, site: 150, sort: 110, 'per-page': 120 }
const OTHER_W: Record<string, number> = { kind: 120, tagged: 70, grid: 100, density: 100 }
const CUE_W = 32
const DIVIDER_W = 1
const DIVIDER_MARGIN = 6
const GAP = 8

let clientWidth = 0
let rectSpy: MockInstance | null = null
let stripEl: HTMLElement | null = null

let wrapper: VueWrapper | null = null

function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  stripEl = wrapper.element.querySelector('.gv-toolbar')
  if (stripEl === null) throw new Error('no .gv-toolbar')
  installStripMetrics(stripEl)
  // The real ResizeObserver fires an initial callback when it starts observing —
  // the moment the strip first has a width to read. happy-dom's observer does
  // not, so the tests say what the browser does: one resize, one re-measure.
  window.dispatchEvent(new Event('resize'))
  return wrapper
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function strip(): HTMLElement {
  if (stripEl === null) throw new Error('no .gv-toolbar')
  return stripEl
}

function group(key: string): HTMLElement {
  const el = root().querySelector(`.gv-group[data-group="${key}"]`)
  if (el === null) throw new Error(`no group ${key}`)
  return el as HTMLElement
}

function rail(): HTMLElement {
  const el = root().querySelector('[data-measure-rail]')
  if (el === null) throw new Error('no measuring rail')
  return el as HTMLElement
}

/** The view is reactive through the fake metrics: every await re-lays the row. */
async function settle(view: VueWrapper): Promise<void> {
  for (let i = 0; i < 4; i++) await view.vm.$nextTick()
}

// ── THE FAKE ROW ──────────────────────────────────────────────────────────────

function rect(left: number, width: number, height = 41): DOMRect {
  return {
    left,
    right: left + width,
    width,
    top: 0,
    bottom: height,
    height,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect
}

/** A strip child's natural width, read from its CURRENT shape in the live DOM. */
function widthOfLiveChild(el: HTMLElement): number {
  if (el.classList.contains('gv-divider')) return DIVIDER_W
  if (el.classList.contains('gv-scroll-cue')) return CUE_W
  const key = el.getAttribute('data-group') ?? ''
  // An OPEN cell would need trigger + expanded width; the suites below never
  // open one, and the model says so rather than guessing.
  if (el.querySelector('.gv-trigger') !== null) return TRIGGER_W[key] ?? 0
  if (key in FLAT_W) return FLAT_W[key]!
  return OTHER_W[key] ?? 0
}

/**
 * The row's layout, in the real flex arithmetic: each child's border box starts
 * at `cursor + margin-left`, and the cursor advances by the OUTER width plus the
 * strip's 8px gap. A divider's −6px margins on both sides make the distance
 * between adjacent groups exactly 8 − 6 + 1 − 6 + 8 = 5px — the measured
 * boundary cost in `SettingsToolbar.css`.
 */
function rowLayout(stripNode: HTMLElement): Map<Element, { left: number; width: number }> {
  const map = new Map<Element, { left: number; width: number }>()
  let cursor = 0
  for (const child of Array.from(stripNode.children)) {
    const el = child as HTMLElement
    if (el.hasAttribute('data-measure-rail')) {
      map.set(el, { left: 0, width: 0 })
      continue
    }
    const margin = el.classList.contains('gv-divider') ? DIVIDER_MARGIN : 0
    const width = widthOfLiveChild(el)
    map.set(el, { left: cursor - margin, width })
    cursor = cursor - margin + width - margin + GAP
  }
  return map
}

function fakeRectFor(el: Element): DOMRect {
  const stripNode = stripEl
  if (stripNode === null) return rect(0, 0, 0)
  if (el === stripNode) return rect(0, clientWidth)
  if (el.hasAttribute('data-measure-flat')) {
    return rect(0, FLAT_W[el.getAttribute('data-measure-flat') ?? ''] ?? 0)
  }
  if (el.hasAttribute('data-measure-trigger')) {
    return rect(0, TRIGGER_W[el.getAttribute('data-measure-trigger') ?? ''] ?? 0)
  }
  // The rail's pills get NON-zero rects on purpose, far outside the strip: if
  // `countClipped` ever forgets the rail exclusion, `data-clipped` jumps by 9
  // and the overflow cue starts lying. The assertion below is the tripwire.
  if (el.closest('[data-measure-rail]') !== null && el.classList.contains('gv-btn')) {
    return rect(50_000, 100, 33)
  }
  if (el.parentElement !== stripNode) return rect(0, 0, 0)
  const box = rowLayout(stripNode).get(el)
  if (box === undefined) return rect(0, 0, 0)
  return rect(box.left, box.width)
}

function installFakeLayout(): void {
  rectSpy = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: Element) {
      return fakeRectFor(this)
    })
}

/** `scrollWidth`/`clientWidth` computed from the same model, at read time. */
function installStripMetrics(stripNode: HTMLElement): void {
  Object.defineProperty(stripNode, 'clientWidth', {
    configurable: true,
    get: () => clientWidth,
  })
  Object.defineProperty(stripNode, 'scrollWidth', {
    configurable: true,
    get: () => {
      // Through the element rects themselves, so the stub agrees with whatever
      // getBoundingClientRect currently returns — the fake model when the spy
      // is installed, happy-dom's zeros when it is not.
      let maxRight = 0
      for (const child of Array.from(stripNode.children)) {
        maxRight = Math.max(maxRight, (child as HTMLElement).getBoundingClientRect().right)
      }
      return Math.max(maxRight, clientWidth)
    },
  })
  Object.defineProperty(stripNode, 'scrollLeft', {
    configurable: true,
    get: () => 0,
    set: () => {},
  })
}

beforeEach(() => {
  window.localStorage?.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  stripEl = null
  rectSpy?.mockRestore()
  rectSpy = null
  vi.unstubAllGlobals()
})

describe('without any measurement, the strip stays exactly what it was', () => {
  it('a zero-width world (happy-dom) discards the pass and keeps every disclosure', async () => {
    // No fake layout: every rect is 0, the rail pass is unusable, the tier holds
    // at 0. This is the guard that makes the whole mechanism a no-op wherever
    // there is no layout to read — including the other suites' happy-dom mounts.
    const view = mountToolbar()
    await settle(view)

    for (const key of ['folder', 'site', 'sort', 'per-page']) {
      expect(group(key).querySelector('.gv-trigger'), key).not.toBeNull()
      expect(group(key).querySelector('.gv-expand')).not.toBeNull()
    }
    expect(strip().getAttribute('data-overflow')).toBe('none')
  })
})

describe('the measuring rail', () => {
  it('rides inside the strip, invisible, and is nobody\'s group', () => {
    mountToolbar()

    expect(rail().closest('.gv-toolbar')).toBe(strip())
    expect(rail().getAttribute('aria-hidden')).toBe('true')
    // It announces nothing and owns nothing: no role, no group identity, no
    // collapsibility — every selector the suites and the component read the
    // row's controls by must stay unable to see it.
    expect(rail().hasAttribute('role')).toBe(false)
    expect(rail().querySelectorAll('[role="group"]')).toHaveLength(0)
    expect(rail().querySelectorAll('[data-group]')).toHaveLength(0)
    expect(rail().querySelectorAll('[data-collapsible]')).toHaveLength(0)
    // Both shapes are priced: four flat rows, four triggers.
    expect(rail().querySelectorAll('[data-measure-flat]')).toHaveLength(4)
    expect(rail().querySelectorAll('[data-measure-trigger]')).toHaveLength(4)
    // …and the rail's pills are explicitly unfocusable (belt and braces over the
    // stylesheet's `visibility: hidden`).
    for (const pill of Array.from(rail().querySelectorAll('button'))) {
      expect(pill.getAttribute('tabindex')).toBe('-1')
    }
  })
})

describe('the tier opens the sets the width can afford', () => {
  it('at 1320px it is tier 2: sort AND per-page flat, folder and site still triggers', async () => {
    installFakeLayout()
    clientWidth = 1320
    const view = mountToolbar()
    await settle(view)

    // SORT — the owner's first ask — is a row of pills, never a select: all
    // three values, the pressed one on the plate, the axis written in front.
    const sort = group('sort')
    expect(sort.querySelector('.gv-trigger')).toBeNull()
    expect(sort.querySelectorAll(':scope > .gv-axis').length).toBeGreaterThan(0)
    const sortPills = [...sort.querySelectorAll('button')]
    expect(sortPills.map((b) => b.dataset['value'])).toEqual(['name', 'newest', 'oldest'])
    expect(sortPills.find((b) => b.dataset['value'] === 'name')?.getAttribute('aria-pressed')).toBe('true')
    // …and the first pill still names the axis for a screen reader, exactly as a
    // flat group always has.
    expect(sortPills[0]!.getAttribute('aria-label')).toBe('Sort: Name')

    // PER-PAGE — the second ask — same shape, ladder plus the `All` sentinel.
    const perPage = group('per-page')
    expect(perPage.querySelector('.gv-trigger')).toBeNull()
    expect([...perPage.querySelectorAll('button')].map((b) => b.dataset['value'])).toEqual([
      '30', '60', '90', 'all',
    ])

    // The tier stops where the width stops: folder and site are untouched.
    expect(group('folder').querySelector('.gv-trigger')).not.toBeNull()
    expect(group('site').querySelector('.gv-trigger')).not.toBeNull()
    expect(root().getAttribute('data-expanded-group')).toBeNull()
    // The row fits: no cue, no clipped count, no overflow.
    expect(strip().getAttribute('data-overflow')).toBe('none')
    expect(strip().querySelector('.gv-scroll-cue')).toBeNull()

    // The sets still WORK as pills: a pick writes the store and stays flat.
    const store = useGalleryStore()
    const ninety = [...perPage.querySelectorAll('button')].find((b) => b.dataset['value'] === '90')!
    ninety.click()
    await settle(view)
    expect(store.perPage).toBe(90)
    expect(perPage.querySelector('.gv-trigger')).toBeNull()
  })

  it('at 2400px — a 21:9 strip — every set is open and the row still fits', async () => {
    installFakeLayout()
    clientWidth = 2400
    const view = mountToolbar()
    await settle(view)

    for (const key of ['folder', 'site', 'sort', 'per-page']) {
      expect(group(key).querySelector('.gv-trigger'), key).toBeNull()
      // The flat set shows EVERY value. The counts are the vocabulary's: sort 3,
      // per-page 4 (ladder + sentinel), folder 4 — and `site` is the server's
      // GROUP BY, which the stub leaves empty, so its flat row is its one `All`
      // pill plus nothing. Still flat, still every value there is.
      expect(group(key).querySelectorAll('button').length).toBeGreaterThanOrEqual(1)
    }
    expect(group('sort').querySelectorAll('button')).toHaveLength(3)
    expect(group('per-page').querySelectorAll('button')).toHaveLength(4)
    expect(group('folder').querySelectorAll('button')).toHaveLength(4)
    expect(strip().getAttribute('data-overflow')).toBe('none')
    expect(strip().querySelector('.gv-scroll-cue')).toBeNull()
  })

  it('shrinking past the row falls back tier by tier, disclosures and all', async () => {
    installFakeLayout()
    clientWidth = 1320
    const view = mountToolbar()
    await settle(view)
    expect(group('sort').querySelector('.gv-trigger')).toBeNull()

    clientWidth = 1000
    window.dispatchEvent(new Event('resize'))
    await settle(view)

    // span(0) = 955 still fits 1000, so tier 0 with NO overflow — the fallback
    // restored the four disclosures without ever showing a scroll cue.
    for (const key of ['folder', 'site', 'sort', 'per-page']) {
      expect(group(key).querySelector('.gv-trigger'), key).not.toBeNull()
    }
    expect(strip().getAttribute('data-overflow')).toBe('none')
    expect(strip().querySelector('.gv-scroll-cue')).toBeNull()
  })

  it('the rail\'s pills are never counted as clipped controls', async () => {
    installFakeLayout()
    clientWidth = 950
    const view = mountToolbar()
    await settle(view)

    // Tier 0's span is 955: one pixel of real overflow, so the cue IS shown —
    // and the rail's pills (faked far off-screen, non-zero) must not appear in
    // the count. A phantom `+9` here would be the cue lying about the row.
    expect(strip().getAttribute('data-overflow')).toBe('end')
    expect(strip().querySelector('.gv-scroll-cue')).not.toBeNull()
    expect(strip().getAttribute('data-clipped')).toBe('0')
  })
})
