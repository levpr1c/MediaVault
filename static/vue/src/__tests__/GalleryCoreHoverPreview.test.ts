/**
 * PORTED 2026-10-11 from
 * `gallery-mockup/src/core/preview/use-hover-preview.spec.ts`.
 *
 * `core/preview/use-hover-preview.ts` is a TWO-LINE diff from the mockup (the
 * `originalUrl` import moved from the cut `seed.ts` to `core/data/media.ts`), so
 * every assertion below is the mockup's. What changed: the import paths, the
 * photo/video fixtures (the demo seed is CUT here), and the stylesheet reader
 * (`node:fs` instead of the `import.meta.glob` `?raw` trick this build's vitest
 * config cannot serve).
 *
 * ── WHY THERE IS A FAKE `Image` ──────────────────────────────────────────────
 * The production load is an `Image` decode of a data-URI. `happy-dom` parses the
 * `<img>` and resolves `src`, but it never FETCHES and never fires `load` or
 * `error`, so against the real constructor every decode would hang forever and
 * every assertion here would be vacuous. The registry therefore takes a
 * `createImage` seam, and the spec drives each decode by dispatching `load` or
 * `error` on a real `HTMLImageElement` it controls. The element is genuine — only
 * the fetch is the test's to complete — so `addEventListener` and
 * `removeEventListener` are exercised for real, including the teardown on settle.
 *
 * ── WHAT IS ASSERTED ABOUT OPACITY ───────────────────────────────────────────
 * The visible swap is `opacity: 1` on `.gv-original[data-state='ready']`. That
 * rule lives in `GalleryTile.vue`'s scoped stylesheet, which no unit test can
 * evaluate. So the unit spec pins the STATE the rule reads — plus the stylesheet
 * text that turns it into an opacity — and the browser harness pins the computed
 * `opacity` at runtime. Together they cover the crossfade; neither pretends to
 * be the other.
 *
 * ── THE TEN REQUIRED ASSERTIONS ──────────────────────────────────────────────
 *  1. nothing happens before 200ms
 *  2. the load starts at 200ms
 *  3. leaving at 100ms cancels the load entirely
 *  4. leaving after the load started marks it stale; a late completion does NOT set ready
 *  5. a failed load leaves the state short of `ready` and does not reject
 *  6. re-entering does not start a second load while one is in flight
 *  7. never more than 4 in-flight originals under a 20-tile sweep
 *  8. with a coarse pointer, `pointerenter` produces no load (and no listener)
 *  9. reduced motion still performs the swap
 * 10. unmount aborts an in-flight load and clears the timer
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import { originalUrl, previewUrl } from '../mediavault/views/gallery/core/data/media'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import {
  HOVER_DWELL_MS,
  HOVER_MEDIA_QUERY,
  MAX_INFLIGHT_ORIGINALS,
  createOriginalRegistry,
  originalRegistry,
  useHoverPreview,
  type HoverPreview,
  type OriginalRegistry,
} from '../mediavault/views/gallery/core/preview/use-hover-preview'

/**
 * The demo seed is CUT in this build (`core/data/` ships `media.ts` only), so the
 * fixtures are explicit. `photo(i)` is a portrait 2:3 photo and `video` is a
 * movie — the two shapes every row below distinguishes, and nothing else the
 * preview layer looks at. The index parameter is load-bearing: two specs build a
 * 20-tile sweep and a 6-tile sweep and `originalUrl` keys on `path`, so six
 * copies of one path would be ONE decode and the cap rows would prove nothing.
 */
