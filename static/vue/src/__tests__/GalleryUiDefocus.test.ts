/**
 * THE BAKED DEFOCUS — a real, small blurred `<img>` instead of a live `filter`.
 *
 * ── WHAT CHANGED, AND WHY IT HAD TO CHANGE THIS WAY ────────────────────────
 * The page change used to defocus with `filter: blur(16px)` on `.gv-media`. That is
 * a filter LAYER inside a box that animates, and this engine re-rasterises such a
 * layer every frame: at thirty tiles it cost the gesture two thirds of its frames
 * (measured p50 50 ms against a 17 ms budget). Every cheaper substitute measured
 * the same, because the price is the number of filtered SURFACES and not the
 * radius — `ui/GalleryGrid.vue`'s VEIL block and `grid-transition-config.ts` hold
 * the tables. The one construction those passes did NOT cover is a PRE-BAKED
 * bitmap: an ordinary `<img>` whose `opacity` alone the flight ramps, which is
 * compositor work. A decoded bitmap is free to composite; a filtered surface is
 * not.
 *
 * ── WHAT THIS FILE PINS ────────────────────────────────────────────────────
 *   1. The layer is a `<img>` pointing at `/api/thumbnail?path=…&blur=16` — the
 *      endpoint's own baked variant, on its own cache key (`tests/test_thumbnail_blur.py`
 *      proves the server half) — and never a `filter`.
 *   2. It is mounted for the tiles on screen at `leave`, held through `morph`, and
 *      UNMOUNTED on landing: the tile-image count before and after a page change is
 *      identical. That is the teardown proof the brief asks for, and it is what
 *      stops the layer from leaking one `<img>` per tile per page change.
 *   3. It is mounted from the OUTGOING page's picture and its `src` does not change
 *      across the swap: a substring check of the outgoing file's path, and an
 *      identity check of the src before and after `morph` begins.
 *   4. `prefers-reduced-motion` never mounts it — the instant swap in
 *      `use-grid-transition` returns before the slot is stamped — and the
 *      stylesheet's gate hides it for a reader who flips the setting mid-flight.
 *   5. `warmIdle` issues a FEW requests per idle callback, not all of them at once,
 *      because a queue that fires 30 at once spends the same main thread as the
 *      gesture it is preparing for.
 *
 * ── WHAT IS *NOT* PROVEN HERE ───────────────────────────────────────────────
 * happy-dom has no layout engine and no compositor. Nothing in this file measures a
 * frame, an opacity value or a paint. The frame budget is measured in a browser
 * (`/tmp/opencode/mv-measure.mjs` against a live :5050) and the screenshots are
 * evidence, not assertions.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import { blurUrl, BLUR_RADIUS } from '../mediavault/views/gallery/core/data/media'
import { warmIdle } from '../mediavault/views/gallery/core/transition/preload-media'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface Row {
  path: string
  name: string
  tags: string
  type: 'image'
  width: number
  height: number
  mtime: number
  source_site: string | null
  fetched: boolean
}

function corpus(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `row-${String(i).padStart(4, '0')}.jpg`,
    name: `row-${String(i).padStart(4, '0')}.jpg`,
    tags: 'landscape',
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }))
}

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')
const TILE_SOURCE = readFileSync(join(UI_DIR, 'GalleryTile.vue'), 'utf8')
const GRID_SOURCE = readFileSync(join(UI_DIR, 'GalleryGrid.vue'), 'utf8')

/** Block comments stripped, so prose about a selector is never read as the rule. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}
const TILE_CSS = withoutComments(TILE_SOURCE)
const GRID_CSS = withoutComments(GRID_SOURCE)

function cssRule(css: string, selector: string): string {
  const at = css.indexOf(selector)
  if (at < 0) return ''
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  return close < 0 ? '' : css.slice(open + 1, close)
}

/** Poll until `predicate` holds, with real timers (the flight uses `setTimeout`). */
async function waitFor(predicate: () => boolean, timeout = 4000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

let wrapper: VueWrapper | null = null

/**
 * The store fires its own `load()` on first use (module-scoped `loadStarted`) and
 * REPLACES `items` with whatever the walk returns. So the network is stubbed to the
 * same corpus the test patches: whichever of the two wins, the wall holds one page
 * of real rows. Without this the walk fails, `items` becomes `[]`, and the wall has
 * nothing to fly — which is a test artefact, not a defect.
 */
function stubFetch(rows: Row[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes('/api/settings')
          ? { show_gallery_tags: false }
          : {
              files: rows,
              total: rows.length,
              pages: 1,
              page: 1,
              per_page: 200,
              categories: {},
              folder_counts: {},
              site_counts: {},
              media_dir_set: true,
              current_folder: 'all',
              current_site: 'all',
            },
    })),
  )
}

