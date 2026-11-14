/**
 * GUARD — the page change lands ONCE.
 *
 * The owner, 2026-11-15: «анимация в два этапа проходит, что карточки меняют форму
 * ПРИ переходе И ПОСЛЕ перехода». Two independent mechanisms could produce that, and
 * both are pinned here, because each one is a single line away from coming back:
 *
 *   1. THE SETTLE WAS MEASURED THROUGH A TRANSFORM. `below`'s caption band is a
 *      MEASURED box (the packer reserves what the strip paints). The settle used to run
 *      on the `morph` frame, where every surviving card is painted at its OLD size by
 *      the box morph — `scaleY = fromHeight / toHeight`, **0.265 to 2.415** across one
 *      live page change — so it published heights up to 2.4× wrong and the observer's
 *      truthful delivery repacked the wall afterwards: measured at 1440x900 on the live
 *      server, `below`, 30 tiles, **25 of 30 tiles moved after landing, worst
 *      66.58 px**. The settle now runs on the swap PRELUDE, before `data-phase` flips,
 *      and `flightSafeMeasurements` honours the page's own map from that instant. Same
 *      measurement after the fix: **0.00 px**.
 *   2. A LATE WEBFONT IS THE OTHER WRITER of that map. So the flight waits for
 *      `document.fonts.ready` before it swaps, on the same bounded budget as the image
 *      decode.
 *
 * WHAT HAPPY-DOM CANNOT PROVE: geometry. Its layout is a flat zero, so no assertion
 * here can measure a rect. The frame-by-frame rect delta is measured in a browser and
 * reported with the change; the structural orderings below are what keeps it 0.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import { fontsReady } from '../mediavault/views/gallery/core/transition/use-grid-transition'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { declaration, readUi, stripSfcComments } from './galleryCss'

const GRID_SOURCE = readUi('GalleryGrid.vue')
const GRID_SCRIPT = stripSfcComments(GRID_SOURCE)
const TRANSITION_SOURCE = readUi('../core/transition/use-grid-transition.ts')

/** The body of the first rule that CONTAINS `marker` in its selector. */
function ruleBodyContaining(source: string, marker: string): string {
  const at = source.indexOf(marker)
  if (at < 0) return ''
  const open = source.indexOf('{', at)
  const close = source.indexOf('}', open)
  return open < 0 || close < 0 ? '' : source.slice(open + 1, close)
}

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
    tags: 'landscape, sky',
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }))
}

async function waitFor(predicate: () => boolean, timeout = 6000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

let wrapper: VueWrapper | null = null

function stubFetch(rows: Row[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes('/api/settings')
          ? // `below` — the ONE card style with a measured caption band, i.e. the
            // only one the settle runs for at all.
            { show_gallery_tags: 'below' }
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

async function mountWall(count = 12): Promise<VueWrapper> {
  const rows = corpus(count)
  stubFetch(rows)
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: rows })
  wrapper = mount(GalleryGrid, { attachTo: document.body, global: { plugins: [pinia] } })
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
  // `document.fonts` is a getter on the real document; any stub is removed here.
  Reflect.deleteProperty(document, 'fonts')
})

