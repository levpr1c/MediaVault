import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ContentSearch from '../mediavault/components/ContentSearch.vue'
import { resetDownloadGatesState } from '../mediavault/utils/shellAuth'
import { tagChipWash } from '../shared/tagChipStyle'

const mockNotify = vi.hoisted(() => vi.fn())

vi.mock('../shared/notify', () => ({
  useNotify: () => ({ toasts: [], notify: mockNotify, dismiss: vi.fn() }),
  NotifyHost: { template: '<div class="mv-notify-host" />' },
}))

/* ═══════════════════════════════════════════════════════════════
 * Grid card fix (T4): min-height превью + z-order текст→glow→фото→бейджи
 *
 * happy-dom (vitest css:false) НЕ инжектит <style scoped> SFC и не
 * резолвит getComputedStyle для layout-свойств (position/z-index/
 * min-height возвращают '' даже для inline-стилей на detached-нодах).
 * Поэтому:
 *   (a) CSS-контракт проверяется по ИСХОДНИКУ ContentSearch.vue +
 *       ContentSearchCard.vue (карточные правила вынесены в отдельный
 *       компонент) — точные значения правил в <style scoped>;
 *   (b) поведение DOM проверяется реальным mount + attachTo: document.body:
 *       скелетон гаснет по .loaded, img остаётся static (без inline
 *       position/z-index), бейджи рендерятся.
 * ═══════════════════════════════════════════════════════════════ */

// ── CSS source contract ─────────────────────────────────────────
// Карточные селекторы (.cs-card-thumb, .cs-card-skeleton, бейджи) живут в
// ContentSearchCard.vue; контейнер/поиск/сорс-бар — в ContentSearch.vue.

const SFC_PATH = join(process.cwd(), 'src/mediavault/components/ContentSearch.vue')
const CARD_SFC_PATH = join(process.cwd(), 'src/mediavault/components/ContentSearchCard.vue')
const SFC_SOURCE = readFileSync(SFC_PATH, 'utf8') + readFileSync(CARD_SFC_PATH, 'utf8')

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

function stubFetch(settingsPayload?: Record<string, unknown>): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/settings')) {
      return Promise.resolve({ ok: true, json: async () => settingsPayload ?? {} })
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

/**
 * The shell payload `templates/mediavault.html` renders on `#app`. ContentSearch only
 * ever exists inside that shell, and its download gate now fails CLOSED
 * (`shared/perms.ts`: no `data-role` → no control), so the default mount is a shell
 * with a role. Tests that are ABOUT the gate replace it (`setShellAuth`), and the
 * unknown-shell case removes it.
 */
function installShell(role: string | null, permissions?: string): void {
  const existing = document.getElementById('app')
  if (existing) existing.remove()
  if (role === null) return
  const el = document.createElement('div')
  el.id = 'app'
  el.setAttribute('data-role', role)
  if (permissions) el.setAttribute('data-permissions', permissions)
  document.body.appendChild(el)
}

