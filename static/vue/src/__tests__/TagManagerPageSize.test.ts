import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import TagManagerView from '../content-mgmt/views/TagManagerView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'

/* ═══════════════════════════════════════════════════════════════
 * Страница тегов (/tags): размер страницы по умолчанию.
 *
 * Историческая проблема: дефолт pageSize = 0 («All») рендерил ~2770
 * .tm-card и вешал браузер. Дефолт должен быть 30, при этом «All»
 * остаётся доступной опцией (кнопка-цикл 30→60→90→All) и сохранённый
 * в localStorage выбор '0' продолжает работать (пользователь явно
 * выбрал All — не отбираем у него его настройку).
 *
 * Пагинация серверная: view шлёт per_page (клампится ≤200, 0 = legacy All),
 * мок эмулирует серверный слайсинг — клиентский slice удалён.
 * ═══════════════════════════════════════════════════════════════ */

const TOTAL_FILES = 75 // > 30 и < 60+30 → однозначно различает 30 / All

const galleryCalls: string[] = []

function galleryFile(i: number) {
  return {
    path: `/media/file_${String(i).padStart(3, '0')}.jpg`,
    name: `file_${String(i).padStart(3, '0')}.jpg`,
    tags: '',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1_700_000_000 + i,
    fetched: false,
  }
}

/** fetchJson использует только resp.ok и resp.json(). */
function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => data } as unknown as Response
}

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/gallery')) {
      galleryCalls.push(u)
      // Сервер-верный мок: per_page 0 → всё, иначе срез (контракт routes/media.py).
      const perPage = Number(new URL(u, 'http://localhost').searchParams.get('per_page') ?? '30')
      const all = Array.from({ length: TOTAL_FILES }, (_, i) => galleryFile(i))
      const files = perPage > 0 ? all.slice(0, perPage) : all
      return jsonResponse({
        files,
        total: TOTAL_FILES,
        page: 1,
        per_page: perPage,
        pages: perPage > 0 ? Math.ceil(TOTAL_FILES / perPage) : 1,
      })
    }
    if (u.startsWith('/api/categories')) return jsonResponse({ categories: [], members: {} })
    if (u.startsWith('/api/popular_tags')) return jsonResponse({ tags: [] })
    if (u.startsWith('/api/content-mgmt/files-without-tags')) return jsonResponse({ ok: true, files: [] })
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

let wrapper: VueWrapper | null = null
let router: Router | null = null

/* Реальный MasonryWall в happy-dom падает на смене числа items (ResizeObserver/
 * getBoundingClientRect-квирки окружения, не продукта). Юнит здесь проверяет
 * логику page-size, а не раскладку — рендерим слот по item без masonry. */
const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

/** localStorage в этом vitest-окружении отсутствует — ин-мемори заглушка (как в AppHeader.test.ts). */
function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => void map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size },
  } as unknown as Storage
}

function ls(): Storage {
  return globalThis.localStorage
}

async function mountTagsPage(): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push('/tags')
  await router.isReady()
  const w = mount(TagManagerView, {
    global: { plugins: [i18n, router], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
  await flushPromises()
  return w
}

/** Кнопка цикла page-size: узкая tm-tool-btn с текстом All|30|60|90. */
function pageSizeButton(w: VueWrapper) {
  const btn = w.findAll('.tm-toolbar .tm-tool-btn--narrow')
    .find(b => ['All', '30', '60', '90'].includes(b.text().trim()))
  expect(btn, 'кнопка цикла page-size должна существовать').toBeDefined()
  return btn!
}

/** Значение query-параметра последнего /api/gallery запроса. */
function lastGalleryParam(name: string): string {
  const last = galleryCalls[galleryCalls.length - 1]
  expect(last, 'ожидается хотя бы один /api/gallery запрос').toBeDefined()
  return new URL(last!, 'http://localhost').searchParams.get(name) ?? ''
}

beforeEach(() => {
  galleryCalls.length = 0
  vi.stubGlobal('localStorage', makeMemoryStorage())
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TagManagerView — page size по умолчанию', () => {
  it('свежий localStorage → рендерится ровно 30 карточек (дефолт 30, не All)', async () => {
    wrapper = await mountTagsPage()
    const cards = wrapper.findAll('.tm-card')
    expect(cards.length).toBe(30)
  })

  it('сохранённый выбор "0" (All) в localStorage продолжает работать', async () => {
    ls().setItem('content_files_page_size', '0')
    wrapper = await mountTagsPage()
    const cards = wrapper.findAll('.tm-card')
    expect(cards.length).toBe(TOTAL_FILES)
  })

  it('кнопка-цикл идёт 30→60→90→All→30 (опции [0,30,60,90] не изменились)', async () => {
    wrapper = await mountTagsPage()
    const btn = pageSizeButton(wrapper)
    expect(btn.text().trim()).toBe('30')
    expect(wrapper.findAll('.tm-card').length).toBe(30)
    await btn.trigger('click')
    expect(pageSizeButton(wrapper).text().trim()).toBe('60')
    expect(lastGalleryParam('per_page')).toBe('60')
    await pageSizeButton(wrapper).trigger('click')
    expect(pageSizeButton(wrapper).text().trim()).toBe('90')
    expect(lastGalleryParam('per_page')).toBe('90')
    await pageSizeButton(wrapper).trigger('click')
    expect(pageSizeButton(wrapper).text().trim()).toBe('All')
    expect(lastGalleryParam('per_page')).toBe('0')
    expect(wrapper.findAll('.tm-card').length).toBe(TOTAL_FILES)
    await pageSizeButton(wrapper).trigger('click')
    expect(pageSizeButton(wrapper).text().trim()).toBe('30')
    expect(lastGalleryParam('per_page')).toBe('30')
    expect(wrapper.findAll('.tm-card').length).toBe(30)
  })
})