describe('the box morph and the caption settle are ONE pass', () => {
  it('the settle runs on the swap PRELUDE, before `data-phase` becomes `morph`', () => {
    // Order in the source is the contract. `onSettled()` must come first: on the
    // `morph` frame the card is painted at its old size and the read is a `scaleY`
    // multiple of the truth (0.265–2.415 measured), which is the 66.58px repack.
    const script = TRANSITION_SOURCE
    expect(script, 'the flight source was not found').not.toBe('')
    const settled = script.indexOf('options.onSettled?.()')
    const morph = script.indexOf("phase.value = 'morph'")
    expect(settled).toBeGreaterThan(-1)
    expect(morph).toBeGreaterThan(-1)
    expect(settled, 'the settle must precede the phase flip').toBeLessThan(morph)
  })

  it('the settled map is honoured BEFORE the phase branch, or the pack stays on the estimate', () => {
    // `flightSafeMeasurements` used to branch on `phase` first, which meant the map the
    // settle published while `data-phase` still read `leave` was ignored by the packer
    // — the pack landed on the estimate and repacked on the flip.
    //
    // `currentPhase()` is the LATE-bound read of `phase`: `<script setup>` runs
    // top-to-bottom, and `useGridLayout` evaluates `extraHeights` once during setup
    // (watch's source getter runs immediately), before `phase` exists. With the card
    // style already cached as `below` — a second mount in one session, and a remount on
    // re-entering `/gallery` from the comics is exactly that — a direct `phase.value`
    // threw `Cannot access 'phase' before initialization`.
    const fn = GRID_SCRIPT.slice(GRID_SCRIPT.indexOf('function flightSafeMeasurements'))
    const body = fn.slice(0, fn.indexOf('\n}'))
    const settledFirst = body.indexOf('settledInFlight.value')
    const phaseFirst = body.indexOf('currentPhase()')
    expect(settledFirst).toBeGreaterThan(-1)
    expect(phaseFirst).toBeGreaterThan(-1)
    expect(settledFirst).toBeLessThan(phaseFirst)
    // …and the direct read is gone from this function entirely.
    expect(body).not.toContain('phase.value')
    // The late binding is assigned where `phase` exists, and nowhere else.
    expect(GRID_SCRIPT).toContain('currentPhase = () => phase.value')
  })

  it('the wall height is written WITH the flip, not on the prelude frame', () => {
    // The prelude frame is not painted, but writing the height there would leave the
    // `--gv-morph` glide nothing to start from and the pager would jump instead.
    const script = TRANSITION_SOURCE
    const flip = script.indexOf("phase.value = 'morph'")
    const height = script.indexOf('wallHeight.value = options.height.value', flip)
    expect(height).toBeGreaterThan(0)
    expect(height, 'the height must be written on the flip, after it').toBeGreaterThan(flip)
  })
})

describe('a late webfont cannot move a caption row after the settle', () => {
  it('the flight waits for `document.fonts.ready` before it swaps', () => {
    expect(TRANSITION_SOURCE).toContain('fontsReady()')
    // …on the SAME bounded budget as the decode, so a slow font delays the swap and
    // never holds the wall in the air.
    const ready = TRANSITION_SOURCE.slice(TRANSITION_SOURCE.indexOf('const ready ='))
    expect(ready.slice(0, ready.indexOf('\n'))).toContain('warmMedia(')
    expect(ready.slice(0, ready.indexOf('\n'))).toContain('fontsReady()')
  })

  it('`fontsReady` is total: absent `document.fonts` resolves immediately', async () => {
    Reflect.deleteProperty(document, 'fonts')
    await expect(fontsReady()).resolves.toBeUndefined()
  })

  it('the flight CONSULTS `document.fonts` on every page change', async () => {
    // The behavioural half of the structural assertion above, and it fails for exactly
    // one reason: `fontsReady()` dropped out of `fly()`'s pre-swap budget. A wall-clock
    // assertion cannot carry this on a loaded machine (a 166 ms `leave` has been
    // observed firing at 250 ms), so what is pinned is the READ.
    vi.stubGlobal(
      'Image',
      class {
        decoding = 'async'
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_value: string) {
          this.onload?.()
        }
      },
    )

    let fontReads = 0
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      get() {
        fontReads += 1
        return { status: 'loaded', ready: Promise.resolve() }
      },
    })

    await mountWall(60)
    const store = useGalleryStore()
    const phaseOf = (): string | undefined =>
      document.querySelector<HTMLElement>('.gv-wall')?.dataset.phase
    const atRest = fontReads

    store.setPage(2)
    await waitFor(() => fontReads > atRest, 6000)
    expect(fontReads, 'the flight never asked whether type had settled').toBeGreaterThan(atRest)
    await waitFor(() => phaseOf() === 'idle')
  }, 20000)

  it('a font that NEVER settles can only delay the swap — it cannot hold the wall', async () => {
    vi.stubGlobal(
      'Image',
      class {
        decoding = 'async'
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_value: string) {
          this.onload?.()
        }
      },
    )
    // Pending forever: the preload budget is what ends the wait.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { status: 'loading', ready: new Promise<void>(() => {}) },
    })

    await mountWall(60)
    const store = useGalleryStore()
    const firstPath = store.paged[0]?.path ?? ''
    const phaseOf = (): string | undefined =>
      document.querySelector<HTMLElement>('.gv-wall')?.dataset.phase
    expect(phaseOf(), 'the wall did not mount').toBeDefined()

    store.setPage(2)
    expect(store.paged[0]?.path).not.toBe(firstPath)

    // The phase SEQUENCE, not a wall-clock bound: `leave` → `morph` → `idle` has to
    // happen, because the wait is bounded by `preloadTimeout − leave` (270 ms) and not
    // by the font. A flight held by type would never leave `leave` at all — `fly()`
    // would sit in its pre-swap `Promise.race` forever.
    const seen: string[] = []
    const started = Date.now()
    while (Date.now() - started < 8000) {
      const current = phaseOf()
      if (current !== undefined && seen.at(-1) !== current) seen.push(current)
      if (current === 'idle' && seen.includes('morph')) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const at = (value: string): number => seen.lastIndexOf(value)
    expect(seen, `phases seen: ${seen.join(' → ')}`).toContain('leave')
    expect(at('morph'), `phases seen: ${seen.join(' → ')}`).toBeGreaterThan(at('leave'))
    expect(at('idle'), `phases seen: ${seen.join(' → ')}`).toBeGreaterThan(at('morph'))
  }, 20000)
})