async function mountGrid(count = 40): Promise<VueWrapper> {
  const rows = corpus(count)
  stubFetch(rows)
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: rows })
  wrapper = mount(GalleryGrid, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  await waitFor(() => store.items.length === count)
  await waitFor(() => document.querySelectorAll('.gv-tile').length > 0)
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const defocusNodes = (): Element[] => [...document.querySelectorAll('.gv-defocus')]
const mediaImages = (): Element[] => [...document.querySelectorAll('.gv-media img')]

describe('the defocus is a baked picture, not a filter', () => {
  it('the layer is an img over the endpoint’s blurred variant, and nothing is filtered', () => {
    expect(TILE_SOURCE).toContain('class="gv-defocus"')
    // The URL carries the radius, because the radius is the cache identity.
    expect(TILE_SOURCE).toContain(':src="blurSrc"')
    const rule = cssRule(TILE_CSS, '.gv-defocus')
    expect(rule).toMatch(/position:\s*absolute/)
    expect(rule).toMatch(/z-index:\s*1/)
    // THE ENTIRE POINT: no filter anywhere on this layer or its phases.
    expect(rule).not.toMatch(/filter:/)
    for (const phase of ['leave', 'morph', 'reveal']) {
      const leg = cssRule(GRID_CSS, `[data-phase='${phase}'] :deep(.gv-defocus)`)
      expect(leg, `no ${phase} leg for the defocus`).not.toBe('')
      expect(leg, `${phase} leg reintroduced a filter`).not.toMatch(/filter:/)
    }
  })

  it('the layer covers the WHOLE PLACE — the tile, not the media box', () => {
    // «я хочу чтобы не просто фото, а МЕСТО В РАМКЕ ПОД ФОТО, блюрилось». As a child of
    // `.gv-media` the layer inherited that box's `scale(var(--gv-scale))` and shrank
    // with the photograph, so the ring around it showed the card's PLATE: a sharp edge
    // around a blurred picture, in all three card styles. It is a sibling of the
    // picture button now, `inset: 0` on the tile, and it does NOT scale — one
    // continuous composition, with the sharp picture receding into it.
    const rule = cssRule(TILE_CSS, '.gv-defocus')
    expect(rule).toMatch(/inset:\s*0/)
    expect(rule).toMatch(/object-fit:\s*cover/)
    // The markup is OUTSIDE the media box: after the picture button, before the strip.
    const buttonClose = TILE_SOURCE.indexOf('</button>')
    const plate = TILE_SOURCE.indexOf('class="gv-defocus"')
    const meta = TILE_SOURCE.indexOf('<span class="gv-meta"')
    expect(buttonClose).toBeGreaterThan(-1)
    expect(plate).toBeGreaterThan(buttonClose)
    expect(meta).toBeGreaterThan(plate)
    // …and the flight never scales it back down.
    expect(GRID_CSS).not.toMatch(/gv-defocus[^{]*\{[^}]*transform:\s*scale/)
  })

  it('the ramp is an animation at `leave` and an opacity transition at `reveal`', () => {
    // A newly inserted element has no before-change style, so a `transition` on the
    // `leave` leg would snap instead of ramping — the keyframes are why it does not.
    const leave = cssRule(GRID_CSS, "[data-phase='leave'] :deep(.gv-defocus)")
    expect(leave).toMatch(/animation:\s*gv-defocus-in/)
    expect(GRID_CSS).toMatch(/@keyframes gv-defocus-in/)

    const morph = cssRule(GRID_CSS, "[data-phase='morph'] :deep(.gv-defocus)")
    expect(morph).toMatch(/opacity:\s*1/)
    expect(morph).toMatch(/animation:\s*none/)

    const reveal = cssRule(GRID_CSS, "[data-phase='reveal'] :deep(.gv-defocus)")
    expect(reveal).toMatch(/opacity:\s*0/)
    expect(reveal).toMatch(/transition:\s*opacity/)
  })

  it('the reduced-motion gate kills the layer rather than shortening it', () => {
    const gateAt = GRID_CSS.lastIndexOf('@media (prefers-reduced-motion: reduce)')
    expect(gateAt).toBeGreaterThan(-1)
    const gate = GRID_CSS.slice(gateAt)
    const leg = cssRule(gate, ':deep(.gv-defocus)')
    expect(leg, 'the defocus is not gated').not.toBe('')
    expect(leg).toMatch(/opacity:\s*0/)
    expect(leg).toMatch(/animation:\s*none/)
    expect(leg).toMatch(/transition:\s*none/)
  })

  it('the URL is the same picture at the baked radius', () => {
    const item = corpus(1)[0] as unknown as Parameters<typeof blurUrl>[0]
    expect(blurUrl(item)).toBe(
      `/api/thumbnail?path=${encodeURIComponent(item.path)}&blur=${BLUR_RADIUS}`,
    )
    // 16 is one of the three the endpoint accepts (`config._THUMB_BLUR_RADII`).
    expect([8, 16, 24]).toContain(BLUR_RADIUS)
  })
})

describe('the layer exists for the flight and for nothing else', () => {
  it('mounts at `leave`, shows the OUTGOING picture, and is gone on landing', async () => {
    await mountGrid(40)

    // At rest: no defocus node anywhere.
    expect(defocusNodes()).toHaveLength(0)
    const tilesBefore = document.querySelectorAll('.gv-tile').length
    const imagesBefore = mediaImages().length
    expect(imagesBefore).toBeGreaterThan(0)
    // `.gv-img` + `.gv-original` at rest; the ghost and the defocus are flight-only.
    const imagesPerTile = imagesBefore / tilesBefore
    expect(Number.isInteger(imagesPerTile)).toBe(true)

    const store = useGalleryStore()
    const outgoing = new Set(store.paged.map((item) => item.path))
    expect(outgoing.size).toBeGreaterThan(0)

    store.setPage(2)
    const incoming = new Set(store.paged.map((item) => item.path))
    // The two pages are disjoint, so a leaked incoming src is unambiguous.
    expect([...incoming].some((path) => outgoing.has(path))).toBe(false)

    // The flight is mid-`leave`/`morph` for a few hundred ms. Wait for the layer.
    await waitFor(() => defocusNodes().length > 0)
    const during = defocusNodes()
    const tilesDuring = document.querySelectorAll('.gv-tile').length
    // One per tile in the flight, and every one of them shows the OUTGOING file:
    // `blurSrc` is stamped in `leave` and never recomputed at the swap.
    expect(during.length).toBe(tilesDuring)
    for (const node of during) {
      const src = node.getAttribute('src') ?? ''
      expect(src).toContain(`blur=${BLUR_RADIUS}`)
      const path = decodeURIComponent((src.match(/[?&]path=([^&]*)/)?.[1] ?? ''))
      expect(outgoing.has(path), `${path} is not on the outgoing page`).toBe(true)
    }

    // ONE `<img>` per tile INSIDE the media box for the length of the flight — the
    // ghost, in addition to the resting pair. The defocus is NOT one of them any more:
    // it is a sibling of the picture button (counted above, one per tile, unchanged),
    // because a blurred copy that lives inside `.gv-media` inherits that box's
    // contraction — and a copy that shrinks with the picture can never cover the ring
    // its own shrinking opens (`GalleryTile.vue`'s THE BAKED DEFOCUS note).
    expect(mediaImages().length).toBe(tilesDuring * (imagesPerTile + 1))

    // …and the page change lands.
    await waitFor(() => store.page === 2 && defocusNodes().length === 0)
    const tilesAfter = document.querySelectorAll('.gv-tile').length
    // TEARDOWN: the defocus added one `<img>` per tile for the length of the flight
    // and not one beyond it — per tile, so a shorter arriving page cannot mask a leak.
    expect(mediaImages().length).toBe(tilesAfter * imagesPerTile)
  }, 20000)

  it('the src does not change across the swap', async () => {
    await mountGrid(40)
    const store = useGalleryStore()
    const outgoing = store.paged[0]?.path ?? ''
    store.setPage(2)
    await waitFor(() => defocusNodes().length > 0)
    const firstSrc = defocusNodes()[0]?.getAttribute('src') ?? ''
    expect(firstSrc).toContain(encodeURIComponent(outgoing))
    // `morph` writes the NEW items into the slots; the defocus must not follow them.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const later = defocusNodes()
    if (later.length > 0) expect(later[0]?.getAttribute('src')).toBe(firstSrc)
    await waitFor(() => store.page === 2 && defocusNodes().length === 0)
  }, 20000)

  it('prefers-reduced-motion mounts nothing and swaps in one go', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }))
    await mountGrid(40)
    const store = useGalleryStore()
    const firstBefore = store.paged[0]?.path ?? ''
    store.setPage(2)
    // Never a defocus node, at any point in the sweep.
    const seen: number[] = []
    const started = Date.now()
    while (Date.now() - started < 400) {
      seen.push(defocusNodes().length)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(Math.max(...seen)).toBe(0)
    expect(store.page).toBe(2)
    expect(store.paged[0]?.path).not.toBe(firstBefore)
  }, 20000)
})