function photo(i: number): GalleryFile {
  return {
    path: `gallery/row-${i}.jpg`,
    name: `row-${i}.jpg`,
    tags: 'landscape',
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }
}
const video: GalleryFile = {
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

/** Two microtask turns plus a render tick: enough for every `.then` to land. */
async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

/* ── the controllable decode seam ───────────────────────────────────────────── */

interface Pending {
  readonly element: HTMLImageElement
  /** Read back off the element, since `createImage` runs before `src` is set. */
  readonly url: string
  resolve(): void
  reject(): void
}

interface DecodeFixture {
  readonly registry: OriginalRegistry
  readonly pending: Pending[]
}

/**
 * A registry whose decodes only complete when the test says so. `pending` grows
 * in admission order, which is what makes the FIFO cap observable.
 */
function decodesUnderTest(options: Parameters<typeof createOriginalRegistry>[0] = {}): DecodeFixture {
  const pending: Pending[] = []
  const registry = createOriginalRegistry({
    ...options,
    createImage: () => {
      const element = document.createElement('img')
      pending.push(pendingFor(element))
      return element
    },
  })
  return { registry, pending }
}

function pendingFor(element: HTMLImageElement): Pending {
  return {
    element,
    get url(): string {
      return element.getAttribute('src') ?? ''
    },
    resolve: () => element.dispatchEvent(new Event('load')),
    reject: () => element.dispatchEvent(new Event('error')),
  }
}

/**
 * Makes the DEFAULT registry drivable.
 *
 * The `GalleryTile` suite mounts the real component, which builds its composable
 * with no injected registry and therefore reaches the page-wide singleton and its
 * real `new Image()`. `happy-dom` never fetches, so that decode would hang
 * forever. Stubbing the `Image` global — rather than injecting a fixture — keeps
 * these tests on the production path, seam and all.
 */
function stubGlobalImages(): Pending[] {
  const pending: Pending[] = []
  vi.stubGlobal('Image', function StubImage(): HTMLImageElement {
    const element = document.createElement('img')
    pending.push(pendingFor(element))
    return element
  })
  return pending
}

/* ── the tile-under-test harness ────────────────────────────────────────────── */

interface Harness {
  readonly host: HTMLButtonElement
  readonly hover: HoverPreview
  readonly item: Ref<GalleryFile | undefined>
  unmount(): void
}

const harnesses: Harness[] = []
const mounted: VueWrapper[] = []

/**
 * Drives the composable exactly as the tile does: `setTile` bound as a function
 * ref on a real element, and the three published refs read in a render function.
 * Tests 1–7 and 10 need no markup; the tile's own markup has its own suite below.
 */
function harness(registry: OriginalRegistry, file: GalleryFile = photo(0)): Harness {
  const item = ref<GalleryFile | undefined>(file)
  let hover!: HoverPreview

  const Probe = defineComponent({
    setup() {
      hover = useHoverPreview({ item, registry })
      return () =>
        h('button', { ref: hover.setTile }, [
          h('img', {
            class: 'gv-original',
            'data-state': hover.originalState.value,
            src: hover.originalSrc.value,
          }),
          hover.videoActive.value
            ? h('video', {
                ref: hover.setVideo,
                class: 'gv-video',
                muted: true,
                loop: true,
                src: hover.originalSrc.value ?? videoSource(file),
              })
            : null,
        ])
    },
  })

  const wrapper = mount(Probe, { attachTo: document.body })
  const entry: Harness = {
    host: wrapper.get('button').element as HTMLButtonElement,
    hover,
    item,
    unmount: () => wrapper.unmount(),
  }
  harnesses.push(entry)
  return entry
}

/** A video tile shows the ORIGINAL as its poster source, per the tile template. */
function videoSource(file: GalleryFile): string {
  return originalUrl(file)
}

/**
 * A composable with no component around it, for assertions about listener
 * ATTACHMENT rather than behaviour. Mounted rather than called bare so
 * `onBeforeUnmount` has an active instance and Vue does not warn.
 */
function detachedHover(registry: OriginalRegistry): HoverPreview {
  let hover!: HoverPreview
  const Probe = defineComponent({
    setup() {
      hover = useHoverPreview({ item: () => photo(0), registry })
      return () => h('div')
    },
  })
  const wrapper = mount(Probe, { attachTo: document.body })
  mounted.push(wrapper)
  return hover
}

/* ── the hover gate ─────────────────────────────────────────────────────────── */

const realMatchMedia = window.matchMedia.bind(window)

/**
 * Answers every media query with `answer(query)`.
 *
 * The result is a REAL `MediaQueryList` with only `matches` redefined, because
 * the project has no `@types/node` and a hand-rolled object literal cannot
 * satisfy `MediaQueryList` without a cast — and a cast here would hide exactly
 * the interface the composable depends on.
 */
function stubMatchMedia(answer: (query: string) => boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string): MediaQueryList => {
    const list = realMatchMedia(query)
    Object.defineProperty(list, 'matches', { value: answer(query), configurable: true })
    return list
  })
}

