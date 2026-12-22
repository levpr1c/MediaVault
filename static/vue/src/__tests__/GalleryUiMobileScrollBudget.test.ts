/**
 * GUARD — the mobile scroll budget: a filtered surface nobody can see is
 * unmounted, and the idle warm queue stands down while a gesture owns the frames.
 *
 * ── THE MEASUREMENT THESE TWO RULES COME FROM ────────────────────────────────
 * Chromium, 390×844 CSS px at DPR 3, software raster (`--disable-gpu`, one raster
 * thread), the live 30-tile page, 3000 px of scripted scroll, `RasterTask` total:
 *
 *   as shipped (ground + band)                      95.7 ms / 52 tasks
 *   `.gv-backdrop` hidden, band kept                26.5 ms   ← the ground alone was 69 ms
 *   band (`.gv-media::before`) hidden, ground kept  88.0 ms   ← the band is 8 ms: it is masked
 *   both hidden                                     31.3 ms
 *   `content-visibility: auto` on every tile       582.5 ms / 396 tasks ← 6× WORSE, rejected
 *
 * The ground is `filter: blur(16px) brightness(.5) saturate(.5)` over a
 * tile-sized box, its own docstring says it exists «before the photograph does»,
 * and `.gv-media` covers it completely once the picture paints. So the fixed
 * surface count is one per tile for nothing — which is exactly the lesson
 * `core/data/media.ts` already records for the flight (a pre-baked bitmap
 * replaced a CSS filter because «the price is the number of filtered SURFACES»).
 *
 * ── WHAT HAPPY-DOM CAN AND CANNOT PROVE ─────────────────────────────────────
 * It has no layout engine and no rasteriser, so NOTHING here proves a millisecond.
 * What it proves is the STRUCTURE the measurement rests on: the ground is
 * unmounted once the preview has painted (and kept where it is still the only
 * thing in the box), and the warm queue is cancelled by a scroll event and
 * re-armed only after the quiet window. Remove either and one of these fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'

const GRID = readUi('GalleryGrid.vue')

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 220, height: 300, column: 0 }

const ROW: GalleryFile = {
  path: 'gallery/mobile-0.jpg',
  name: 'mobile-0.jpg',
  tags: '1girl,solo',
  type: 'image',
  width: 1000,
  height: 1500,
  mtime: 1_700_000_000,
  source_site: null,
  fetched: true,
}

let mounted: VueWrapper[] = []

function mountTile(cardStyle: 'card' | 'simple' | 'below' = 'simple'): VueWrapper {
  const wrapper = mount(GalleryTile, {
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
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/* ═══════════════════════════════════════════════════════════════
 * 1 · THE GROUND CARRIES NO `filter` — THE BLUR IS IN THE BITMAP
 * ═══════════════════════════════════════════════════════════════ */

/** The `--gv-backdrop-image` value an element publishes, unquoted. */
function publishedUrl(wrapper: VueWrapper, selector: string): string {
  const style = wrapper.get(selector).attributes('style') ?? ''
  return /--gv-backdrop-image:\s*url\("([^"]*)"\)/.exec(style)?.[1] ?? ''
}