describe('the visible page is warmed on idle, a few at a time', () => {
  it('issues `perCallback` requests per idle callback, and cancel stops the queue', async () => {
    const requested: string[] = []
    const callbacks: Array<() => void> = []
    vi.stubGlobal('Image', class {
      decoding = 'async'
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(value: string) {
        requested.push(value)
        this.onload?.()
      }
      get src(): string {
        return ''
      }
    })
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => {
      callbacks.push(fn)
      return callbacks.length
    })
    vi.stubGlobal('cancelIdleCallback', () => {})

    const urls = Array.from({ length: 7 }, (_, i) => `/api/thumbnail?path=idle-${i}&blur=16`)
    const cancel = warmIdle(urls, 3)

    // Nothing is requested until the browser is idle.
    expect(requested).toHaveLength(0)
    callbacks.shift()?.()
    expect(requested).toHaveLength(3)
    // ── THE NEXT BATCH WAITS FOR THIS ONE TO SETTLE (2026-11-23) ──────────────
    // The cap is on requests IN FLIGHT, so the queue only arms the next idle callback
    // once the batch has resolved — a microtask turn after the stub's `onload`.
    await new Promise((resolve) => setTimeout(resolve, 0))
    callbacks.shift()?.()
    expect(requested).toHaveLength(6)
    await new Promise((resolve) => setTimeout(resolve, 0))
    callbacks.shift()?.()
    expect(requested).toHaveLength(7)

    // A cancelled queue does not continue on the next idle callback.
    requested.length = 0
    const cancelSecond = warmIdle(
      Array.from({ length: 6 }, (_, i) => `/api/thumbnail?path=cancel-${i}&blur=16`),
      2,
    )
    callbacks.shift()?.()
    expect(requested).toHaveLength(2)
    cancelSecond()
    await new Promise((resolve) => setTimeout(resolve, 0))
    callbacks.shift()?.()
    expect(requested).toHaveLength(2)

    cancel()
  })

  it('the wall warms on idle and cancels the queue when a flight starts', () => {
    // Structural: the wall is the only place that knows which tiles are on screen,
    // and the watcher must cancel rather than let a warm queue run under a gesture.
    expect(GRID_SOURCE).toMatch(/warmIdle\(/)
    expect(GRID_SOURCE).toMatch(/runWhenIdle\(/)
    expect(GRID_CSS).toBeDefined()
    const script = withoutComments(GRID_SOURCE)
    expect(script).toMatch(/if \(phase\.value === 'idle'\) scheduleIdleWarm\(\)/)
    expect(script).toMatch(/else cancelIdleWarm\(\)/)
    // The neighbours are what the pagination gesture needs, and they are warmed through
    // the SAME queue — there is no second loader and no second cache.
    expect(script).toMatch(/function neighbourPageUrls\(/)
    expect(script).toMatch(/neighbourPageUrls\(store\.page \+ 1, onScreen\)/)
    expect(script).toMatch(/neighbourPageUrls\(store\.page - 1, onScreen\)/)
  })
})