function setHoverCapable(capable: boolean): void {
  stubMatchMedia((query) => (query === HOVER_MEDIA_QUERY ? capable : true))
}

beforeEach(() => {
  vi.useFakeTimers()
  originalRegistry.reset()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  for (const h of harnesses.splice(0)) h.unmount()
  document.body.innerHTML = ''
  window.matchMedia = realMatchMedia
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function open(h: Harness): void {
  h.host.dispatchEvent(new Event('pointerenter'))
}

function close(h: Harness): void {
  h.host.dispatchEvent(new Event('pointerleave'))
}

/* ── 1 + 2: the dwell ───────────────────────────────────────────────────────── */

describe('useHoverPreview — the 200ms dwell (J7)', () => {
  it('#1 does nothing at all before 200ms: no decode, no state change, no src', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS - 1)

    expect(pending).toHaveLength(0)
    expect(registry.stats.started).toBe(0)
    expect(h.hover.originalState.value).toBe('idle')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })

  it('#2 starts the decode at exactly 200ms and a success reaches ready', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(1)
    expect(pending[0]?.url).toBe(originalUrl(photo(0)))
    expect(h.hover.originalState.value).toBe('loading')

    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('ready')
    expect(h.hover.originalSrc.value).toBe(originalUrl(photo(0)))
  })

  it('restarts the dwell on a second enter rather than letting the first one fire', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(150)
    open(h)
    await vi.advanceTimersByTimeAsync(150)
    expect(pending).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(50)
    expect(pending).toHaveLength(1)
  })
})

/* ── 3: cancellation before the dwell fires ─────────────────────────────────── */

describe('useHoverPreview — leaving before the dwell fires', () => {
  it('#3 cancels the load entirely: leaving at 100ms means no decode, ever', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(100)
    close(h)
    await vi.advanceTimersByTimeAsync(2000)

    expect(pending).toHaveLength(0)
    expect(registry.stats.started).toBe(0)
    expect(registry.stats.inFlight).toBe(0)
    expect(h.hover.originalState.value).toBe('idle')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })
})

/* ── 4: staleness ───────────────────────────────────────────────────────────── */

describe('useHoverPreview — a completion that arrives after the pointer left', () => {
  it('#4 never reaches ready, and never binds a src, once the tile has been left', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(h.hover.originalState.value).toBe('loading')

    close(h)
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('idle')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })

  it('discards a completion belonging to a SUPERSEDED hover, not just to a left one', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    // enter → leave → enter, all before the first decode settles. The second
    // enter REUSES the in-flight decode, so one completion belongs to both
    // hovers. A boolean staleness flag would be `false` again by now and would
    // let it through; the monotonic token is what makes this exact.
    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    close(h)
    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(pending).toHaveLength(1)

    close(h)
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('idle')
  })

  it('still warms the cache from a discarded decode, so the next hover is instant', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    close(h)
    pending[0]?.resolve()
    await settle()

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(1)
    expect(registry.stats.started).toBe(1)
    expect(h.hover.originalState.value).toBe('ready')
  })
})

/* ── 5: a failed load ───────────────────────────────────────────────────────── */

