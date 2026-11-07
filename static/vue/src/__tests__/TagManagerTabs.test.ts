import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'
import i18n from '../i18n'
import TagManagerView from '../content-mgmt/views/TagManagerView.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'

/* ═══════════════════════════════════════════════════════════════
 * TagManagerView после T08-сплита: тонкая оболочка + два таба.
 *
 * Оболочка владеет TagsSidebarPanel, TabSwitcher (проецируется в слот
 * активного таба) и состоянием ?mode=; FilesTab / ComicsTaggerTab
 * рендерят различное главное содержимое. Проверяем структурный
 * контракт: переключение mode рендерит корень ровно одного таба,
 * комиксы лениво грузятся при активации, URL остаётся синхронным.
 * Мок-идиома — как в TagManagerPageSize.test.ts (vi.stubGlobal fetch).
 * ═══════════════════════════════════════════════════════════════ */

const galleryCalls: string[] = []
const comicsListCalls: string[] = []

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

function comicItem(i: number) {
  return { id: i + 1, title: `Comic ${i + 1}`, cover: null, source: 'r34', page_count: 3 }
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
      return jsonResponse({ files: [galleryFile(0), galleryFile(1)], total: 2, page: 1, per_page: 30, pages: 1 })
    }
    if (u.startsWith('/api/categories')) return jsonResponse({ categories: [], members: {} })
    if (u.startsWith('/api/popular_tags')) return jsonResponse({ tags: [] })
    if (u.startsWith('/api/content-mgmt/files-without-tags')) return jsonResponse({ ok: true, files: [] })
    if (u.startsWith('/api/comics/list')) {
      comicsListCalls.push(u)
      return jsonResponse([comicItem(0), comicItem(1)])
    }
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

let wrapper: VueWrapper | null = null
let router: Router | null = null

/* Реальный MasonryWall в happy-dom падает на квирках окружения — рендерим
 * слот по item без masonry (как в TagManagerPageSize.test.ts). */
const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

/** localStorage в этом vitest-окружении отсутствует — ин-мемори заглушка. */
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

async function mountTagsPage(): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push('/tags')
  await router.isReady()
  const w = mount(TagManagerView, {
    global: { plugins: [i18n, router], stubs: { MasonryWall: MasonryWallStub } },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  galleryCalls.length = 0
  comicsListCalls.length = 0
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

describe('TagManagerView — структурный сплит табов', () => {
  it('дефолтный /tags рендерит FilesTab (.tm-files-panel) и не рендерит ComicsTaggerTab', async () => {
    wrapper = await mountTagsPage()

    expect(wrapper.find('.tm-files-panel').exists()).toBe(true)
    expect(wrapper.find('.tm-comics-panel').exists()).toBe(false)
    // Тулбар файлов с проекцией TabSwitcher на первом месте.
    expect(wrapper.find('.tm-toolbar .tm-tabs').exists()).toBe(true)
    // Masonry-сетка файлов отрендерилась (2 замоканных файла).
    expect(wrapper.findAll('.tm-card')).toHaveLength(2)
  })

  it('?mode=comics → рендерится ComicsTaggerTab, комиксы лениво грузятся, FilesTab исчезает', async () => {
    wrapper = await mountTagsPage()
    expect(comicsListCalls).toHaveLength(0)

    await router!.push('/tags?mode=comics')
    await flushPromises()

    expect(wrapper.find('.tm-comics-panel').exists()).toBe(true)
    expect(wrapper.find('.tm-files-panel').exists()).toBe(false)
    expect(wrapper.findAll('.tm-comic-card')).toHaveLength(2)
    // Ленивая загрузка комиксов сработала ровно при активации таба.
    expect(comicsListCalls).toHaveLength(1)
    // Файловая галерея НЕ перезапрашивалась при смене таба: два запроса на
    // монтировании (страница сетки + проба «Без тегов» с per_page=1) и ни
    // одного нового после переключения.
    expect(galleryCalls).toHaveLength(2)
  })

  it('клик по сегменту switcher' + 'а синхронизирует ?mode= и меняет активный таб', async () => {
    wrapper = await mountTagsPage()

    const comicsTabBtn = wrapper.findAll('.tm-tab')
      .find(b => b.text().trim() === i18n.global.t('cm.tags.comics'))
    expect(comicsTabBtn).toBeDefined()
    await comicsTabBtn!.trigger('click')
    await flushPromises()

    expect(router!.currentRoute.value.query.mode).toBe('comics')
    expect(wrapper.find('.tm-comics-panel').exists()).toBe(true)
    expect(wrapper.find('.tm-files-panel').exists()).toBe(false)

    const filesTabBtn = wrapper.findAll('.tm-tab')
      .find(b => b.text().trim() === i18n.global.t('cm.tags.files'))
    await filesTabBtn!.trigger('click')
    await flushPromises()

    expect(router!.currentRoute.value.query.mode).toBeUndefined()
    expect(wrapper.find('.tm-files-panel').exists()).toBe(true)
    expect(wrapper.find('.tm-comics-panel').exists()).toBe(false)
  })

  it('сайдбар тегов принадлежит оболочке и присутствует в обоих табах', async () => {
    wrapper = await mountTagsPage()
    expect(wrapper.find('.tm-tags-panel').exists()).toBe(true)

    await router!.push('/tags?mode=comics')
    await flushPromises()
    expect(wrapper.find('.tm-tags-panel').exists()).toBe(true)
  })
})
