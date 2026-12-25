import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Lightbox, { type LightboxFile } from '../components/Lightbox.vue'
import LightboxManga from '../components/LightboxManga.vue'

/* ───── CSS source contract (happy-dom не инжектит <style> из SFC — см. notepad wave-e T4) ───── */
const SFC_PATH = join(process.cwd(), 'src/components/Lightbox.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** One declaration out of a `cssBlock()` body, or `null` when it is absent. */
function declarationOf(block: string, prop: string): string | null {
  const hit = block
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.split(':')[0]?.trim() === prop)
  return hit === undefined ? null : hit.slice(hit.indexOf(':') + 1).trim()
}

/* ───── Minimal mock data ───── */
const mockFiles = [
  { id: '1', path: '/test/img1.png', name: 'img1.png', type: 'image', tags: 'tag1,tag2' },
  { id: '2', path: '/test/img2.png', name: 'img2.png', type: 'image', tags: 'tag3' },
  { id: '3', path: '/test/img3.png', name: 'img3.png', type: 'video', tags: '' },
]

/* ───── Phosphor icon stubs (exact names from template) ───── */
const iconStubs = {
  PhX: true,
  PhXCircle: true,
  PhCaretLeft: true,
  PhCaretRight: true,
  PhDownload: true,
  PhMagnifyingGlassPlus: true,
  PhMinus: true,
  PhPlus: true,
  PhRectangle: true,
  PhArrowSquareOut: true,
  PhSpeakerSimpleHigh: true,
  PhCornersIn: true,
  PhCornersOut: true,
  PhPause: true,
  PhPlay: true,
}

function mountLb(props: Record<string, unknown> = {}): VueWrapper {
  return mount(Lightbox, {
    props: {
      isOpen: true,
      currentIndex: 0,
      data: mockFiles,
      ...props,
    },
    global: {
      stubs: {
        // Stub Teleport so its children render inline (findable via wrapper.find)
        Teleport: { template: '<slot />', props: ['to'] },
        ...iconStubs,
      },
    },
  })
}

// Real Teleport (no stub): content lands in document.body, patched in place on
// re-render — matches production. Stubbing Teleport in an SFC causes VTU to
// remount the teleported subtree on ANY re-render, wiping inline styles.
function mountLbReal(props: Record<string, unknown> = {}): VueWrapper {
  return mount(Lightbox, {
    props: {
      isOpen: true,
      currentIndex: 0,
      data: mockFiles,
      ...props,
    },
    global: {
      stubs: { ...iconStubs },
    },
  })
}

function boxSize(): { w: number; h: number } {
  const el = document.body.querySelector('.lightbox-content') as HTMLElement | null
  return { w: el ? parseFloat(el.style.width) : NaN, h: el ? parseFloat(el.style.height) : NaN }
}

/* ───── Globals needed for happy-dom ───── */

/** Viewport size reported by the ResizeObserver mock (happy-dom has no layout). */
let viewportSize = { width: 1280, height: 800 }
/** Callbacks of every live ResizeObserverMock — lets tests fire manual "resize". */
const roCallbacks: ResizeObserverCallback[] = []

class ResizeObserverMock {
  private readonly callback: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb
    roCallbacks.push(cb)
  }
  observe(): void {
    // Deliver the initial entry synchronously — mirrors the real RO contract
    // (first observation) and gives happy-dom deterministic viewport sizes.
    this.fire()
  }
  unobserve(): void {}
  disconnect(): void {
    const i = roCallbacks.indexOf(this.callback)
    if (i >= 0) roCallbacks.splice(i, 1)
  }
  fire(): void {
    this.callback(
      [{ contentRect: { width: viewportSize.width, height: viewportSize.height } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    )
  }
}

/** Simulate a viewport resize: update the reported size and notify observers. */
function setViewportSize(width: number, height: number): void {
  viewportSize = { width, height }
  for (const cb of [...roCallbacks]) {
    cb(
      [{ contentRect: { width, height } } as ResizeObserverEntry],
      null as unknown as ResizeObserver,
    )
  }
}

/** Stub window.matchMedia to control the 768px breakpoint. */
function stubMatchMedia(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const listeners: Array<(e: MediaQueryListEvent) => void> = []
    const mql = {
      matches,
      media: query,
      onchange: null,
      addEventListener: (_t: string, cb: (e: MediaQueryListEvent) => void): void => { listeners.push(cb) },
      removeEventListener: (_t: string, cb: (e: MediaQueryListEvent) => void): void => {
        const i = listeners.indexOf(cb)
        if (i >= 0) listeners.splice(i, 1)
      },
      addListener: (cb: (e: MediaQueryListEvent) => void): void => { listeners.push(cb) },
      removeListener: (cb: (e: MediaQueryListEvent) => void): void => {
        const i = listeners.indexOf(cb)
        if (i >= 0) listeners.splice(i, 1)
      },
    }
    return mql as unknown as MediaQueryList
  })
}

/**
 * ── FULLSCREEN IS THE PRECONDITION OF THE KEYBOARD MAP (2026-11-22) ─────────
 * Owner: «Клавиатура — окей, добавим, но только в полноэкранном режиме». Every
 * navigation assertion in this file therefore runs inside the fullscreen viewer,
 * which in a real browser is `document.fullscreenElement !== null`. happy-dom
 * has neither `requestFullscreen` nor a fullscreen stack, so the property is
 * defined here and `fullscreenchange` is dispatched, which is EXACTLY the path
 * `Lightbox.vue` reads the state through (`onDocumentFullscreenChange`).
 * `setFullscreen(false)` is the gate's own switch — see the block at the foot of
 * this file.
 */
let fakeFullscreenEl: Element | null = null

function setFullscreen(on: boolean): void {
  fakeFullscreenEl = on ? document.body : null
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => fakeFullscreenEl,
  })
  document.dispatchEvent(new Event('fullscreenchange'))
}

beforeEach(() => {
  // The admin gate is no longer read from `window.CONFIG` (nothing writes it any
  // more — see `shared/perms.ts::shellIsAdmin`): these suites mount no shell
  // element, so the role is `unknown` and the admin-only tag controls stay
  // hidden, exactly as `isAdmin: false` used to force. The gate itself is pinned
  // in `LightboxAdminGate.test.ts`.
  viewportSize = { width: 1280, height: 800 }
  roCallbacks.length = 0
  ;(globalThis as any).ResizeObserver = ResizeObserverMock

  vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
  setFullscreen(true)
})

afterEach(() => {
  setFullscreen(false)
  vi.restoreAllMocks()
})