describe('useHoverPreview — a load error keeps the preview', () => {
  it('#5 a failure never reaches ready and surfaces no error UI', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    pending[0]?.reject()
    await settle()

    expect(h.hover.originalState.value).toBe('failed')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })

  it('#5 the decode promise resolves false and never rejects', async () => {
    const { registry, pending } = decodesUnderTest()
    // NOT the mockup's `data:image/svg+xml,broken` literal: this project's
    // happy-dom fires `load` SYNCHRONOUSLY for any data URI, so the decode would
    // already have resolved `true` before `reject()` ran and the assertion would
    // be about happy-dom rather than about the registry. A `/api/media?path=…`
    // URL is what `originalUrl` actually returns here (`core/data/media.ts:280`)
    // and happy-dom never resolves a relative URL, so the test controls the
    // outcome — which is the whole point of the `createImage` seam.
    const pendingFirst = registry.decode('/api/media?path=gallery%2Fbroken.jpg')
    pending[0]?.reject()

    await expect(pendingFirst).resolves.toBe(false)
  })

  it('#5 the first settle wins: an error after a synchronous load is ignored', async () => {
    // The environment difference above, pinned rather than avoided. happy-dom
    // completes a data URI during `src = …`, so a later `error` must not turn a
    // resolved `true` into a `false` — `settle` guards on `done`, and without
    // that guard a double-settled promise would leak an in-flight slot forever.
    const registry = createOriginalRegistry({
      createImage: () => document.createElement('img'),
    })
    const pendingFirst = registry.decode('data:image/svg+xml,ok')

    await expect(pendingFirst).resolves.toBe(true)
    expect(registry.stats.settled).toBe(1)
    expect(registry.isDecoded('data:image/svg+xml,ok')).toBe(true)
  })

  it('a failed original is not retried: the failure is cached exactly like a success', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    pending[0]?.reject()
    await settle()

    close(h)
    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(1)
    expect(registry.stats.started).toBe(1)
    expect(h.hover.originalState.value).toBe('failed')
  })

  it('an Image constructor that throws resolves false instead of escaping', async () => {
    const registry = createOriginalRegistry({
      createImage: () => {
        throw new Error('no images here')
      },
    })

    await expect(registry.decode('data:image/svg+xml,x')).resolves.toBe(false)
    expect(registry.stats.inFlight).toBe(0)
  })
})

/* ── 6: re-entry ────────────────────────────────────────────────────────────── */

describe('useHoverPreview — re-entering', () => {
  it('#6 does not start a second load while one is in flight', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    close(h)
    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(1)
    expect(registry.stats.started).toBe(1)
    expect(registry.stats.inFlight).toBe(1)
  })

  it('a re-entry that is still hovered when the shared decode lands does swap in', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    close(h)
    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('ready')
  })

  it('re-entering a settled original never re-enters `loading` — no second decode', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    pending[0]?.resolve()
    await settle()
    close(h)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(1)
    expect(h.hover.originalState.value).toBe('ready')
  })
})

/* ── 7: the concurrency cap (J9) ────────────────────────────────────────────── */