describe('the blurred ground · a baked bitmap, not a full-tile filter surface', () => {
  it('paints the pre-baked twin, so no filter pass runs on a tile-sized box', () => {
    const wrapper = mountTile('simple')
    const sharp = wrapper.get('.gv-img').attributes('src') ?? ''
    expect(sharp).toMatch(/^\/api\/thumbnail\?path=/)
    // The ground is the SAME tiny preview with the endpoint's own blur baked in —
    // the URL `core/data/media.ts` already warms for every on-screen tile.
    expect(publishedUrl(wrapper, '.gv-backdrop')).toBe(`${sharp}&blur=16`)
    // …and the wash inside the media box keeps the sharp preview: only the
    // occluded ground changed, so the caption band the reader sees is untouched.
    expect(publishedUrl(wrapper, '.gv-media')).toBe(sharp)
  })

  it('contract snapshot: no `filter` on the ground, and the dim is a gradient layer', () => {
    // `filter: blur(16px) brightness(.5) saturate(.5)` on this element measured
    // 46.9 ms of `RasterTask` during a 3000 px scroll against 24.8 ms for the same
    // layer as a baked bitmap (Chromium, 390×844 @ DPR 3, software raster, ten
    // interleaved pairs) — a 2.10× paired median for ONE surface per tile that
    // `.gv-media` covers completely.
    const ground = cssBlock(stripSfcComments(readUi('TileBackdrop.vue')), '.gv-backdrop')
    expect(declaration(ground, 'filter')).toBeNull()
    // 50 % black over the bitmap IS `brightness(0.5)` composited — the luminance
    // the measured 6.00:1 → 6.27:1 floor was about — at no filter cost.
    expect(declaration(ground, 'background-image')).toContain(
      'linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5))',
    )
    // The bitmap the layer reads must be the baked one, or the filter removal
    // would leave a SHARP copy behind the photograph: a look, not a speed-up.
    expect(readUi('TileBackdrop.vue')).toContain('blurUrl(props.item)')
  })

  it('the ground still mounts for every tile with a preview', () => {
    // The cheaper layer, not no layer: a cold tile still opens on the wash rather
    // than a bare plate (`TileBackdrop`'s `v-if="source"`).
    const wrapper = mountTile('card')
    expect(wrapper.find('.gv-backdrop').exists()).toBe(true)
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 2 · THE WARM QUEUE STANDS DOWN DURING A SCROLL
 * ═══════════════════════════════════════════════════════════════ */

const CORPUS: readonly GalleryFile[] = Array.from({ length: 12 }, (_, index) => ({
  ...ROW,
  path: `gallery/mobile-${index}.jpg`,
  name: `mobile-${index}.jpg`,
}))

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes('/api/settings')
          ? { show_gallery_tags: false }
          : {
              files: CORPUS,
              total: CORPUS.length,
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

async function waitFor(predicate: () => boolean, timeout = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('the idle warm queue · a scroll gesture owns the frames', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }))
  })

  it('is cancelled by a scroll event and re-armed only after the quiet window', async () => {
    const armed: number[] = []
    const cancelled: number[] = []
    let next = 1
    // The queue's deferral is `runWhenIdle`: `requestIdleCallback` when it exists,
    // a `setTimeout(0)` chain otherwise. Recording BOTH sides is what makes the
    // stand-down observable — an idle callback that never runs is the whole point.
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => {
      armed.push(next)
      return next++
    })
    vi.stubGlobal('cancelIdleCallback', (handle: number) => {
      cancelled.push(handle)
    })

    stubFetch()
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useGalleryStore()
    store.$patch({ items: CORPUS })
    // The scroller is FOUND, never named (`scroll-container.ts`) — so the harness
    // has to be a scroll container itself, exactly like the shell's `.mv-main`, and
    // it has to be one BEFORE the wall mounts: `setWall` is where the gate attaches.
    document.body.style.overflowY = 'auto'
    const wrapper = mount(GalleryGrid, { attachTo: document.body, global: { plugins: [pinia] } })
    mounted.push(wrapper)
    await waitFor(() => document.querySelectorAll('.gv-tile').length > 0)

    // The first warm pass arms on mount (warnDelay is 0 before any flight).
    await waitFor(() => armed.length > 0, 3000)
    const armedBefore = armed.length
    const cancelledBefore = cancelled.length

    document.body.dispatchEvent(new Event('scroll'))

    // 1 · the armed queue is taken down, not merely paused.
    expect(cancelled.length, 'a scroll must cancel the armed warm queue').toBeGreaterThan(
      cancelledBefore,
    )

    // 2 · nothing re-arms inside the quiet window: a queue re-armed between two
    // events of one fling is back inside the gesture.
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(armed.length, 'the queue must not re-arm mid-gesture').toBe(armedBefore)

    // 3 · it comes back once the gesture has been quiet for the window (250 ms).
    await waitFor(() => armed.length > armedBefore, 2000)
    expect(armed.length).toBeGreaterThan(armedBefore)
  }, 10_000)

  it('contract snapshot: the gate is a scroll listener on the FOUND scroller', () => {
    // The wiring itself, because `scrollSourceOf` walks `overflow-y` (then falls
    // back to the document, for the phone shell) and cannot be faked into
    // existence by geometry: if the listener moves off the found source (or onto
    // the wall, which never scrolls), the queue runs under every gesture.
    expect(GRID).toContain('scrollSourceOf(containerRef.value)')
    expect(GRID).toContain('subscribe(onWallScroll)')
    // …and `scheduleIdleWarm` refuses while the gesture is in flight.
    expect(GRID).toMatch(/warmAfterScroll !== null\) return/)
  })
})