beforeEach(() => {
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
  mockNotify.mockClear()
  installShell('admin')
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
    await flushPromises() // onMounted: initSourceState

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

    // все три бейджа рендерятся; AI badge carries its degree class + label
    expect(wrapper.find('.cs-fc-badge').exists()).toBe(true)
    const aiBadge = wrapper.find('.cs-ai-badge')
    expect(aiBadge.exists()).toBe(true)
    expect(aiBadge.classes()).toContain('cs-ai-badge--generated')
    expect(aiBadge.text()).toBe('AI gen')
    expect(aiBadge.attributes('title')).toBe('AI-generated')
    expect(aiBadge.attributes('aria-label')).toBe('AI-generated')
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

/* ═══════════════════════════════════════════════════════════════ */
// ── SITE_MAP: joyreactor → 'jr' (T4, Б6а) ──────────────────────
//
// До фикса SITE_MAP не содержал joyreactor → _source = 'joyreactor'
// (фолбэк `|| siteKey` в useSearch.ts), и весь JR-флоу
// (fetchJoyreactorGallery, buildLightboxPath, resultToLightboxItem,
//  onDownload) был мёртв — все ветки ждут `_source === 'jr'`.
// ═══════════════════════════════════════════════════════════════

/** Reactive __lbState + Lb.open, повторяющий реальное поведение main.ts */
function mountCsJr() {
  const state = reactive({ data: [] as unknown[], currentIndex: 0, isOpen: false })
  ;(window as unknown as { __lbState?: unknown }).__lbState = state
  ;(window as unknown as { Lb?: unknown }).Lb = {
    open: vi.fn((_index: number, data: unknown[], _opts: unknown) => {
      state.data = data as unknown[]
      state.currentIndex = _index
      state.isOpen = true
    }),
    close: vi.fn(() => {
      state.isOpen = false
    }),
  }
  const wrapper = mountCs()
  return { wrapper, state }
}

function jrGalleryMeta() {
  return {
    pages: [
      {
        image_url: 'https://img10.joyreactor.cc/p1.jpg',
        type: 'image',
        preview_url: 'https://img10.joyreactor.cc/prev1.jpg',
        width: 100,
        height: 200,
      },
    ],
    total_pages: 5,
    title: 'JR Meta',
    tags: ['b'],
  }
}

function jrStubFetch(searchPayload: Record<string, unknown>): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/tags/autocomplete')) {
      return Promise.resolve({ ok: true, json: async () => [] })
    }
    if (u.includes('/api/content-mgmt/search/joyreactor-gallery')) {
      return Promise.resolve({ ok: true, json: async () => jrGalleryMeta() })
    }
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: true, json: async () => searchPayload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('ContentSearch.vue SITE_MAP: joyreactor → jr (T4)', () => {
  it('site_key joyreactor → _source "jr", fetchJoyreactorGallery вызван, pageUrls заполнены', async () => {
    const jrPayload = {
      results: {
        joyreactor: {
          results: [
            {
              id: 3001,
              preview_url: 'https://img10.joyreactor.cc/prev.jpg',
              file_url: 'https://img10.joyreactor.cc/img.jpg',
              file_count: 5,
              title: 'JR Post',
              tags: ['a'],
            },
          ],
          total: 1,
        },
      },
      cat_colors: {},
    }
    const fn = jrStubFetch(jrPayload)
    const { wrapper, state } = mountCsJr()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('jr')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    // открываем лайтбокс по JR-карточке
    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    expect(lbOpen).toHaveBeenCalledTimes(1)
    const items = lbOpen.mock.calls[0][1] as Array<{ _source: string; _sourceSite: string; path: string }>
    expect(items[0]._source).toBe('jr')
    expect(items[0]._sourceSite).toBe('JoyReactor')
    // lightbox path для JR-файла берёт file_url (buildLightboxPath :344-345)
    expect(items[0].path).toBe('https://img10.joyreactor.cc/img.jpg')

    // watch → fetchJoyreactorGallery → эндпоинт joyreactor-gallery
    const urls = fn.mock.calls.map((c: unknown[]) => String(c[0]))
    expect(urls.some(u => u.includes('/api/content-mgmt/search/joyreactor-gallery?id=3001'))).toBe(true)

    // ответ галереи применён к item (pageUrls из meta.pages)
    const file = (state.data[0] as Record<string, unknown>)
    expect(file._pageUrls).toEqual(['https://img10.joyreactor.cc/p1.jpg'])
    expect(file._numPages).toBe(5)

    wrapper.unmount()
  })

  it('regression: rule34/danbooru/nhentai/plugin — маппинг SITE_MAP и фолбэк не сломаны', async () => {
    const multiPayload = {
      results: {
        joyreactor: { results: [{ id: 3101, file_url: 'https://img10.joyreactor.cc/j.jpg' }], total: 1 },
        rule34: { results: [{ id: 3102, file_url: 'https://r34.com/f.jpg' }], total: 1 },
        danbooru: { results: [{ id: 3103, file_url: 'https://dan.com/f.jpg' }], total: 1 },
        nhentai: { results: [{ id: 3104, mid: 44, file_url: 'https://t.nhentai.net/galleries/44/thumb.jpg' }], total: 1 },
        myplugin: { results: [{ id: 3105, url: 'https://plugin.example/g' }], total: 1 },
      },
      cat_colors: {},
    }
    jrStubFetch(multiPayload)
    const { wrapper } = mountCsJr()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('multi')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    const items = lbOpen.mock.calls[0][1] as Array<{ _source: string; path: string }>
    const sources = items.map(i => i._source)
    expect(sources).toEqual(['jr', 'r34', 'dan', 'nhentai', 'myplugin'])
    // прежнее поведение: nhentai не трогаем, path из file_url
    expect(items[3].path).toBe('https://t.nhentai.net/galleries/44/thumb.jpg')
    // фолбэк `|| siteKey` для записи без SITE_MAP — как раньше, без краха
    expect(items[4]._source).toBe('myplugin')

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── Б7а: цветные чипы тегов на карточках ───────────────────────

async function mountWithPayload(payload: Record<string, unknown>): Promise<VueWrapper> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: true, json: async () => payload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)

  const wrapper = mountCs()
  await flushPromises()
  await wrapper.find('.cs-input').setValue('tags')
  await wrapper.find('.cs-search-btn').trigger('click')
  await flushPromises()
  return wrapper
}

function inlineStyle(el: Element): string {
  return (el as HTMLElement).style.cssText
}

/** Whitespace-insensitive compare: happy-dom reformats `rgba(1,2,3,0.5)` on read. */
function squash(value: string): string {
  return value.replace(/\s+/g, '')
}

/**
 * DECLARED paint of an element — the object `:style` bound to it, read off the
 * vnode. This is the same move the CSS-artefact suites make when they read a
 * declaration from the stylesheet instead of from paint: the assertion is about
 * what the component DECLARED, never about what a renderer did with it.
 *
 * WHY IT MOVED OFF THE CSSOM (happy-dom 21.0.4). `-webkit-text-stroke` is a
 * vendor shorthand. happy-dom 20 kept it under `style.WebkitTextStroke` (and
 * never serialized it into `cssText` — see LightboxPanel.test.ts); happy-dom 21
 * drops vendor-prefixed properties AND their longhands at parse time, so
 * `cssText`, `getPropertyValue('-webkit-text-stroke')`,
 * `getPropertyValue('-webkit-text-stroke-width'/'-color')` and even the `style`
 * ATTRIBUTE all come back empty. The declaration itself is unchanged — the
 * object `chipPaint()` returns still carries `WebkitTextStroke` — so the vnode
 * props are the only place left that holds what the component declared.
 */
function declaredStyle(el: Element): Record<string, string> {
  const vnode = (el as unknown as { __vnode?: { props?: { style?: unknown } } }).__vnode
  const style = vnode?.props?.style
  return style && typeof style === 'object' ? (style as Record<string, string>) : {}
}

function strokeOf(el: Element): string {
  return declaredStyle(el)['WebkitTextStroke'] ?? ''
}

describe('ContentSearch.vue accent tag chips', () => {
  it('renders at most 5 chips total, identity first, with no category labels and no +N marker', async () => {
    const wrapper = await mountWithPayload({
      results: {
        rule34: {
          results: [
            {
              id: 3003,
              preview_url: 'https://example.com/p.jpg',
              file_count: 1,
              tags_by_category: {
                artist: ['alpha_artist'],
                general: ['beta_general', 'gamma_general', 'delta_general', 'epsilon_general'],
                meta: ['highres'],
              },
            },
          ],
          total: 1,
        },
      },
      cat_colors: {},
    })

    const chips = wrapper.findAll('button.cs-tag-chip')
    expect(chips).toHaveLength(5)
    expect(wrapper.find('.cs-tag-group-label').exists()).toBe(false)
    expect(wrapper.find('.cs-tag-more').exists()).toBe(false)
    // identity first, then payload-order general tags (frequencies endpoint 404)
    expect(chips.map(c => c.text())).toEqual([
      'alpha_artist',
      'beta_general',
      'gamma_general',
      'delta_general',
      'epsilon_general',
    ])
    expect(chips[0]!.attributes('data-category')).toBe('artist')
    expect(chips[1]!.attributes('data-category')).toBe('general')
    // meta is excluded from chips
    expect(chips.some(c => c.text() === 'highres')).toBe(false)

    // chip click selects the TAG (toggles aria-pressed) and does not open the card
    expect(chips[0]!.attributes('aria-pressed')).toBe('false')
    await chips[0]!.trigger('click')
    expect(chips[0]!.attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('.cs-card').attributes('data-sfw-mask')).toBe('false')

    wrapper.unmount()
  })

  it('paints an artist chip with its category colour and a neutral uncategorized chip', async () => {
    const wrapper = await mountWithPayload({
      results: {
        rule34: {
          results: [
            {
              id: 3004,
              preview_url: 'https://example.com/p.jpg',
              file_count: 1,
              tags_by_category: { artist: ['a'], uncategorized: ['x'] },
            },
          ],
          total: 1,
        },
      },
      cat_colors: {},
    })

    const artistChip = wrapper.find('button.cs-tag-chip[data-category="artist"]')
    const uncatChip = wrapper.find('button.cs-tag-chip[data-category="uncategorized"]')
    expect(artistChip.exists()).toBe(true)
    expect(uncatChip.exists()).toBe(true)

    // 2026-11-09: a chip at REST is the muted pair from `shared/tagChipStyle.ts`
    // — 55% of the chroma and 55% of the wash — so the literals are read off the
    // helper rather than restated here. Both states clear 4.5:1; see
    // `TagSelect.test.ts` for the table.
    const REST_ARTIST = tagChipWash('#ff4444', false, 0.08)
    const chipStyleText = inlineStyle(artistChip.element)
    expect(squash(chipStyleText)).toContain(squash(REST_ARTIST.background))
    expect(chipStyleText).toMatch(/#d56e6e|213,\s*110,\s*110/)
    expect(strokeOf(artistChip.element)).toBe(REST_ARTIST.WebkitTextStroke)

    const uncatChipStyle = inlineStyle(uncatChip.element)
    expect(uncatChipStyle).not.toMatch(/rgba\(/)
    expect(strokeOf(uncatChip.element)).toBe('')

    wrapper.unmount()
  })

  it('uses a cat_colors override before the fallback palette', async () => {
    const wrapper = await mountWithPayload({
      results: {
        rule34: {
          results: [
            {
              id: 3005,
              preview_url: 'https://example.com/p.jpg',
              file_count: 1,
              tags_by_category: { series: ['saga'] },
            },
          ],
          total: 1,
        },
      },
      cat_colors: { series: '#ffaa00' },
    })

    const chip = wrapper.find('button.cs-tag-chip[data-category="series"]')
    expect(chip.exists()).toBe(true)
    const REST_ORANGE = tagChipWash('#ffaa00', false, 0.08)
    const chipStyleText = inlineStyle(chip.element)
    expect(squash(chipStyleText)).toContain(squash(REST_ORANGE.background))
    expect(strokeOf(chip.element)).toBe(REST_ORANGE.WebkitTextStroke)

    wrapper.unmount()
  })

  it('falls back to #888 for a category with no colour entry, without crashing', async () => {
    const wrapper = await mountWithPayload({
      results: {
        rule34: {
          results: [
            {
              id: 3006,
              preview_url: 'https://example.com/p.jpg',
              file_count: 1,
              tags_by_category: { mystery: ['zzz'] },
            },
          ],
          total: 1,
        },
      },
      cat_colors: {},
    })

    // `#888888` has no chroma to give up, so both states share the ink; only the
    // wash and the `aria-pressed` ring/weight distinguish them.
    const REST_GREY = tagChipWash('#888888', false, 0.08)
    const chip = wrapper.find('button.cs-tag-chip[data-category="mystery"]')
    expect(chip.exists()).toBe(true)
    const chipStyleText = inlineStyle(chip.element)
    expect(squash(chipStyleText)).toContain(squash(REST_GREY.background))
    expect(chipStyleText).toMatch(/#888/)
    expect(strokeOf(chip.element)).toBe(REST_GREY.WebkitTextStroke)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── JR выдача в лайтбокс: фото/видео/гиф (buildLightboxPath) ────
//
// Бэкенд в search-результате для видео-постов отдаёт битый file_url
// (/pics/post/full/*.webm — настоящий URL в /pics/post/webm/ доступен
// только через joyreactor-gallery). buildLightboxPath для jr должен
// в default-режиме отдавать ПОСТЕР (preview_url), а не битое видео;
// фото и гифы (рендерятся как <img>) — file_url как есть.
// ═══════════════════════════════════════════════════════════════

describe('ContentSearch.vue JR выдача в лайтбокс: фото/видео/гиф', () => {
  async function openLbForJr(payload: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    jrStubFetch(payload)
    const { wrapper } = mountCsJr()
    await flushPromises()
    await wrapper.find('.cs-input').setValue('jr')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()
    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()
    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    const items = lbOpen.mock.calls[0][1] as Array<Record<string, unknown>>
    wrapper.unmount()
    return items
  }

  function jrPayload(fileUrl: string, previewUrl: string): Record<string, unknown> {
    return {
      results: {
        joyreactor: {
          results: [{ id: 3201, preview_url: previewUrl, file_url: fileUrl, file_count: 1, tags: ['a'] }],
          total: 1,
        },
      },
      cat_colors: {},
    }
  }

  it('video-пост: path = file_url (битый webm), постер уходит в _poster (Wave B)', async () => {
    const items = await openLbForJr(jrPayload(
      'https://img10.joyreactor.cc/pics/post/full/slug-123.webm',
      'https://img10.joyreactor.cc/pics/post/static/slug-123.jpeg',
    ))
    // Wave B: лайтбокс пробует file_url (он битый → jr-video-error → фолбэк
    // joyreactor-gallery c настоящим /pics/post/webm/), постер сохраняем в _poster
    expect(items[0].path).toBe('https://img10.joyreactor.cc/pics/post/full/slug-123.webm')
    expect(items[0]._poster).toBe('https://img10.joyreactor.cc/pics/post/static/slug-123.jpeg')
    expect(items[0]._gid).toBe(3201)
  })

  it('gif-пост: path = file_url (.gif, рендерится как <img>, браузер анимирует)', async () => {
    const items = await openLbForJr(jrPayload(
      'https://img10.joyreactor.cc/pics/post/full/slug-456.gif',
      'https://img10.joyreactor.cc/pics/post/slug-456.gif',
    ))
    expect(items[0].path).toBe('https://img10.joyreactor.cc/pics/post/full/slug-456.gif')
  })

  it('фото-пост: path = file_url (.jpg)', async () => {
    const items = await openLbForJr(jrPayload(
      'https://img10.joyreactor.cc/pics/post/full/slug-789.jpg',
      'https://img10.joyreactor.cc/pics/post/slug-789.jpg',
    ))
    expect(items[0].path).toBe('https://img10.joyreactor.cc/pics/post/full/slug-789.jpg')
  })

  it('video-пост без preview_url: path = file_url, _poster пустой, без краха (Wave B)', async () => {
    const items = await openLbForJr(jrPayload(
      'https://img10.joyreactor.cc/pics/post/full/slug-111.webm',
      '',
    ))
    expect(items[0].path).toBe('https://img10.joyreactor.cc/pics/post/full/slug-111.webm')
    expect(items[0]._poster).toBe('')
  })
})
/* ════════════════════════════════════════════════════════════════════════════════════════════════════ */
// ── Wave B: jr-video-error фолбэк (сброс _galleryFetched + повторный fetchJoyreactorGallery) ──
/* ════════════════════════════════════════════════════════════════════════════════════════════════════ */

describe('ContentSearch.vue Wave B: jr-video-error фолбэк', () => {
  it('jr-video-error → _galleryFetched=false + повторный fetchJoyreactorGallery', async () => {
    const jrPayloadVideo = {
      results: {
        joyreactor: {
          results: [
            {
              id: 3301,
              preview_url: 'https://img10.joyreactor.cc/prev.jpg',
              file_url: 'https://img10.joyreactor.cc/pics/post/full/slug-3301.webm',
              file_count: 5,
              tags: ['a'],
            },
          ],
          total: 1,
        },
      },
      cat_colors: {},
    }
    const fn = jrStubFetch(jrPayloadVideo)
    const { wrapper, state } = mountCsJr()
    await flushPromises()
    await wrapper.find('.cs-input').setValue('jr')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()
    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    const galleryCalls = () => fn.mock.calls.filter(c => String(c[0]).includes('joyreactor-gallery')).length
    expect(galleryCalls()).toBe(1)

    const file = state.data[0] as Record<string, unknown>
    // первый fetch прошёл → галерея применена
    expect(file._pageUrls).toEqual(['https://img10.joyreactor.cc/p1.jpg'])

    // лайтбокс сообщает: видео не загрузилось (битый file_url)
    document.dispatchEvent(new CustomEvent('jr-video-error', { detail: { gid: 3301, file } }))
    await flushPromises()

    expect(file._galleryFetched).toBe(false)
    expect(galleryCalls()).toBe(2)
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── Wave F: JR download mode files/set (диалог выбора) ──────────
//
// downloadJoyreactor (:661):
//   file_count <= 2 → сразу POST mode='files' (без диалога)
//   3+ файлов → модальный диалог «по одному» vs «set» (+ отмена)
//   POST body: { id, title, tags, mode } — mode 'files' | 'set'
//   console.log заменён на notify() + pollTask() (паттерн useDownload)
// Диалог телепортится в document.body (Teleport to="body", как Lightbox).
// ═══════════════════════════════════════════════════════════════

/** flushPromises под fake timers НЕ работает (setTimeout) — только микротаски */
async function flushMicrotasks(times = 12): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

/** jrStubFetch + download-joyreactor (task_id) + task-статус (completed) */
function jrDlStubFetch(
  searchPayload: Record<string, unknown>,
  galleryMeta: Record<string, unknown> = { ...jrGalleryMeta(), title: 'JR Post 3501', tags: ['a'] },
): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/tags/autocomplete')) {
      return Promise.resolve({ ok: true, json: async () => [] })
    }
    if (u.includes('/api/content-mgmt/search/joyreactor-gallery')) {
      return Promise.resolve({ ok: true, json: async () => galleryMeta })
    }
    if (u.includes('/api/content-mgmt/search/download-joyreactor')) {
      return Promise.resolve({ ok: true, json: async () => ({ task_id: 'task-jr-1' }) })
    }
    if (u.includes('/api/content-mgmt/search/task/')) {
      return Promise.resolve({ ok: true, json: async () => ({ status: 'completed', result: { count: 3 } }) })
    }
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: true, json: async () => searchPayload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function jrPayload(files: number, id = 3501): Record<string, unknown> {
  return {
    results: {
      joyreactor: {
        results: [
          {
            id,
            preview_url: 'https://img10.joyreactor.cc/prev.jpg',
            file_url: 'https://img10.joyreactor.cc/img.jpg',
            file_count: files,
            title: 'JR Post ' + id,
            tags: ['a'],
          },
        ],
        total: 1,
      },
    },
    cat_colors: {},
  }
}

/** Открыть лайтбокс по первой JR-карточке; вернуть items + onDownload-колбэк */
async function openJrLb(fn: ReturnType<typeof vi.fn>, wrapper: VueWrapper): Promise<{
  items: Array<Record<string, unknown>>
  onDownload: (f: Record<string, unknown>) => void
}> {
  await wrapper.find('.cs-input').setValue('jr')
  await wrapper.find('.cs-search-btn').trigger('click')
  await flushPromises()
  await wrapper.findAll('.cs-card')[0].trigger('click')
  await flushPromises()
  const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
  return {
    items: lbOpen.mock.calls[0][1] as Array<Record<string, unknown>>,
    onDownload: lbOpen.mock.calls[0][2].onDownload as (f: Record<string, unknown>) => void,
  }
}

/** Тела всех POST-вызовов download-joyreactor */
function dlBodies(fn: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return fn.mock.calls
    .filter(c => String(c[0]).includes('download-joyreactor'))
    .map(c => JSON.parse(String((c[1] as { body: string }).body)) as Record<string, unknown>)
}

function dialogOverlay(): Element | null {
  return document.body.querySelector('.cs-jr-overlay')
}

describe('ContentSearch.vue Wave F: JR download mode files/set', () => {
  it('1-2 файла: без диалога, сразу POST mode=files', async () => {
    // галерея не должна раздуть file_count: pages=[] → _numPages остаётся 2
    const fn = jrDlStubFetch(jrPayload(2), { pages: [], total_pages: 2 })
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)
    expect(items[0]._numPages).toBe(2)

    // fake timers ДО POST, чтобы setInterval из pollTask не утёк в реальное время
    vi.useFakeTimers()
    try {
      onDownload(items[0])
      await flushMicrotasks()
      expect(dlBodies(fn)).toEqual([{ id: 3501, title: 'JR Post 3501', tags: 'a', mode: 'files' }])
      expect(dialogOverlay()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  it('3+ файла: диалог показан, POST ещё не отправлен', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)

    onDownload(items[0])
    await flushPromises()

    const overlay = dialogOverlay()
    expect(overlay).not.toBeNull()
    expect(overlay!.textContent).toContain('Скачать по одному')
    expect(overlay!.textContent).toContain('Скачать как set')
    expect(dlBodies(fn).length).toBe(0)
    wrapper.unmount()
  })

  it('выбор «по одному» → POST mode=files, диалог закрыт', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)
    onDownload(items[0])
    await flushPromises()

    const btn = Array.from(document.body.querySelectorAll('.cs-jr-dialog-btn'))
      .find(b => b.textContent!.includes('по одному'))!
    vi.useFakeTimers()
    try {
      ;(btn as HTMLButtonElement).click()
      await flushMicrotasks()
      expect(dlBodies(fn)).toEqual([{ id: 3501, title: 'JR Post 3501', tags: 'a', mode: 'files' }])
      expect(dialogOverlay()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  it('выбор «set» → POST mode=set, диалог закрыт', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)
    onDownload(items[0])
    await flushPromises()

    const btn = Array.from(document.body.querySelectorAll('.cs-jr-dialog-btn'))
      .find(b => b.textContent!.includes('set'))!
    vi.useFakeTimers()
    try {
      ;(btn as HTMLButtonElement).click()
      await flushMicrotasks()
      expect(dlBodies(fn)).toEqual([{ id: 3501, title: 'JR Post 3501', tags: 'a', mode: 'set' }])
      expect(dialogOverlay()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  it('отмена → без POST, диалог закрыт', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)
    onDownload(items[0])
    await flushPromises()

    ;(document.body.querySelector('.cs-jr-dialog-cancel') as HTMLButtonElement).click()
    await flushPromises()

    expect(dlBodies(fn).length).toBe(0)
    expect(dialogOverlay()).toBeNull()
    wrapper.unmount()
  })

  it('клик по фону и Esc закрывают диалог без POST', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)

    // клик по фону (.self на overlay)
    onDownload(items[0])
    await flushPromises()
    ;(document.body.querySelector('.cs-jr-overlay') as HTMLElement).click()
    await flushPromises()
    expect(dialogOverlay()).toBeNull()
    expect(dlBodies(fn).length).toBe(0)

    // Esc внутри диалога (keydown.esc.stop на .cs-jr-dialog)
    onDownload(items[0])
    await flushPromises()
    const dialog = document.body.querySelector('.cs-jr-dialog') as HTMLElement
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(dialogOverlay()).toBeNull()
    expect(dlBodies(fn).length).toBe(0)
    wrapper.unmount()
  })

  it('завершение таска → notify progress/успеха (pollTask), выбор set', async () => {
    const fn = jrDlStubFetch(jrPayload(5))
    const wrapper = mountCsJr().wrapper
    await flushPromises()
    const { items, onDownload } = await openJrLb(fn, wrapper)
    onDownload(items[0])
    await flushPromises()

    const btn = Array.from(document.body.querySelectorAll('.cs-jr-dialog-btn'))
      .find(b => b.textContent!.includes('set'))!

    vi.useFakeTimers()
    try {
      ;(btn as HTMLButtonElement).click()
      await flushMicrotasks()
      expect(dlBodies(fn)).toEqual([{ id: 3501, title: 'JR Post 3501', tags: 'a', mode: 'set' }])
      expect(mockNotify).toHaveBeenCalledWith('Download started', 'info')

      // интервал 2000ms → статус completed (count: 3) → success
      await vi.advanceTimersByTimeAsync(2000)
      expect(mockNotify).toHaveBeenCalledWith('3 files — JR Post 3501', 'success')
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── C3: guard window.Lb?.open (в SPA content-mgmt lightbox.js не грузится) ──

describe('ContentSearch.vue lightbox guard (C3)', () => {
  it('клик по карточке без window.Lb → лайтбокс не открывается, нет исключения', async () => {
    stubFetch()
    ;(window as unknown as { Lb?: unknown }).Lb = undefined
    ;(window as unknown as { __lbState?: unknown }).__lbState = undefined
    const wrapper = mountCs()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('test')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    // без guard здесь был бы TypeError: Cannot read properties of undefined (reading 'open')
    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.cs-card').length).toBeGreaterThan(0)
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── D1: фронт-гейт download — data-атрибуты #app → onDownload в lbOpts ──

describe('ContentSearch.vue D1: фронт-гейт download (data-role #app)', () => {
  function setShellAuth(role: string, permissions?: string): void {
    installShell(role, permissions)
  }

  async function openLb(wrapper: VueWrapper): Promise<void> {
    await wrapper.find('.cs-input').setValue('r34')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()
    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()
  }

  function lbOpts(): Record<string, unknown> {
    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    return lbOpen.mock.calls[0][2] as Record<string, unknown>
  }

  function lbLabel(opts: Record<string, unknown>): string {
    const fn = opts.downloadLabelFn as (file: unknown) => string
    return fn({ _sourceSite: 'Danbooru' })
  }

  it('user (data-role=user) → device onDownload (прямой anchor, preset ON)', async () => {
    setShellAuth('user')
    stubFetch()
    resetDownloadGatesState()
    const wrapper = mountCs()
    await flushPromises()
    await openLb(wrapper)
    const opts = lbOpts()
    expect(opts.onDownload).toBeTypeOf('function')
    expect(lbLabel(opts)).toBe('Download to this device')
    wrapper.unmount()
  })

  it('moderator с явным download:false → device onDownload (server закрыт, preset ON)', async () => {
    setShellAuth('moderator', '{"view":true,"search":true,"tag":true,"download":false}')
    stubFetch()
    resetDownloadGatesState()
    const wrapper = mountCs()
    await flushPromises()
    await openLb(wrapper)
    const opts = lbOpts()
    expect(opts.onDownload).toBeTypeOf('function')
    expect(lbLabel(opts)).toBe('Download to this device')
    wrapper.unmount()
  })

  it('admin → server onDownload присутствует', async () => {
    setShellAuth('admin')
    stubFetch()
    resetDownloadGatesState()
    const wrapper = mountCs()
    await flushPromises()
    await openLb(wrapper)
    const opts = lbOpts()
    expect(opts.onDownload).toBeTypeOf('function')
    expect(lbLabel(opts)).toBe('Download from Danbooru')
    wrapper.unmount()
  })

  it('нет #app (шелл не сказал роль) → НИЧЕГО не показываем (fail-closed)', async () => {
    installShell(null)
    stubFetch()
    resetDownloadGatesState()
    const wrapper = mountCs()
    await flushPromises()
    await openLb(wrapper)
    const opts = lbOpts()
    // «пейлоад не пришёл» больше не читается как «можно»: ни серверной, ни
    // девайсной кнопки. Настоящий гейт — бэкенд, но показывать нечего.
    expect(opts.onDownload).toBeUndefined()
    expect(opts.downloadLabelFn).toBeUndefined()
    wrapper.unmount()
  })

  it('user + presetOFF → onDownload отсутствует полностью', async () => {
    setShellAuth('user')
    stubFetch({
      download_device_preset: { user: false, moderator: true, admin: true, god: true },
      download_server_roles: ['moderator', 'admin', 'god'],
    })
    resetDownloadGatesState()
    const wrapper = mountCs()
    await flushPromises()
    await openLb(wrapper)
    const opts = lbOpts()
    expect(opts.onDownload).toBeUndefined()
    expect(opts.downloadLabelFn).toBeUndefined()
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── GAP-5: fetchPluginGallery/fetchJoyreactorGallery сохраняют ──
// ── _tagsByCategory (зеркало NH-пути): известные теги держат ────
// ── категорию, новые уходят в uncategorized (панель кажет flat). ─

function gap5StubFetch(
  searchPayload: Record<string, unknown>,
  galleryMeta: Record<string, unknown>,
): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/tags/autocomplete')) {
      return Promise.resolve({ ok: true, json: async () => [] })
    }
    if (u.includes('/api/content-mgmt/search/joyreactor-gallery')) {
      return Promise.resolve({ ok: true, json: async () => galleryMeta })
    }
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({ ok: true, json: async () => searchPayload })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('GAP-5 ContentSearch gallery fetches preserve _tagsByCategory', () => {
  it('joyreactor-gallery: известный тег держит категорию, новый → uncategorized', async () => {
    gap5StubFetch(
      {
        results: {
          joyreactor: {
            results: [
              {
                id: 3001,
                preview_url: 'https://img10.joyreactor.cc/prev.jpg',
                file_url: 'https://img10.joyreactor.cc/img.jpg',
                file_count: 5,
                title: 'JR Post',
                tags: ['a'],
                tags_by_category: { artist: ['a'] },
              },
            ],
            total: 1,
          },
        },
        cat_colors: {},
      },
      {
        pages: [
          {
            image_url: 'https://img10.joyreactor.cc/p1.jpg',
            type: 'image',
            preview_url: 'https://img10.joyreactor.cc/prev1.jpg',
          },
        ],
        total_pages: 5,
        title: 'JR Meta',
        tags: ['a', 'b'],
      },
    )
    const { wrapper, state } = mountCsJr()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('jr')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    await wrapper.findAll('.cs-card')[0].trigger('click')
    await vi.waitFor(() => {
      const file = state.data[0] as unknown as Record<string, unknown>
      expect(file['_pageUrls']).toEqual(['https://img10.joyreactor.cc/p1.jpg'])
    })

    const file = state.data[0] as unknown as Record<string, unknown>
    expect(file['tags']).toBe('a, b')
    expect(file['_tagsByCategory']).toEqual({ artist: ['a'], uncategorized: ['b'] })

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════ */
// ── Danbooru CDN display proxy (/api/cdn) ───────────────────────
//
// cdn.donmai.us is IP-blocked for direct browser fetches, so card <img>
// and lightbox items on Danbooru-CDN hosts are rewritten to
// /api/cdn?url=<encoded> (server fetches with the outbound proxy).
// R34 api-cdn URLs stay direct; local /api/* paths untouched.

const DAN_PREVIEW = 'https://cdn.donmai.us/sample/ab/cd/s.jpg'
const DAN_FILE = 'https://cdn.donmai.us/original/ab/cd/f.png'
const R34_PREVIEW = 'https://api-cdn.rule34.xxx/thumbnails/4101.jpg'
const R34_FILE = 'https://api-cdn.rule34.xxx/images/4101.png'

function cdnStubFetch(): ReturnType<typeof vi.fn> {
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/content-mgmt/search/download-async')) {
      return Promise.resolve({ ok: true, json: async () => ({ task_id: 'cdn-task' }) })
    }
    if (u.includes('/api/content-mgmt/search/task/')) {
      return Promise.resolve({ ok: true, json: async () => ({ status: 'running' }) })
    }
    if (u.includes('/api/content-mgmt/search')) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          results: {
            rule34: {
              results: [{ id: 4101, preview_url: R34_PREVIEW, file_url: R34_FILE, file_count: 1, tags: ['a'] }],
              total: 1,
            },
            danbooru: {
              results: [{ id: 4102, preview_url: DAN_PREVIEW, file_url: DAN_FILE, file_count: 1, tags: ['b'] }],
              total: 1,
            },
          },
          cat_colors: {},
        }),
      })
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('ContentSearch.vue Danbooru CDN proxy (/api/cdn)', () => {
  it('card <img>: Danbooru preview rewritten, R34 stays direct', async () => {
    cdnStubFetch()
    const wrapper = mountCs()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('cdn')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    const imgs = wrapper.findAll('.cs-card-thumb img')
    expect(imgs.length).toBe(2)
    expect(imgs[0].attributes('src')).toBe(R34_PREVIEW)
    expect(imgs[1].attributes('src')).toBe('/api/cdn?url=' + encodeURIComponent(DAN_PREVIEW))

    wrapper.unmount()
  })

  it('lightbox items: Danbooru file_url rewritten, R34 stays direct', async () => {
    cdnStubFetch()
    const { wrapper } = mountCsJr()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('cdn')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    expect(lbOpen).toHaveBeenCalledTimes(1)
    const items = lbOpen.mock.calls[0][1] as Array<{ _source: string; path: string }>
    expect(items.length).toBe(2)
    expect(items[0]._source).toBe('r34')
    expect(items[0].path).toBe(R34_FILE)
    expect(items[1]._source).toBe('dan')
    expect(items[1].path).toBe('/api/cdn?url=' + encodeURIComponent(DAN_FILE))

    wrapper.unmount()
  })

  // The backend fetches the URL itself, so it must receive the REAL CDN URL —
  // not `/api/cdn?url=…`, which made httpx die with "Request URL is missing an
  // 'http://' or 'https://' protocol" and made every Danbooru download fail.
  it('server download sends the unwrapped Danbooru URL to download-async', async () => {
    const fn = cdnStubFetch()
    const { wrapper } = mountCsJr()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('cdn')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    await wrapper.findAll('.cs-card')[0].trigger('click')
    await flushPromises()

    const lbOpen = (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open
    const items = lbOpen.mock.calls[0][1] as Array<Record<string, unknown>>
    const onDownload = lbOpen.mock.calls[0][2].onDownload as (f: Record<string, unknown>) => void

    vi.useFakeTimers()
    try {
      onDownload(items[1]) // Danbooru
      await flushMicrotasks()

      const bodies = fn.mock.calls
        .filter(c => String(c[0]).includes('download-async'))
        .map(c => JSON.parse(String((c[1] as { body: string }).body)) as Record<string, unknown>)
      expect(bodies).toHaveLength(1)
      expect(bodies[0].url).toBe(DAN_FILE)
      expect(bodies[0].source).toBe('dan')
    } finally {
      vi.useRealTimers()
    }

    wrapper.unmount()
  })
})