describe('useHoverPreview — the 4-way concurrency cap (J9)', () => {
  it('#7 never exceeds 4 in-flight originals across a 20-tile sweep', async () => {
    const { registry, pending } = decodesUnderTest()
    const tiles: Harness[] = []
    for (let i = 0; i < 20; i += 1) tiles.push(harness(registry, photo(i)))

    for (const entering of tiles) {
      for (const other of tiles) if (other !== entering) close(other)
      open(entering)
      await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS + 10)
      expect(registry.stats.inFlight).toBeLessThanOrEqual(MAX_INFLIGHT_ORIGINALS)
    }

    expect(MAX_INFLIGHT_ORIGINALS).toBe(4)
    expect(registry.stats.peakInFlight).toBe(4)
    expect(registry.stats.inFlight).toBe(4)
    expect(pending).toHaveLength(4)
    expect(registry.stats.started).toBe(4)
    expect(registry.stats.dropped).toBe(16)
  })

  it('a request over the cap is DROPPED, not deferred: it fails fast and never swaps in', async () => {
    const { registry } = decodesUnderTest()
    const tiles: Harness[] = []
    for (let i = 0; i < 6; i += 1) tiles.push(harness(registry, photo(i)))
    for (const tile of tiles) open(tile)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()

    const sixth = tiles[5]
    if (sixth === undefined) throw new Error('expected six tiles')
    expect(registry.stats.dropped).toBe(2)
    expect(sixth.hover.originalState.value).toBe('failed')
    expect(sixth.hover.originalSrc.value).toBeUndefined()
  })

  it('a slot freed by a settle admits the next request — the cap is not a lifetime budget', async () => {
    const { registry, pending } = decodesUnderTest()
    const tiles: Harness[] = []
    for (let i = 0; i < 5; i += 1) tiles.push(harness(registry, photo(i)))
    for (const tile of tiles) open(tile)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(registry.stats.inFlight).toBe(4)

    pending[0]?.resolve()
    await settle()
    expect(registry.stats.inFlight).toBe(3)

    // The fifth tile's request was dropped, so re-hovering it starts fresh.
    const fifth = tiles[4]
    if (fifth === undefined) throw new Error('expected five tiles')
    close(fifth)
    open(fifth)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(5)
    expect(registry.stats.peakInFlight).toBe(4)
    expect(registry.stats.inFlight).toBe(4)
  })

  it('the cap is page-wide: five tiles share one four-slot budget', async () => {
    const { registry, pending } = decodesUnderTest()
    for (let i = 0; i < 5; i += 1) {
      const tile = harness(registry, photo(i))
      open(tile)
    }
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    expect(pending).toHaveLength(4)
    expect(registry.stats.peakInFlight).toBe(4)
  })

  it('settling twice releases two slots — the counter is not left high by a re-fire', async () => {
    const { registry, pending } = decodesUnderTest()
    for (let i = 0; i < 4; i += 1) open(harness(registry, photo(i)))
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)

    for (const entry of pending) {
      entry.resolve()
      entry.resolve()
    }
    await settle()

    expect(registry.stats.inFlight).toBe(0)
    expect(registry.stats.settled).toBe(4)
  })
})

/* ── 8: the touch gate ──────────────────────────────────────────────────────── */

describe('useHoverPreview — coarse pointers', () => {
  it('#8 installs no pointer listener at all when the hover gate fails', () => {
    setHoverCapable(false)
    const host = document.createElement('button')
    // Spied on the INSTANCE, not on `EventTarget.prototype`: happy-dom's element
    // classes do not inherit that method, so a prototype spy records nothing and
    // the assertion would pass vacuously in both directions.
    const spy = vi.spyOn(host, 'addEventListener')

    detachedHover(createOriginalRegistry()).setTile(host)

    const bound = spy.mock.calls.map((call) => call[0])
    expect(spy).not.toHaveBeenCalled()
    expect(bound).not.toContain('pointerenter')
    expect(bound).not.toContain('pointerleave')
  })

  it('#8 a pointerenter on a coarse pointer produces no load, however long it rests', async () => {
    setHoverCapable(false)
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(5000)

    expect(pending).toHaveLength(0)
    expect(registry.stats.started).toBe(0)
    expect(h.hover.originalState.value).toBe('idle')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })

  it('a fine pointer does get both listeners, on that button', () => {
    setHoverCapable(true)
    const host = document.createElement('button')
    const spy = vi.spyOn(host, 'addEventListener')

    detachedHover(createOriginalRegistry()).setTile(host)

    const bound = spy.mock.calls.map((call) => call[0])
    expect(bound).toEqual(expect.arrayContaining(['pointerenter', 'pointerleave']))
  })

  it('asks no media query but the hover gate, and reads no viewport dimension', () => {
    const queries: string[] = []
    const spy = vi.spyOn(window, 'matchMedia')
    spy.mockImplementation((query: string): MediaQueryList => {
      queries.push(query)
      const list = realMatchMedia(query)
      Object.defineProperty(list, 'matches', { value: true, configurable: true })
      return list
    })

    detachedHover(createOriginalRegistry()).setTile(document.createElement('button'))

    expect(queries).toEqual([HOVER_MEDIA_QUERY])
  })
})

