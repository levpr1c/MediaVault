import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ContentSearch from '../components/ContentSearch.vue'

/* ═══════════════════════════════════════════════════════════════
 * Grid card fix (T4): min-height превью + z-order текст→glow→фото→бейджи
 *
 * happy-dom (vitest css:false) НЕ инжектит <style scoped> SFC и не
 * резолвит getComputedStyle для layout-свойств (position/z-index/
 * min-height возвращают '' даже для inline-стилей на detached-нодах).
 * Поэтому:
 *   (a) CSS-контракт проверяется по ИСХОДНИКУ ContentSearch.vue —
 *       точные значения правил в <style scoped>;
 *   (b) поведение DOM проверяется реальным mount + attachTo: document.body:
 *       скелетон гаснет по .loaded, img остаётся static (без inline
 *       position/z-index), бейджи рендерятся.
 * ═══════════════════════════════════════════════════════════════ */

// ── CSS source contract ─────────────────────────────────────────

const SFC_PATH = join(process.cwd(), 'src/components/ContentSearch.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8')

/** Extract a CSS rule block body by selector (e.g. ".cs-card-thumb") */
function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

describe('ContentSearch.vue grid card CSS (source contract)', () => {
  it('.cs-card-thumb has min-height: 120px', () => {
    const block = cssBlock('.cs-card-thumb')
    expect(block).toContain('position: relative')
    expect(block).toContain('min-height: 120px')
  })

  it('.cs-card-thumb img stays static/in-flow — no position, no z-index', () => {
    const block = cssBlock('.cs-card-thumb img')
    expect(block).toMatch(/width:\s*100%/)
    expect(block).not.toMatch(/position\s*:/)
    expect(block).not.toMatch(/z-index\s*:/)
  })

  it('.cs-card-skeleton has z-index: 1 (glow под бейджами)', () => {
    const block = cssBlock('.cs-card-skeleton')
    expect(block).toContain('z-index: 1')
  })

  it('badges have z-index: 2 (ВСЕГДА поверх фото и glow)', () => {
    for (const sel of ['.cs-fc-badge', '.cs-vid-badge', '.cs-ai-badge']) {
      const block = cssBlock(sel)
      expect(block).toContain('position: absolute')
      expect(block).toContain('z-index: 2')
    }
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── DOM behavior ────────────────────────────────────────────────

/** MasonryWall stub: renders the default slot inline (no layout needed) */
const masonryStub = {
  name: 'MasonryWall',
  props: ['items'],
  template: `
    <div class="masonry-stub">
      <div v-for="(item, i) in items" :key="i">
        <slot :item="item" :column="0" :column-count="1" :row="i" :index="i" />
      </div>
    </div>
  `,
}

/** Search response for an r34 post: preview + video + 3 files + ai_generated */
const searchPayload = {
  results: {
    rule34: {
      results: [
        {
          id: 1001,
          preview_url: 'https://example.com/preview.jpg',
          file_url: 'https://example.com/video.mp4',
          file_count: 3,
          tags_by_category: { general: ['ai_generated'] },
        },
      ],
      total: 1,
    },
  },
  cat_colors: {},
}

function stubFetch(): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/content-mgmt/plugin-sources')) {
      return Promise.resolve({ ok: true, json: async () => ({ sources: [] }) })
    }
    if (u.includes('/api/tags/autocomplete')) {
      return Promise.resolve({ ok: true, json: async () => [] })
    }
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: true, json: async () => searchPayload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function mountCs(): VueWrapper {
  return mount(ContentSearch, {
    attachTo: document.body,
    global: { stubs: { MasonryWall: masonryStub } },
  })
}

beforeEach(() => {
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
  ;(window as unknown as { Shared?: unknown }).Shared = { notify: vi.fn() }
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ContentSearch.vue grid card DOM behavior', () => {
  it('happy path: preview box keeps min-height, skeleton below badges, fades on load', async () => {
    stubFetch()
    const wrapper = mountCs()
    await flushPromises() // onMounted: fetchSources + initSourceState

    // trigger search → renders one cs-card with full preview/badges set
    await wrapper.find('.cs-input').setValue('test')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    const thumb = wrapper.find('.cs-card-thumb')
    expect(thumb.exists()).toBe(true)
    // min-height из CSS (источник): happy-dom не считает layout, проверяем наличие у DOM-контракта выше

    const skeleton = wrapper.find('.cs-card-skeleton')
    expect(skeleton.exists()).toBe(true)
    expect(skeleton.classes()).not.toContain('loaded')

    const img = wrapper.find('.cs-card-thumb img')
    expect(img.exists()).toBe(true)
    // img в потоке: без inline position/z-index (CSS-контракт — в тестах выше)
    const imgEl = img.element as HTMLElement
    expect(imgEl.style.position).toBe('')
    expect(imgEl.style.zIndex).toBe('')

    // все три бейджа рендерятся
    expect(wrapper.find('.cs-fc-badge').exists()).toBe(true)
    expect(wrapper.find('.cs-ai-badge').exists()).toBe(true)
    expect(wrapper.find('.cs-vid-badge').exists()).toBe(true)

    // после load → скелетон получает .loaded (glow гаснет, бейджи остаются)
    await img.trigger('load')
    expect(wrapper.find('.cs-card-skeleton').classes()).toContain('loaded')

    wrapper.unmount()
  })

  it('failure path: item without preview_url renders no skeleton/img, no crash', async () => {
    const noPreviewPayload = {
      results: {
        rule34: {
          results: [{ id: 2002, file_count: 1, tags: 'landscape' }],
          total: 1,
        },
      },
      cat_colors: {},
    }
    const fn = vi.fn((url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('/api/content-mgmt/plugin-sources')) {
        return Promise.resolve({ ok: true, json: async () => ({ sources: [] }) })
      }
      if (u.includes('/api/content-mgmt/search')) {
        return Promise.resolve({ ok: true, json: async () => noPreviewPayload })
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
    })
    vi.stubGlobal('fetch', fn)

    const wrapper = mountCs()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('solo')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.cs-card').exists()).toBe(true)
    expect(wrapper.find('.cs-card-skeleton').exists()).toBe(false)
    expect(wrapper.find('.cs-card-thumb img').exists()).toBe(false)

    wrapper.unmount()
  })
})