/* ═══════════════════════════════════════════════ */
describe('Lightbox.vue', () => {
  /* ─── Mounting ─── */
  describe('mounting', () => {
    it('renders overlay when isOpen is true', () => {
      const wrapper = mountLb({ isOpen: true })
      expect(wrapper.find('.shared-lightbox').exists()).toBe(true)
      wrapper.unmount()
    })

    it('does not render overlay when isOpen is false', () => {
      const wrapper = mountLb({ isOpen: false })
      expect(wrapper.find('.shared-lightbox').exists()).toBe(false)
      wrapper.unmount()
    })

    it('shows current file name in header when tagPanel is true', () => {
      const wrapper = mountLb({ tagPanel: true })
      const metadata = wrapper.find('.lb-metadata')
      expect(metadata.exists()).toBe(true)
      expect(metadata.text()).toContain('img1.png')
      wrapper.unmount()
    })

    it('renders position text showing 1-based index', () => {
      const wrapper = mountLb()
      const pos = wrapper.find('.lb-pos')
      expect(pos.exists()).toBe(true)
      expect(pos.text()).toBe('1 / 3')
      wrapper.unmount()
    })
  })

  /* ─── Navigation ─── */
  describe('navigation', () => {
    it('emits update:currentIndex on next via arrow click', async () => {
      const wrapper = mountLb({ arrowNav: true })
      const nextBtn = wrapper.find('.lb-arrow.right')
      await nextBtn.trigger('click')
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(1)
      wrapper.unmount()
    })

    it('emits update:currentIndex on prev via arrow click', async () => {
      const wrapper = mountLb({ arrowNav: true, currentIndex: 1 })
      const prevBtn = wrapper.find('.lb-arrow.left')
      await prevBtn.trigger('click')
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(0)
      wrapper.unmount()
    })

    it('does not go below index 0 on prev', async () => {
      const wrapper = mountLb({ currentIndex: 0, arrowNav: true })
      const prevBtn = wrapper.find('.lb-arrow.left')
      await prevBtn.trigger('click')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })

    it('does not go above data.length - 1 on next', async () => {
      const wrapper = mountLb({ currentIndex: 2, arrowNav: true })
      const nextBtn = wrapper.find('.lb-arrow.right')
      await nextBtn.trigger('click')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })
  })

  /* ─── Tags ─── */
  describe('tags', () => {
    it('renders tag chips from current file', () => {
      const wrapper = mountLb({ tagPanel: true, currentIndex: 0 })
      const chips = wrapper.findAll('.tag-chip')
      const tagTexts = chips.map(c => c.text())
      expect(tagTexts).toContain('tag1')
      expect(tagTexts).toContain('tag2')
      wrapper.unmount()
    })

    it('shows "No tags" when file has empty tags', () => {
      const wrapper = mountLb({ tagPanel: true, currentIndex: 2 })
      expect(wrapper.find('.lb-meta-text').text()).toBe('No tags')
      wrapper.unmount()
    })
  })

  /* ─── Close behavior ─── */
  describe('close', () => {
    it('close button triggers doClose', async () => {
      const wrapper = mountLb()
      const closeBtn = wrapper.find('.lightbox-close')
      expect(closeBtn.exists()).toBe(true)
      await closeBtn.trigger('click')
      await new Promise(r => setTimeout(r, 250))
      expect(wrapper.emitted('close')).toBeTruthy()
      wrapper.unmount()
    })
  })

  /* ─── Shimmer gate (lb-loaded class on .lb-img-wrap) ─── */
  describe('shimmer gate', () => {
    it('adds lb-loaded to .lb-img-wrap after img load event', async () => {
      const wrapper = mountLb()
      const wrap = wrapper.find('.lb-img-wrap')
      const img = wrap.find('img')
      expect(img.exists()).toBe(true)
      await img.trigger('load')
      await nextTick()
      expect(wrap.classes()).toContain('lb-loaded')
      wrapper.unmount()
    })

    it('does not add lb-loaded before img load event', () => {
      const wrapper = mountLb()
      expect(wrapper.find('.lb-img-wrap').classes()).not.toContain('lb-loaded')
      wrapper.unmount()
    })

    it('does not add lb-loaded on img error event', async () => {
      const wrapper = mountLb()
      const wrap = wrapper.find('.lb-img-wrap')
      await wrap.find('img').trigger('error')
      await nextTick()
      expect(wrap.classes()).not.toContain('lb-loaded')
      wrapper.unmount()
    })

    it('.lb-img-wrap.lb-loaded has background:transparent, base rule keeps the rgba pre-load bg', () => {
      // Source contract: happy-dom doesn't inject the SFC <style>, so assert the CSS in the source.
      const loaded = cssBlock('.lb-img-wrap.lb-loaded')
      expect(loaded).toMatch(/background:\s*transparent/)
      const base = cssBlock('.lb-img-wrap')
      expect(base).toContain('background:rgba(255,255,255,0.04)')
    })
  })

  /* ─── Волна C: glow-фон области медиа, пока контент не загружен (lb-loading) ─── */
  describe('lb-loading glow (wave C)', () => {
    it('.lightbox-media.lb-loading uses --accent-glow (CSS source contract)', () => {
      const rule = cssBlock('.lightbox-media.lb-loading')
      expect(rule).toContain('--accent-glow')
      expect(rule).toMatch(/box-shadow:/)
    })

    it('adds lb-loading to .lightbox-media while media is not loaded, removes after load', async () => {
      document.body.innerHTML = ''
      // mountLbReal: реальный Teleport → img.isConnected=true, иначе onMediaLoad
      // не вызывается (retry-ветка onImgLoad требует подключённого элемента)
      const wrapper = mountLbReal()
      const media = document.body.querySelector('.lightbox-media')
      expect(media!.classList.contains('lb-loading')).toBe(true)
      media!.querySelector('img')!.dispatchEvent(new Event('load'))
      await nextTick()
      expect(document.body.querySelector('.lightbox-media')!.classList.contains('lb-loading')).toBe(false)
      wrapper.unmount()
    })

    it('does NOT add lb-loading in manga mode (manga glows via its own .manga-area:has(.manga-loading))', async () => {
      let autoFireImages = true
      class MockImage {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        private _src = ''
        get src(): string { return this._src }
        set src(value: string) { this._src = value; if (autoFireImages) this.onload?.() }
      }
      vi.stubGlobal('Image', MockImage)
      try {
        const wrapper = mountLb({
          data: [{ id: 'm1', path: '/test/m1.png', name: 'm1.png', type: 'image', _pageUrls: ['/test/p1.png', '/test/p2.png'] }],
        })
        await nextTick()
        expect(wrapper.find('.lightbox-media').classes()).not.toContain('lb-loading')
        wrapper.unmount()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  /* ─── Aspect pre-size (no 16:9 box before load) ─── */
  describe('aspect pre-size', () => {
    beforeEach(() => {
      document.body.innerHTML = ''
    })

    it('default-mode file with width/height sizes the box immediately (ratio ~2:3)', async () => {
      // Taller viewport so the PAD factor is not capped by maxH (ratio stays exact)
      viewportSize = { width: 1280, height: 2000 }
      const wrapper = mountLbReal({
        data: [{ id: '1', path: '/test/img1.png', name: 'img1.png', type: 'image', width: 800, height: 1200 }],
      })
      await nextTick()
      const { w, h } = boxSize()
      expect(w).toBeGreaterThan(0)
      expect(h).toBeGreaterThan(0)
      expect(w / h).toBeCloseTo(2 / 3, 2)
      wrapper.unmount()
    })

    it('ultra-tall file (1:19) uses width-fit + scroll layout (lb-tall, full stage width)', async () => {
      // Repro: 1280x24272 JPEG decoded fine but height-fit rendered an
      // unreadable ~38px strip (before the gutter floor: 0x0). Past the
      // TALL_FIT_RATIO the box sizes to the stage width and the media area
      // scrolls (see .lb-tall rules) instead of height-fitting.
      const wrapper = mountLbReal({
        tagPanel: true,
        data: [{ id: '1', path: '/test/tall.png', name: 'tall.png', type: 'image', width: 1280, height: 24272 }],
      })
      await nextTick()
      const { w, h } = boxSize()
      expect(h).toBeCloseTo(viewportSize.height * 0.9, 1)
      // Box fills the stage width (clamped to 95vw by the tall branch)…
      expect(w).toBeCloseTo(viewportSize.width * 0.95, 0)
      // …and the tall layout class drives the scroll CSS (happy-dom has no
      // layout, so scrollHeight/clientHeight are asserted live in Playwright).
      // Second tick: tallFit flips inside sizeLb, the class lands one render later.
      await nextTick()
      const content = document.body.querySelector('.lightbox-content')
      expect(content?.classList.contains('lb-tall')).toBe(true)
      wrapper.unmount()
    })

    it('tall threshold: ratio exactly 3 stays height-fit, just above switches to lb-tall', async () => {
      const tall = mountLbReal({
        tagPanel: true,
        data: [{ id: '1', path: '/test/edge.png', name: 'edge.png', type: 'image', width: 400, height: 1200 }],
      })
      await nextTick()
      // h/w == 3 → NOT tall: classic height-fit box, no lb-tall class.
      let box = boxSize()
      expect(box.w).toBeCloseTo(240 * 1.28 + 320, 0)
      expect(box.h).toBeCloseTo(viewportSize.height * 0.9, 1)
      expect(document.body.querySelector('.lightbox-content')?.classList.contains('lb-tall')).toBe(false)
      tall.unmount()

      document.body.innerHTML = ''
      const taller = mountLbReal({
        tagPanel: true,
        data: [{ id: '1', path: '/test/edge2.png', name: 'edge2.png', type: 'image', width: 400, height: 1240 }],
      })
      await nextTick()
      // h/w == 3.1 → tall: stage-width box + lb-tall class (extra tick, see above).
      box = boxSize()
      expect(box.w).toBeCloseTo(viewportSize.width * 0.95, 0)
      expect(box.h).toBeCloseTo(viewportSize.height * 0.9, 1)
      await nextTick()
      expect(document.body.querySelector('.lightbox-content')?.classList.contains('lb-tall')).toBe(true)
      taller.unmount()
    })

    it('lb-tall scroll CSS contract: stage scrolls, image width-fits (sizeLb tallFit depends on it)', () => {
      const media = cssBlock('.shared-lightbox .lightbox-content.lb-tall .lightbox-media')
      expect(media).toContain('overflow-y:auto')
      const img = cssBlock('.shared-lightbox .lightbox-content.lb-tall .zoom-canvas .zoom-fit')
      expect(img).toContain('width:100%')
      expect(img).toContain('max-height:none')
    })

    it('ultra-wide panorama (19:1) keeps the height-fit strip behavior (floor is a no-op)', async () => {
      const wrapper = mountLbReal({
        tagPanel: true,
        data: [{ id: '1', path: '/test/pano.png', name: 'pano.png', type: 'image', width: 1900, height: 100 }],
      })
      await nextTick()
      const { w, h } = boxSize()
      // Unchanged panorama treatment: width-clamped, thin height-fit strip.
      expect(w).toBeCloseTo(1216 * 1.28 + 320, 0)
      expect(h).toBeCloseTo(64 * 1.28, 1)
      wrapper.unmount()
    })

    it('zoom-canvas gutter contract: horizontal padding stays viewport-relative (sizeLb floor depends on it)', () => {
      // The sizeLb ultra-tall floor assumes 4vw gutters on each side (8vw
      // total). If this padding ever changes, the floor math must follow.
      expect(cssBlock('.zoom-canvas')).toContain('4vw')
    })

    it('manga file sizes box to spread aspect (sum widths / max height, ratio ~10:7)', async () => {
      viewportSize = { width: 1280, height: 2000 }
      const wrapper = mountLbReal({
        data: [{
          id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
          _pageUrls: ['/test/p1.png', '/test/p2.png'],
          _pageSizes: [{ width: 500, height: 700 }, { width: 500, height: 700 }],
        }],
      })
      await nextTick()
      const { w, h } = boxSize()
      expect(w).toBeGreaterThan(0)
      expect(h).toBeGreaterThan(0)
      expect(w / h).toBeCloseTo(10 / 7, 2)
      wrapper.unmount()
    })

    it('manga file without page sizes falls back to initSizeBox (95vw x 90vh), no crash', async () => {
      const wrapper = mountLbReal({
        data: [{
          id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
          _pageUrls: ['/test/p1.png', '/test/p2.png'],
        }],
      })
      await nextTick()
      const { w, h } = boxSize()
      expect(w).toBeCloseTo(viewportSize.width * 0.95, 1)
      expect(h).toBeCloseTo(viewportSize.height * 0.9, 1)
      wrapper.unmount()
    })

    it('re-sizes when page sizes arrive after open (async gallery fetch)', async () => {
      viewportSize = { width: 1280, height: 2000 }
      const file = reactive<LightboxFile>({
        id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
        _pageUrls: ['/test/p1.png', '/test/p2.png'],
      })
      const wrapper = mountLbReal({ data: [file] })
      await nextTick()
      const before = boxSize()
      expect(before.h).toBeCloseTo(viewportSize.height * 0.9, 1)
      file._pageSizes = [{ width: 500, height: 700 }, { width: 500, height: 700 }]
      await nextTick()
      const after = boxSize()
      expect(after.w).toBeGreaterThan(0)
      expect(after.h).toBeGreaterThan(0)
      expect(after.w / after.h).toBeCloseTo(10 / 7, 2)
      wrapper.unmount()
    })

    /* Волна F1: размер бокса реактивен к viewport (ResizeObserver) */
    it('re-sizes the box when the viewport RO reports a new size (reactive width)', async () => {
      const wrapper = mountLbReal({
        data: [{
          id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
          _pageUrls: ['/test/p1.png', '/test/p2.png'],
        }],
      })
      await nextTick()
      const before = boxSize()
      expect(before.w).toBeCloseTo(viewportSize.width * 0.95, 1)

      setViewportSize(640, 400)
      await nextTick()
      const after = boxSize()
      expect(after.w).toBeCloseTo(640 * 0.95, 1)
      expect(after.h).toBeCloseTo(400 * 0.9, 1)
      wrapper.unmount()
    })

    /* Волна F1: breakpoint 768 через matchMedia (isDesktop, multiItems) */
    it('768px breakpoint: isDesktop/multiItems follow matchMedia', async () => {
      stubMatchMedia(true)
      const mobile = mountLb({ data: mockFiles, currentIndex: 0 })
      await nextTick()
      expect((mobile.vm as any).isDesktop).toBe(false)
      expect((mobile.vm as any).multiItems).toHaveLength(1)
      mobile.unmount()

      stubMatchMedia(false)
      const desktop = mountLb({ data: mockFiles, currentIndex: 0 })
      await nextTick()
      expect((desktop.vm as any).isDesktop).toBe(true)
      desktop.unmount()
    })
  })

  /* ─── Resize keeps spread aspect (Б3a: onResize → applyPreSize in manga) ─── */
  describe('resize keeps spread aspect', () => {
    beforeEach(() => {
      document.body.innerHTML = ''
    })

    it('manga + resize keeps the spread aspect, does NOT collapse to a single photo', async () => {
      viewportSize = { width: 1280, height: 2000 }
      const wrapper = mountLbReal({
        data: [{
          id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
          _pageUrls: ['/test/p1.png', '/test/p2.png'],
          _pageSizes: [{ width: 500, height: 700 }, { width: 500, height: 700 }],
        }],
      })
      await nextTick()
      const before = boxSize()
      expect(before.w / before.h).toBeCloseTo(10 / 7, 2)
      // Give the first .manga-page img natural dimensions: the OLD sizeAuto
      // branch read it and collapsed the box to ONE photo (5:7).
      const img = document.body.querySelector('.manga-page') as HTMLImageElement | null
      expect(img).toBeTruthy()
      Object.defineProperty(img!, 'naturalWidth', { value: 500, configurable: true })
      Object.defineProperty(img!, 'naturalHeight', { value: 700, configurable: true })
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 0 })
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      const after = boxSize()
      expect(after.w).toBeGreaterThan(0)
      expect(after.h).toBeGreaterThan(0)
      expect(after.w / after.h).toBeCloseTo(10 / 7, 2)
      wrapper.unmount()
    })

    it('default mode + resize still re-sizes from the image (sizeAuto branch unchanged)', async () => {
      viewportSize = { width: 1280, height: 2000 }
      const wrapper = mountLbReal({
        data: [{ id: '1', path: '/test/img1.png', name: 'img1.png', type: 'image' }],
      })
      await nextTick()
      const img = document.body.querySelector('.lightbox-media img') as HTMLImageElement | null
      expect(img).toBeTruthy()
      Object.defineProperty(img!, 'naturalWidth', { value: 800, configurable: true })
      Object.defineProperty(img!, 'naturalHeight', { value: 1200, configurable: true })
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 0 })
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      const { w, h } = boxSize()
      expect(w).toBeGreaterThan(0)
      expect(h).toBeGreaterThan(0)
      expect(w / h).toBeCloseTo(2 / 3, 2)
      wrapper.unmount()
    })
  })

  /* ─── Zoom keeps spread aspect: onMediaLoad must NOT collapse the manga
         spread box to a single photo when the zoom overlay imgs fire load ─── */
  describe('zoom keeps spread aspect', () => {
    beforeEach(() => {
      document.body.innerHTML = ''
    })

    it('manga spread keeps 10:7 aspect when entering zoom (overlay img load does not collapse the box)', async () => {
      viewportSize = { width: 1280, height: 2000 }
      const wrapper = mountLbReal({
        data: [{
          id: '1', path: '/test/manga.png', name: 'manga.png', type: 'image',
          _pageUrls: ['/test/p1.png', '/test/p2.png'],
          _pageSizes: [{ width: 500, height: 700 }, { width: 500, height: 700 }],
        }],
      })
      await nextTick()
      const before = boxSize()
      expect(before.w).toBeGreaterThan(0)
      expect(before.h).toBeGreaterThan(0)
      expect(before.w / before.h).toBeCloseTo(10 / 7, 2)

      // Enter zoom: the overlay imgs mount and fire load with a SINGLE page's
      // natural size — without the onMediaLoad guard this collapses the box
      // to one photo (5:7).
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
      await nextTick()
      expect(document.body.querySelector('.zoom-overlay')).toBeTruthy()
      const overlayImgs = document.body.querySelectorAll('.zoom-overlay-img')
      expect(overlayImgs.length).toBe(2)
      for (const img of overlayImgs) {
        Object.defineProperty(img, 'naturalWidth', { value: 500, configurable: true })
        Object.defineProperty(img, 'naturalHeight', { value: 700, configurable: true })
        img.dispatchEvent(new Event('load'))
      }
      await nextTick()
      const after = boxSize()
      expect(after.w).toBeGreaterThan(0)
      expect(after.h).toBeGreaterThan(0)
      expect(after.w / after.h).toBeCloseTo(10 / 7, 2)
      wrapper.unmount()
    })
  })

  /* ─── Manga PgUp/PgDn → FILE change; ←/→ → SPREAD change (Б3c wave-g) ─── */
  describe('manga pgup/pgdn file change, arrows spread nav', () => {
    // One file with 4 pages → 2 spreads (p1+p2, p3+p4) — arrows move the spread.
    const mangaFiles = [
      { id: 'm1', path: '/test/m1.png', name: 'm1.png', type: 'image', _pageUrls: ['/test/m1p1.png', '/test/m1p2.png', '/test/m1p3.png', '/test/m1p4.png'] },
      { id: 'm2', path: '/test/m2.png', name: 'm2.png', type: 'image', _pageUrls: ['/test/m2p1.png', '/test/m2p2.png'] },
    ]
    // happy-dom's Image never fires load → autoFire on src assignment so the
    // async prevSpread/nextSpread complete (pattern from LightboxManga.test.ts).
    let autoFireImages: boolean
    class MockImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src(): string { return this._src }
      set src(value: string) { this._src = value; if (autoFireImages) this.onload?.() }
    }
    beforeEach(() => {
      autoFireImages = true
      vi.stubGlobal('Image', MockImage)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    const manga = (wrapper: VueWrapper) => wrapper.findComponent(LightboxManga)
    // Волна D: счётчик разворота переехал в тулбар — positionText показывает диапазон {start}-{end} / {n}
    const counter = (wrapper: VueWrapper) => wrapper.find('.lightbox-toolbar .lb-pos').text()
    // spread nav is async (preloadSpread → allSettled → goToSpread → flush)
    const flushNav = async () => { await new Promise(r => setTimeout(r, 0)); await nextTick() }

    it('manga, PgUp → file change (update:currentIndex decremented), prevSpread NOT called', async () => {
      const wrapper = mountLb({ data: mangaFiles, currentIndex: 1 })
      await nextTick()
      expect(counter(wrapper)).toBe('1-2 / 2')
      const prevSpy = vi.spyOn(manga(wrapper).vm as any, 'prevSpread')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', cancelable: true }))
      await nextTick()
      expect(prevSpy).not.toHaveBeenCalled()
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(0)
      wrapper.unmount()
    })

    it('manga, PgDn → file change (update:currentIndex incremented), nextSpread NOT called', async () => {
      const wrapper = mountLb({ data: mangaFiles, currentIndex: 0 })
      await nextTick()
      const nextSpy = vi.spyOn(manga(wrapper).vm as any, 'nextSpread')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true }))
      await nextTick()
      expect(nextSpy).not.toHaveBeenCalled()
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(1)
      wrapper.unmount()
    })

    it('manga, ArrowRight → nextSpread: counter "3-4 / 4", NO file change', async () => {
      const wrapper = mountLb({ data: mangaFiles, currentIndex: 0 })
      await nextTick()
      expect(counter(wrapper)).toBe('1-2 / 4')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushNav()
      expect(counter(wrapper)).toBe('3-4 / 4')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })

    it('manga, ArrowLeft → prevSpread: counter back to "1-2 / 4", NO file change', async () => {
      // mountLbReal: stub-Teleport remount сбросил бы currentSpread манги на re-render,
      // ArrowLeft упёрся бы в границу и positionText не вернулся бы к "1-2 / 4"
      const wrapper = mountLbReal({ data: mangaFiles, currentIndex: 0 })
      await nextTick()
      const pos = () => document.body.querySelector('.lightbox-toolbar .lb-pos')?.textContent ?? ''
      expect(pos()).toBe('1-2 / 4')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushNav()
      expect(pos()).toBe('3-4 / 4')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }))
      await flushNav()
      expect(pos()).toBe('1-2 / 4')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
      document.body.innerHTML = ''
    })

    it('manga, ArrowLeft at the first spread does not navigate (boundary safe)', async () => {
      const wrapper = mountLb({ data: mangaFiles, currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }))
      await flushNav()
      expect(counter(wrapper)).toBe('1-2 / 4')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      expect(manga(wrapper).emitted('update:current-spread')).toBeFalsy()
      wrapper.unmount()
    })
  })

  /* ─── Волна D: счётчик разворота = positionText тулбара в manga/gallery;
         default-режим не изменился ({n} / {total}) ─── */
  describe('manga toolbar positionText (wave D)', () => {
    let autoFireImages: boolean
    class MockImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src(): string { return this._src }
      set src(value: string) { this._src = value; if (autoFireImages) this.onload?.() }
    }
    beforeEach(() => {
      autoFireImages = true
      vi.stubGlobal('Image', MockImage)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })
    const flushNav = async () => { await new Promise(r => setTimeout(r, 0)); await nextTick() }
    const posText = (wrapper: VueWrapper) => wrapper.find('.lightbox-toolbar .lb-pos').text()

    it('manga: toolbar positionText shows the spread range and follows spread flips ("1-2 / 4" → "3-4 / 4")', async () => {
      const wrapper = mountLb({
        data: [{
          id: 'w1', path: '/test/w1.png', name: 'w1.png', type: 'image',
          _pageUrls: ['/test/w1p1.png', '/test/w1p2.png', '/test/w1p3.png', '/test/w1p4.png'],
        }],
      })
      await nextTick()
      expect(posText(wrapper)).toBe('1-2 / 4')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushNav()
      expect(posText(wrapper)).toBe('3-4 / 4')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })

    it('manga: odd page count — single page spread shows "1 / 1"', async () => {
      const wrapper = mountLb({
        data: [{
          id: 'w2', path: '/test/w2.png', name: 'w2.png', type: 'image',
          _pageUrls: ['/test/w2p1.png'],
        }],
      })
      await nextTick()
      expect(posText(wrapper)).toBe('1 / 1')
      wrapper.unmount()
    })

    it('manga: 3 pages — trailing odd page of spread 2 shows "3 / 3"', async () => {
      const wrapper = mountLb({
        data: [{
          id: 'w3', path: '/test/w3.png', name: 'w3.png', type: 'image',
          _pageUrls: ['/test/w3p1.png', '/test/w3p2.png', '/test/w3p3.png'],
        }],
      })
      await nextTick()
      expect(posText(wrapper)).toBe('1-2 / 3')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushNav()
      expect(posText(wrapper)).toBe('3 / 3')
      wrapper.unmount()
    })

    it('default mode: positionText unchanged "{n} / {total}"', async () => {
      const wrapper = mountLb({ currentIndex: 1 })
      await nextTick()
      expect(wrapper.find('.lightbox-toolbar .lb-pos').text()).toBe('2 / 3')
      wrapper.unmount()
    })
  })

  /* ─── Default/gallery PgUp/PgDn → FILE change (Б3c fallback, unchanged) ─── */
  describe('default pgup/pgdn file change', () => {
    it('default (non-manga), PgUp → file change (currentIndex decremented)', async () => {
      const wrapper = mountLb({ currentIndex: 1 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', cancelable: true }))
      await nextTick()
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(0)
      wrapper.unmount()
    })

    it('default (non-manga), PgDn → file change (currentIndex incremented)', async () => {
      const wrapper = mountLb({ currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true }))
      await nextTick()
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(1)
      wrapper.unmount()
    })
  })

  /* ─── Keyboard shortcuts help (Б3c wave-g): PgUp/PgDn = file, ←/→ = spreads,
         ? = help. '?' opens the overlay from default mode (previous behavior). ─── */
  describe('keyboard shortcuts help', () => {
    it('help text: PgUp/PgDn = Prev/Next file, ←/→ = spreads in manga, ? = help', async () => {
      const wrapper = mountLb()
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', cancelable: true }))
      await nextTick()
      const grid = wrapper.find('.lb-shortcuts-grid')
      expect(grid.exists()).toBe(true)
      const text = grid.text()
      expect(text).toContain('Prev/Next file')
      expect(text).toContain('spread (manga)')
      expect(text).toContain('Show this help')
      wrapper.unmount()
    })
  })

  /* ─── Default overlay: .zoom-level sync with overlayScale (todo 8) ─── */
  describe('default overlay zoom-level sync', () => {
    // Teleport stub remounts the subtree on ANY re-render → never cache a
    // wrapper across interactions; re-find .zoom-level each time (T6 lesson).
    const levelText = (wrapper: VueWrapper) => wrapper.find('.zoom-level').text()

    it('.zoom-level matches overlayScale after toolbar zoom-in/zoom-out and wheel', async () => {
      const wrapper = mountLb() // default mode (no _pageUrls)
      // First zoom-in click on the REGULAR toolbar opens the overlay (zoomMode
      // prop would not fire its watch at mount — it only reacts to changes).
      await wrapper.find('#lbZoomInBtn').trigger('click')
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
      expect(levelText(wrapper)).toBe('100%')

      await wrapper.find('#lbZoomInBtn').trigger('click') // 1 * 1.4 = 1.4
      await nextTick()
      expect(levelText(wrapper)).toBe('140%')

      await wrapper.find('#lbZoomInBtn').trigger('click') // 1.4 * 1.4 = 1.96
      await nextTick()
      expect(levelText(wrapper)).toBe('196%')

      await wrapper.find('#lbZoomOutBtn').trigger('click') // 1.96 / 1.4 = 1.4
      await nextTick()
      expect(levelText(wrapper)).toBe('140%')

      await wrapper.find('.zoom-overlay').trigger('wheel', { deltaY: -100 }) // 1.4 * 1.1 = 1.54
      await nextTick()
      expect(levelText(wrapper)).toBe('154%')

      await wrapper.find('#lbZoomResetBtn').trigger('click') // reset → 1
      await nextTick()
      expect(levelText(wrapper)).toBe('100%')
      wrapper.unmount()
    })

    it('dblclick on the overlay resets zoom to 100% instead of closing it', async () => {
      const wrapper = mountLb()
      await wrapper.find('#lbZoomInBtn').trigger('click')
      await nextTick()
      await wrapper.find('#lbZoomInBtn').trigger('click')
      await nextTick()
      expect(levelText(wrapper)).toBe('140%')

      await wrapper.find('.zoom-overlay').trigger('dblclick')
      await nextTick()
      expect(levelText(wrapper)).toBe('100%')
      // Overlay stays open after dblclick (reset, not exit)
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
      expect(wrapper.emitted('close')).toBeFalsy()
      wrapper.unmount()
    })
  })

  /* ─── Unified zoom overlay (Б4): manga/gallery reuse the SAME .zoom-overlay
         as single-photo — it renders the CURRENT SPREAD; LightboxZoom is gone ─── */
  describe('manga unified zoom overlay', () => {
    // 4 pages → 2 spreads (p1+p2, p3+p4); spread index lives in Lightbox.vue
    const mangaZoomFiles = [
      { id: 'z1', path: '/test/z1.png', name: 'z1.png', type: 'image', _pageUrls: ['/test/z1p1.png', '/test/z1p2.png', '/test/z1p3.png', '/test/z1p4.png'] },
    ]
    // happy-dom's Image never fires load → autoFire so preloadSpread/allSettled completes
    let autoFireImages: boolean
    class MockImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src(): string { return this._src }
      set src(value: string) { this._src = value; if (autoFireImages) this.onload?.() }
    }
    beforeEach(() => {
      autoFireImages = true
      vi.stubGlobal('Image', MockImage)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })
    const flushNav = async () => { await new Promise(r => setTimeout(r, 0)); await nextTick() }
    const canvasStyle = (wrapper: VueWrapper) => wrapper.find('.zoom-overlay-canvas').attributes('style') || ''

    it('manga "+" mounts the unified .zoom-overlay with the current spread; LightboxZoom is gone', async () => {
      const wrapper = mountLb({ data: mangaZoomFiles, currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
      expect(wrapper.find('.zoom-overlay-canvas').exists()).toBe(true)
      expect(wrapper.find('.zoom-overlay .manga-area').exists()).toBe(false)
      expect(wrapper.findAll('.manga-area').length).toBe(1)
      expect(wrapper.findAll('.zoom-overlay-canvas .zoom-overlay-img').length).toBe(2)
      expect(wrapper.find('.lightbox-toolbar').exists()).toBe(true)

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await new Promise(r => setTimeout(r, 250))
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(false)
      wrapper.unmount()
    })

    it('manga zoom: wheel scales the overlay canvas > 1, dblclick resets to scale(1)', async () => {
      const wrapper = mountLb({ data: mangaZoomFiles, currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
      await nextTick()
      expect(canvasStyle(wrapper)).toContain('scale(1)')

      await wrapper.find('.zoom-overlay').trigger('wheel', { deltaY: -100 })
      await nextTick()
      expect(canvasStyle(wrapper)).toContain('scale(1.1)')

      await wrapper.find('.zoom-overlay').trigger('dblclick')
      await nextTick()
      expect(canvasStyle(wrapper)).toContain('scale(1)')
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
      wrapper.unmount()
    })

    it('manga zoom: toolbar zoom-toggle closes the overlay (isZoomed=false)', async () => {
      const wrapper = mountLb({ data: mangaZoomFiles, currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
      await wrapper.find('.lightbox-toolbar button[title="Zoom"]').trigger('click')
      await new Promise(r => setTimeout(r, 250))
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(false)
      wrapper.unmount()
    })

    it('manga zoom: spread change swaps the overlay content; odd spread renders 1 page without NaN pan', async () => {
      const oddFiles = [
        { id: 'o1', path: '/test/o1.png', name: 'o1.png', type: 'image', _pageUrls: ['/test/o1p1.png', '/test/o1p2.png', '/test/o1p3.png'] },
      ]
      const wrapper = mountLb({ data: oddFiles, currentIndex: 0 })
      await nextTick()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }))
      await nextTick()
      expect(wrapper.findAll('.zoom-overlay-canvas .zoom-overlay-img').length).toBe(2)

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushNav()
      expect(wrapper.findAll('.zoom-overlay-canvas .zoom-overlay-img').length).toBe(1)

      await wrapper.find('.zoom-overlay').trigger('wheel', { deltaY: -100 })
      await nextTick()
      const style = canvasStyle(wrapper)
      expect(style).not.toContain('NaN')
      expect(style).toContain('scale(1.1)')
      wrapper.unmount()
    })
  })

  /* ─── Волна B: manga media-loaded сбрасывает nav-fading,
         videoKey инкремент, video/img ошибки ─── */
  describe('Wave B: manga media events, videoKey, error fallbacks', () => {
    let autoFireImages: boolean
    class MockImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src(): string { return this._src }
      set src(value: string) { this._src = value; if (autoFireImages) this.onload?.() }
    }
    beforeEach(() => {
      autoFireImages = true
      vi.stubGlobal('Image', MockImage)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('manga: PgDn file change + manga media-loaded → nav-fading reset, mediaLoaded=true', async () => {
      document.body.innerHTML = ''
      const wrapper = mountLbReal({
        data: [
          { id: 'm1', path: '/test/m1.png', name: 'm1.png', type: 'image', _pageUrls: ['/test/m1p1.png', '/test/m1p2.png'] },
          { id: 'm2', path: '/test/m2.png', name: 'm2.png', type: 'image', _pageUrls: ['/test/m2p1.png', '/test/m2p2.png'] },
        ],
        currentIndex: 0,
      })
      await nextTick()
      expect((wrapper.vm as any).navFading).toBe(false)

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true }))
      await nextTick()
      expect(wrapper.emitted('update:currentIndex')![0][0]).toBe(1)
      expect((wrapper.vm as any).navFading).toBe(true)

      // родитель применяет новый индекс (main.ts)
      await wrapper.setProps({ currentIndex: 1 })
      await nextTick()
      const media = document.body.querySelector('.lightbox-media')!
      expect(media.classList.contains('nav-fading')).toBe(true)

      // новый разворот загрузился → LightboxManga эмитит media-loaded
      const imgs = media.querySelectorAll('.manga-page')
      expect(imgs.length).toBe(2)
      imgs.forEach(i => i.dispatchEvent(new Event('load')))
      await nextTick()

      expect(media.classList.contains('nav-fading')).toBe(false)
      expect((wrapper.vm as any).mediaLoaded).toBe(true)
      wrapper.unmount()
    })

    it('videoKey increments on every currentIndex change (video element recreated)', async () => {
      const wrapper = mountLb()
      const before = (wrapper.vm as any).videoKey
      await wrapper.setProps({ currentIndex: 1 })
      await nextTick()
      expect((wrapper.vm as any).videoKey).toBe(before + 1)
      await wrapper.setProps({ currentIndex: 2 })
      await nextTick()
      expect((wrapper.vm as any).videoKey).toBe(before + 2)
      wrapper.unmount()
    })

    it('default-mode JR video error dispatches jr-video-error (fallback refetch bridge)', async () => {
      const onJrError = vi.fn()
      document.addEventListener('jr-video-error', onJrError)
      try {
        document.body.innerHTML = ''
        const wrapper = mountLbReal({
          data: [{ id: 'v1', path: '/test/broken.webm', name: 'v1.webm', type: 'video', _source: 'jr', _gid: 3001 }],
        })
        await nextTick()
        const video = document.body.querySelector('.lightbox-media video')
        expect(video).toBeTruthy()
        video!.dispatchEvent(new Event('error'))
        await nextTick()
        expect(onJrError).toHaveBeenCalledTimes(1)
        // ошибка видео также размораживает nav-fade
        expect((wrapper.vm as any).navFading).toBe(false)
        wrapper.unmount()
      } finally {
        document.removeEventListener('jr-video-error', onJrError)
      }
    })

    it('default-mode non-JR video error: no jr-video-error dispatch, nav-fading reset', async () => {
      const onJrError = vi.fn()
      document.addEventListener('jr-video-error', onJrError)
      try {
        document.body.innerHTML = ''
        const wrapper = mountLbReal({
          data: [{ id: 'v2', path: '/test/plain.mp4', name: 'v2.mp4', type: 'video' }],
        })
        await nextTick()
        const video = document.body.querySelector('.lightbox-media video')
        expect(video).toBeTruthy()
        video!.dispatchEvent(new Event('error'))
        await nextTick()
        expect(onJrError).not.toHaveBeenCalled()
        expect((wrapper.vm as any).navFading).toBe(false)
        wrapper.unmount()
      } finally {
        document.removeEventListener('jr-video-error', onJrError)
      }
    })

    it('default-mode img error resets nav-fading', async () => {
      document.body.innerHTML = ''
      const wrapper = mountLbReal({ currentIndex: 1 })
      await nextTick()
      const media = document.body.querySelector('.lightbox-media')!
      const img = media.querySelector('img')
      expect(img).toBeTruthy()
      ;(wrapper.vm as any).navFading = true
      await nextTick()
      img!.dispatchEvent(new Event('error'))
      await nextTick()
      expect((wrapper.vm as any).navFading).toBe(false)
      wrapper.unmount()
    })

    it('default-mode JR video binds poster from _poster; без _poster → атрибута нет', async () => {
      document.body.innerHTML = ''
      const wrapper = mountLbReal({
        mediaUrlFn: (p: string) => '/m/' + p,
        data: [
          { id: 'vp1', path: '/test/broken.webm', name: 'vp1.webm', type: 'video', _source: 'jr', _poster: '/test/poster.jpg' },
          { id: 'vp2', path: '/test/broken2.webm', name: 'vp2.webm', type: 'video', _source: 'jr' },
        ],
      })
      await nextTick()
      const video = document.body.querySelector('.lightbox-media video')
      expect(video).toBeTruthy()
      expect(video!.getAttribute('poster')).toBe('/m//test/poster.jpg')

      // айтем без _poster → атрибут poster не ставится (videoPoster === undefined)
      await wrapper.setProps({ currentIndex: 1 })
      await nextTick()
      const video2 = document.body.querySelector('.lightbox-media video')
      expect(video2).toBeTruthy()
      expect(video2!.hasAttribute('poster')).toBe(false)
      wrapper.unmount()
    })
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * THE MAP IS LIVE IN BOTH STATES, AND THE TYPE-AHEAD STILL SPELLS
 * (2026-11-22, amended 2026-11-25)
 *
 * Owner, 2026-11-22: the navigation map «только в полноэкранном режиме»; typing
 * spells a tag whose word is drawn ON the photograph («по центру фотографии,
 * именно по центру … под ним нету никакой сплошной штуки»). Then, 2026-11-25:
 * «почему у меня не работают стрелочки? Не работает увеличение, уменьшение …
 * ни плюс, ни минус, ни стрелочки» — the gate was what suppressed them in the
 * window, so the map is state-independent now. The shell's own dispatch is
 * pinned in `LightboxShell.test.ts`; these assertions are about the VIEWER:
 * what reaches the screen, what Escape does to an in-progress word, and that
 * Enter marks the chip.
 * ═══════════════════════════════════════════════════════════════════ */

function key(k: string, init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, cancelable: true, bubbles: true, ...init }))
}