/* ── 9: reduced motion ──────────────────────────────────────────────────────── */

describe('useHoverPreview — reduced motion', () => {
  it('#9 still waits out the dwell and still performs the swap', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS - 1)
    expect(pending).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('ready')
  })

  it('never queries prefers-reduced-motion: the fade duration is CSS, not JS', () => {
    const queries: string[] = []
    const spy = vi.spyOn(window, 'matchMedia')
    spy.mockImplementation((query: string): MediaQueryList => {
      queries.push(query)
      const list = realMatchMedia(query)
      Object.defineProperty(list, 'matches', { value: true, configurable: true })
      return list
    })

    const { registry } = decodesUnderTest()
    const h = harness(registry)
    open(h)

    expect(queries.filter((q) => q.includes('reduced-motion'))).toEqual([])
  })

  it('reduced motion changes the DURATION only — a stale completion is still discarded', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    close(h)
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('idle')
  })

  it('the stylesheet is the lever: J8 fades opacity only, and reduce drops the fade', () => {
    const sheet = galleryTileStyleSheet()

    expect(sheet).toMatch(/\.gv-original\s*\{[^}]*transition:\s*opacity 180ms[^}]*\}/)
    expect(sheet).not.toMatch(/\.gv-original\s*\{[^}]*transition:[^;}]*transform/)

    const reduced = sheet.slice(sheet.lastIndexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/\.gv-original\s*\{\s*transition:\s*none;\s*\}/)
    // The gate must neutralise the ANIMATION, never hide the content: a reduced
    // -motion reader still gets the original, just without the fade.
    expect(reduced).not.toMatch(/\.gv-original\s*\{[^}]*(display|visibility|opacity)\s*:/)
  })
})

/* ── 10: teardown ───────────────────────────────────────────────────────────── */

describe('useHoverPreview — unmount', () => {
  it('#10 clears the dwell timer: no decode starts after unmount', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(150)
    h.unmount()
    await vi.advanceTimersByTimeAsync(2000)

    expect(pending).toHaveLength(0)
    expect(registry.stats.started).toBe(0)
  })

  it('#10 aborts an in-flight load: a completion after unmount never reaches the tile', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)

    open(h)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(h.hover.originalState.value).toBe('loading')

    h.unmount()
    pending[0]?.resolve()
    await settle()

    expect(h.hover.originalState.value).toBe('loading')
    expect(h.hover.originalSrc.value).toBeUndefined()
  })

  it('#10 detaches the pointer listeners', async () => {
    const { registry, pending } = decodesUnderTest()
    const h = harness(registry)
    const host = h.host

    h.unmount()
    host.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(2000)

    expect(pending).toHaveLength(0)
  })
})

/* ── the video layer ────────────────────────────────────────────────────────── */