describe('a wall mounted a SECOND time does not throw on its own caption path', () => {
  it('mounts twice with a warm card-style cache and a page of rows', async () => {
    // The crash this pins was found by the tests above, not by the owner: the card
    // style lives in a module-scoped cache (`use-gallery-card-style`), so the SECOND
    // mount in one session — a reader who goes to the comics and comes back to
    // `/gallery` — knows it is `below` during `setup()`, takes the caption path in
    // `extraHeights`, and hit `phase` before it existed. Happy-dom cannot see the wall,
    // but it sees an ERROR, and an unhandled one fails this suite.
    await mountWall(60)
    expect(document.querySelectorAll('.gv-tile').length).toBeGreaterThan(0)
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''

    await mountWall(60)
    expect(document.querySelectorAll('.gv-tile').length).toBeGreaterThan(0)
    expect(document.querySelector<HTMLElement>('.gv-wall')?.dataset.phase).toBe('idle')
  }, 20000)
})

describe('`below`: the caption band is part of the defocused place', () => {
  const leg = ruleBodyContaining(GRID_SOURCE, "data-card-style='below'] .gv-meta")

  it('all three phases drop the band plate to the tile’s own 88 % mix', () => {
    for (const phase of ['leave', 'morph', 'reveal']) {
      expect(GRID_SOURCE).toContain(
        `.gv-wall[data-phase='${phase}'] :deep(.gv-tile[data-card-style='below'] .gv-meta)`,
      )
    }
    expect(leg, 'the band leg is missing').not.toBe('')
    const background = declaration(leg, 'background')
    expect(background).toContain('color-mix')
    // The SAME 88 % the tile's own plate uses, and the number that keeps white chip
    // text above AA (~5.8:1) even over the brightest photograph.
    expect(background).toContain('88%')
    expect(background).toContain('var(--v2c-surface')
  })

  it('the chips still paint ABOVE it — text is not part of the photograph', () => {
    // `.gv-meta` is the box this leg repaints and the chips are its children, so the
    // leg can never be hoisted onto them.
    expect(GRID_SOURCE).not.toMatch(/data-card-style='below'\] \.gv-chip\b/)
  })
})