describe('Lightbox.vue · the keyboard map is live windowed and in fullscreen', () => {
  it('windowed: ArrowRight navigates — the gate that suppressed it is gone', async () => {
    setFullscreen(false)
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()
    key('ArrowRight')
    await nextTick()
    expect(wrapper.emitted('update:currentIndex')?.[0]).toEqual([1])
    wrapper.unmount()
  })

  it('windowed: + opens the zoom overlay, and - / 0 drive it', async () => {    setFullscreen(false)
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()
    expect(wrapper.find('.zoom-overlay').exists()).toBe(false)

    key('+')
    await nextTick()
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    expect(wrapper.find('.zoom-level').text()).toBe('100%')

    key('+')
    await nextTick()
    expect(wrapper.find('.zoom-level').text()).toBe('140%')

    key('-')
    await nextTick()
    expect(wrapper.find('.zoom-level').text()).toBe('100%')

    key('+')
    await nextTick()
    key('0')
    await nextTick()
    expect(wrapper.find('.zoom-level').text()).toBe('100%')
    wrapper.unmount()
  })

  it('windowed: a typed word still takes the keyboard, and - / 0 edit it', async () => {
    setFullscreen(false)
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()

    key('s'); key('c'); key('i')
    await nextTick()
    key('-'); key('0')
    await nextTick()
    // `sci-fi` / `0_0` are real tags: an open word keeps the characters.
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('sci-0')
    expect(wrapper.find('.zoom-overlay').exists()).toBe(false)

    key('Escape')
    await nextTick()
    // Empty buffer again: the same keys are the map's.
    key('0')
    await nextTick()
    expect(wrapper.emitted('update:isOpen')).toBeFalsy()
    wrapper.unmount()
  })

  it('entering zoom drops the word, so Esc exits the overlay on the first press', async () => {
    vi.useFakeTimers()
    try {
      setFullscreen(false)
      const wrapper = mountLb({ currentIndex: 0 })
      await nextTick()
      key('c'); key('i'); key('n')
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('cin')

      key('+')
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(true)

      key('Escape')
      await nextTick()
      // The buffer is gone: Escape goes straight to the map and closes the zoom
      // (exitZoom's 200 ms fade is the only thing between here and `false`).
      vi.advanceTimersByTime(250)
      await nextTick()
      expect(wrapper.find('.zoom-overlay').exists()).toBe(false)
      expect(wrapper.emitted('update:isOpen')).toBeFalsy()
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Shift+F asks for fullscreen; bare f is still a tag letter', async () => {
    setFullscreen(false)
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()
    // happy-dom has no fullscreen stack: the handler must bail, not throw.
    key('F', { shiftKey: true })
    await nextTick()
    expect(wrapper.find('.shared-lightbox').exists()).toBe(true)
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)

    key('f')
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('f')
    wrapper.unmount()
  })

  it('the toolbar carries the door: a corners button that asks for fullscreen', async () => {
    const wrapper = mountLb()
    await nextTick()
    const btn = wrapper.find('#lbFullscreenBtn')
    expect(btn.exists()).toBe(true)
    // happy-dom has no `requestFullscreen`: the handler must bail, not throw.
    await btn.trigger('click')
    expect(wrapper.find('.shared-lightbox').exists()).toBe(true)
    wrapper.unmount()
  })

  /* The zoom overlay renders its OWN toolbar; the fullscreen button on it used
     to be wired to nothing (`@fullscreen-toggle` was missing), so the corners
     icon was dead exactly while the reader was inspecting pixels. */
  it('the zoom overlay toolbar wires its corners button too', async () => {
    const wrapper = mountLb()
    await nextTick()
    await wrapper.find('#lbZoomInBtn').trigger('click')
    await nextTick()
    expect(wrapper.find('.zoom-overlay').exists()).toBe(true)
    const btn = wrapper.findAll('#lbFullscreenBtn')
    expect(btn.length).toBe(1)
    await btn[0]!.trigger('click')
    // No throw and the viewer is still standing: the handler ran and bailed.
    expect(wrapper.find('.shared-lightbox').exists()).toBe(true)
    wrapper.unmount()
  })
})