describe('useHoverPreview — video hover', () => {
  it('mounts the video only after the dwell, and never for a photo tile', async () => {
    const { registry } = decodesUnderTest()
    const movie = harness(registry, video)

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS - 1)
    expect(movie.hover.videoActive.value).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(movie.hover.videoActive.value).toBe(true)

    const still = harness(registry, photo(1))
    open(still)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(still.hover.videoActive.value).toBe(false)
  })

  it('is muted, loops, points at the original, and never writes volume', async () => {
    const { registry } = decodesUnderTest()
    const movie = harness(registry, video)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()

    const element = document.querySelector('video')
    if (element === null) throw new Error('expected a mounted video')
    expect(element.muted).toBe(true)
    expect(element.loop).toBe(true)
    expect(element.getAttribute('src')).toBe(originalUrl(video))
    // Volume is never assigned: `muted` is what silences output, and writing
    // `volume` would be a second, conflicting way to say the same thing.
    expect(element.volume).toBe(1)
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('swallows a rejected play() promise instead of leaking it', async () => {
    const { registry } = decodesUnderTest()
    const movie = harness(registry, video)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('NotAllowedError'))

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()

    expect(movie.hover.videoActive.value).toBe(true)
  })

  it('never decodes an original for a video tile — video work sits outside the cap', async () => {
    const { registry, pending } = decodesUnderTest()
    const movie = harness(registry, video)

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS + 500)

    expect(pending).toHaveLength(0)
    expect(registry.stats.started).toBe(0)
    expect(movie.hover.originalState.value).toBe('idle')
  })

  it('leaving pauses, rewinds to 0 and unmounts so the poster shows again', async () => {
    const { registry } = decodesUnderTest()
    const movie = harness(registry, video)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLVideoElement) {
      this.dataset.paused = 'true'
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()
    const element = document.querySelector('video') as HTMLVideoElement | null
    if (element === null) throw new Error('expected a mounted video')
    element.currentTime = 4

    close(movie)
    await settle()

    expect(pause).toHaveBeenCalled()
    expect(element.dataset.paused).toBe('true')
    expect(element.currentTime).toBe(0)
    expect(movie.hover.videoActive.value).toBe(false)
    expect(document.querySelector('video')).toBeNull()
  })

  it('unmounting a hovered video pauses and rewinds it too', async () => {
    const { registry } = decodesUnderTest()
    const movie = harness(registry, video)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLVideoElement) {
      this.dataset.paused = 'true'
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()

    open(movie)
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()
    const element = document.querySelector('video') as HTMLVideoElement | null
    if (element === null) throw new Error('expected a mounted video')

    movie.unmount()
    await settle()

    expect(pause).toHaveBeenCalled()
    expect(element.dataset.paused).toBe('true')
  })
})

/* ── the tile's own markup ──────────────────────────────────────────────────── */