describe('Lightbox.vue · type-ahead drawn on the photograph', () => {
  it('typing draws the word in the centred layer, and Backspace edits it', async () => {
    const wrapper = mountLb()
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)

    key('n'); key('a'); key('r')
    await nextTick()
    const layer = wrapper.find('[data-testid="lightbox-typeahead"]')
    expect(layer.exists()).toBe(true)
    expect(layer.text()).toBe('nar')
    // It lives in the PHOTO's column, not at the overlay's centre.
    expect(layer.element.closest('.lightbox-media')).not.toBeNull()

    key('Backspace')
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('na')

    key('Escape')
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Esc on a non-empty buffer clears it and does NOT close the viewer', async () => {
    const wrapper = mountLb({ isOpen: true })
    await nextTick()
    key('x')
    await nextTick()
    key('Escape')
    await nextTick()
    expect(wrapper.emitted('update:isOpen')).toBeFalsy()
    wrapper.unmount()
  })

  /*
   * Owner, 2026-11-23: «ещё спустя 3 сек пускай текст уходит». The layer has no
   * ground, so a word left standing after the reader stopped typing reads as a
   * defect rather than as a prompt — it retires itself. Fake timers, because the
   * contract is the NUMBER (3000 ms) and a real wait would make the suite slow and
   * the assertion flaky.
   */
  it('the word retires on its own after 3 s of no typing', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountLb()
      await nextTick()
      key('c'); key('i'); key('n')
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('cin')

      // One millisecond short of the window and it is still there.
      vi.advanceTimersByTime(2999)
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(true)

      // The window closes: it starts fading, and is still on screen while it does.
      vi.advanceTimersByTime(1)
      await nextTick()
      expect(wrapper.find('.lb-typeahead--leaving').exists()).toBe(true)

      // The fade is over: the layer is gone AND the buffer is empty, so the next
      // keystroke starts a new word rather than continuing `cin`.
      vi.advanceTimersByTime(220)
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)
      key('a')
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('a')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a keystroke inside the window restarts it instead of letting the word die', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountLb()
      await nextTick()
      key('n')
      await nextTick()
      vi.advanceTimersByTime(2000)
      key('a')
      await nextTick()
      // 2 s after `n` but 0 s after `a`: still alive, because the edit re-armed it.
      vi.advanceTimersByTime(2500)
      await nextTick()
      expect(wrapper.find('[data-testid="lightbox-typeahead"]').text()).toBe('na')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Enter marks the best matching chip — the same action as clicking it', async () => {
    const wrapper = mountLb({
      tagPanel: true,
      data: [{ id: '1', path: '/test/n.png', name: 'n.png', type: 'image', tags: 'naruto,sakura,narutomaki' }],
    })
    await nextTick()
    key('n'); key('a'); key('r')
    await nextTick()

    const chips = wrapper.findAll('.tag-chip')
    expect(chips.length).toBeGreaterThan(0)
    // Every match is marked, and the FIRST one is the one Enter will take.
    expect(wrapper.findAll('.tag-chip.match').length).toBe(2)
    expect(wrapper.find('.tag-chip.match--best').text()).toBe('naruto')

    key('Enter')
    await nextTick()
    const marked = wrapper.findAll('.tag-chip[aria-pressed="true"]')
    expect(marked.map((c) => c.text())).toEqual(['naruto'])
    // …and the word is spent: no half-typed query survives Enter.
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('a navigation forgets the word — it described the previous photo', async () => {
    const wrapper = mountLb({ currentIndex: 0 })
    await nextTick()
    key('z')
    await nextTick()
    await wrapper.setProps({ currentIndex: 1 })
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-typeahead"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('the layer has NO plate: bare grid cell, pointer-events off, shadow + stroke for ink', () => {
    const layer = cssBlock('.lb-typeahead')
    expect(declarationOf(layer, 'position')).toBe('absolute')
    expect(declarationOf(layer, 'inset')).toBe('0')
    expect(declarationOf(layer, 'display')).toBe('grid')
    expect(declarationOf(layer, 'place-items')).toBe('center')
    expect(declarationOf(layer, 'pointer-events')).toBe('none')
    // The owner's rule, asserted: nothing solid behind the word.
    expect(declarationOf(layer, 'background')).toBeNull()
    expect(declarationOf(layer, 'background-color')).toBeNull()
    expect(declarationOf(layer, 'backdrop-filter')).toBeNull()

    const ink = cssBlock('.lb-typeahead__text')
    expect(declarationOf(ink, 'color')).toBe('#fff')
    expect(declarationOf(ink, '-webkit-text-stroke')).toContain('rgba(0,0,0,.62)')
    const shadow = declarationOf(ink, 'text-shadow') || ''
    // A tight edge for white photos, a mid hold, and a wide halo for dark ones.
    expect(shadow).toContain('0 1px 2px rgba(0,0,0,.92)')
    expect(shadow).toContain('0 2px 10px rgba(0,0,0,.72)')
    expect(shadow).toContain('0 0 22px rgba(0,0,0,.55)')
  })

  /* ─── Open source: the outbound URL guard ───
   *
   * Адрес приходит из удалённого источника, поэтому `openSource()` отдаёт его
   * `safeExternalUrl` (`shared/url.ts`) перед `window.open`. Проверяется сам шов
   * лайтбокса: чистые правила схемы уже покрыты `WallUrlGuard.test.ts`, здесь —
   * что кнопка тулбара действительно доходит до гарда и что same-origin ветка
   * `/api/media?path=` продолжает открываться.
   */
  describe('open source', () => {
    // `openSource()` живёт в `<script setup>` без `defineExpose`, так что VTU
    // достаёт его из setupState — это единственный способ увидеть возвращаемое
    // значение, а не только побочный эффект `window.open`.
    function openSourceOf(wrapper: VueWrapper): (file: LightboxFile) => string | null {
      return (wrapper.vm as unknown as { openSource: (f: LightboxFile) => string | null }).openSource
    }

    it('refuses javascript: — no window.open, handler answers null', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      const file: LightboxFile = { path: '/test/img1.png', name: 'img1.png' }
      const wrapper = mountLb({ data: [file], onOpenSource: () => 'javascript:alert(1)' })
      await nextTick()

      await wrapper.find('#lbOpenSourceBtn').trigger('click')

      expect(open).not.toHaveBeenCalled()
      expect(openSourceOf(wrapper)(file)).toBeNull()
      wrapper.unmount()
    })

    it('refuses data: — no window.open, handler answers null', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      const file: LightboxFile = { path: '/test/img1.png', name: 'img1.png' }
      const wrapper = mountLb({
        data: [file],
        onOpenSource: () => 'data:text/html,<script>alert(1)</script>',
      })
      await nextTick()

      await wrapper.find('#lbOpenSourceBtn').trigger('click')

      expect(open).not.toHaveBeenCalled()
      expect(openSourceOf(wrapper)(file)).toBeNull()
      wrapper.unmount()
    })

    it('opens a valid https URL with noopener,noreferrer', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      const url = 'https://danbooru.donmai.us/posts/42'
      const wrapper = mountLb({ onOpenSource: () => url })
      await nextTick()

      await wrapper.find('#lbOpenSourceBtn').trigger('click')

      expect(open).toHaveBeenCalledTimes(1)
      expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer')
      wrapper.unmount()
    })

    it('keeps the same-origin /api/media?path= branch opening', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      const wrapper = mountLb({ tagPanel: true })
      await nextTick()

      await wrapper.find('#lbOpenSourceBtn').trigger('click')

      expect(open).toHaveBeenCalledTimes(1)
      expect(open).toHaveBeenCalledWith(
        '/api/media?path=' + encodeURIComponent('/test/img1.png'),
        '_blank',
        'noopener,noreferrer',
      )
      wrapper.unmount()
    })
  })
})