describe('GalleryTile — the layers it renders', () => {
  const placement = { index: 0, column: 0, x: 0, y: 0, width: 200, height: 300 }

  function mountTile(file: GalleryFile): VueWrapper {
    const wrapper = mount(GalleryTile, {
      attachTo: document.body,
      props: { item: file, placement, fit: 'cover', priority: false, categories: {} },
    })
    mounted.push(wrapper)
    return wrapper
  }

  async function hoverTile(wrapper: VueWrapper, pending: Pending[]): Promise<void> {
    wrapper.get('.gv-tile').element.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    await settle()
    pending[0]?.resolve()
    await settle()
  }

  it('keeps the preview permanently mounted and never swaps its src', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(photo(0))
    const before = wrapper.get('.gv-img').attributes('src')

    await hoverTile(wrapper, pending)

    expect(before).toBe(previewUrl(photo(0)))
    expect(wrapper.findAll('.gv-img')).toHaveLength(1)
    expect(wrapper.get('.gv-img').attributes('src')).toBe(before)
  })

  it('mounts the original inside .gv-media with no wrapper between the layers', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(photo(0))

    await hoverTile(wrapper, pending)

    // `.gv-meta` is NOT in this list any more (2026-11-09): the caption is a
    // SIBLING of the picture button, because its chips are `<button>`s and a
    // button may not be a descendant of a button. What this row still pins is the
    // thing it was written for — the hover layers sit DIRECTLY in the media box,
    // with no wrapper to re-order them or to break `inset: 0`.
    const layers = Array.from(wrapper.get('.gv-media').element.children).map((child) => child.className)
    expect(layers).toEqual(['gv-img', 'gv-original'])
    expect(wrapper.get('.gv-media').element.closest('button.gv-tile__hit')).not.toBeNull()
  })

  it('publishes data-state, which is the hook the browser counts decodes with', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(photo(0))

    wrapper.get('.gv-tile').element.dispatchEvent(new Event('pointerenter'))
    await vi.advanceTimersByTimeAsync(HOVER_DWELL_MS)
    expect(wrapper.get('.gv-original').attributes('data-state')).toBe('loading')

    pending[0]?.resolve()
    await settle()
    expect(wrapper.get('.gv-original').attributes('data-state')).toBe('ready')
  })

  it('crops the original with the same rule that crops the preview', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(photo(0))

    await hoverTile(wrapper, pending)

    const previewStyle = wrapper.get('.gv-img').attributes('style') ?? ''
    const originalStyle = wrapper.get('.gv-original').attributes('style') ?? ''
    expect(previewStyle).toContain('object-fit: cover')
    expect(originalStyle).toContain('object-fit: cover')
    expect(originalStyle).toContain('object-position: top')
  })

  it('leaves the badge, the chips, the role and the placement transform untouched', () => {
    stubGlobalImages()
    const wrapper = mountTile(photo(0))

    // A photo tile carries no badge — the badge is `isVideo`, unchanged by todo 10.
    expect(wrapper.find('.gv-badge').exists()).toBe(false)
    expect(wrapper.find('.gv-chip').exists()).toBe(true)
    expect(wrapper.get('.gv-tile').attributes('data-path')).toBe(photo(0).path)
    expect(wrapper.get('.gv-tile').attributes('role')).toBe('listitem')
    // The placement stays in the custom properties, never in an inline transform.
    const style = wrapper.get('.gv-tile').attributes('style') ?? ''
    expect(style).toContain('--gv-x')
    expect(style).not.toContain('transform')
  })

  it('mounts the original layer before anything has loaded, with no src and no request', () => {
    stubGlobalImages()
    const wrapper = mountTile(photo(0))
    const layer = wrapper.get('.gv-original')

    expect(layer.attributes('src')).toBeUndefined()
    expect(layer.attributes('data-state')).toBe('idle')
    expect(layer.attributes('aria-hidden')).toBe('true')
    expect(layer.attributes('alt')).toBe('')
  })

  it('renders a video tile with its badge and mounts the video on hover', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(video)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()

    expect(wrapper.find('.gv-badge').exists()).toBe(true)
    expect(wrapper.findAll('video')).toHaveLength(0)

    await hoverTile(wrapper, pending)

    const element = wrapper.get('video')
    expect(element.attributes('muted')).toBeDefined()
    expect(element.attributes('preload')).toBe('none')
    expect(element.attributes('src')).toBe(originalUrl(video))
    // A video tile never decodes an original, so the cap is untouched by it.
    expect(pending).toHaveLength(0)
  })

  it('a video tile keeps its original layer mounted but permanently inert', async () => {
    const pending = stubGlobalImages()
    const wrapper = mountTile(video)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()

    await hoverTile(wrapper, pending)

    // The layer is ALWAYS mounted — that is semantic 4 — but on a video tile it
    // never receives a src and never leaves `idle`, because the `<video>` is the
    // hover layer and the cap is not spent on it.
    const layers = Array.from(wrapper.get('.gv-media').element.children).map((child) => child.className)
    expect(layers).toEqual(['gv-img', 'gv-original', 'gv-video', 'gv-badge'])
    expect(wrapper.get('.gv-original').attributes('data-state')).toBe('idle')
    expect(wrapper.get('.gv-original').attributes('src')).toBeUndefined()
    expect(wrapper.findAll('video')).toHaveLength(1)
  })
})

/**
 * The tile's stylesheet as TEXT.
 *
 * `node:fs`, not `?raw`: this build's `vitest.config.ts` does NOT enable
 * `css: true`, and Vite's CSS plugin intercepts `?raw` on a stylesheet — the same
 * receipt `MediaVaultFonts` / `MediaVaultCorners` / `GalleryPortTokensAndBackground`
 * already record. `@types/node` IS installed here, so `vue-tsc` is fine with it.
 */
function galleryTileStyleSheet(): string {
  const source = readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'GalleryTile.vue'),
    'utf8',
  )
  return source.slice(source.indexOf('<style'))
}
