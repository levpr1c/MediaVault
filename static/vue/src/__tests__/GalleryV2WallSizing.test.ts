import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import V2Toolbar from '../mediavault/views/gallery-v2/V2Toolbar.vue'
import V2GalleryStage from '../mediavault/views/gallery-v2/V2GalleryStage.vue'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'
import {
  WALL_SIZING_STORAGE_KEY,
  normalizeWallSizing,
  readStoredWallSizing,
  storeWallSizing,
} from '../mediavault/views/gallery-v2/v2WallSizing'

/* Контракт ветки `sizing: 'rows'` в стене выровненных рядов
 * (docs/gallery-v3-sizing.md §11): до этого пропа `sizing` не передавал НИКТО,
 * поэтому модель `rows` жила только под тестами. Здесь закрыты три звена —
 * значение на диске, третья кнопка LAYOUT и проп сцены; сквозной путь через
 * оболочку (тулбар → ref → сцена → стена) живёт в GalleryV2WallSizingView. */

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

function stubLayoutWidth(width: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => width,
    configurable: true,
  })
}

function restoreLayoutWidth(): void {
  if (realClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth)
}

const ITEMS: GalleryItem[] = [
  { path: 'gallery/a.jpg', name: 'a.jpg', tags: 'cat', type: 'image', width: 100, height: 200, mtime: 1 },
  { path: 'gallery/b.jpg', name: 'b.jpg', tags: 'cat', type: 'image', width: 160, height: 90, mtime: 2 },
  { path: 'gallery/c.jpg', name: 'c.jpg', tags: '', type: 'image', width: 0, height: 0, mtime: 3 },
]

function stubFetch(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: ITEMS, total: ITEMS.length, pages: 1 }) }
    }
    if (u.includes('/api/categories')) {
      return { ok: true, json: async () => ({ categories: [], members: {} }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function pressed(w: VueWrapper, id: string): string | undefined {
  return w.find(`[data-testid="${id}"]`).attributes('aria-pressed')
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  stubFetch()
  stubLayoutWidth(1200)
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  restoreLayoutWidth()
  document.body.innerHTML = ''
})

// ─── Контракт хранилища (идиома components/gallery/density.ts) ─────────────

describe('v2WallSizing — значение переживает перезагрузку', () => {
  it('normalize принимает только два значения модели', () => {
    expect(normalizeWallSizing('fixed')).toBe('fixed')
    expect(normalizeWallSizing('rows')).toBe('rows')
    for (const junk of [null, undefined, '', 'ROWS', 'masonry', 'bento', 0, 1, {}]) {
      expect(normalizeWallSizing(junk), String(junk)).toBeNull()
    }
  })

  it('чтение: отсутствует/мусор = fixed, записанное значение = само значение', () => {
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBeNull()
    expect(readStoredWallSizing()).toBe('fixed')
    localStorage.setItem(WALL_SIZING_STORAGE_KEY, 'rows')
    expect(readStoredWallSizing()).toBe('rows')
    localStorage.setItem(WALL_SIZING_STORAGE_KEY, 'widths-please')
    expect(readStoredWallSizing()).toBe('fixed')
  })

  it('запись дословная, и следующее чтение её видит (перезагрузка страницы)', () => {
    storeWallSizing('rows')
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBe('rows')
    expect(readStoredWallSizing()).toBe('rows')
    storeWallSizing('fixed')
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBe('fixed')
    expect(readStoredWallSizing()).toBe('fixed')
  })
})

// ─── Третья кнопка в группе LAYOUT ─────────────────────────────────────────

describe('V2Toolbar — LAYOUT из трёх моделей', () => {
  it('третья кнопка рендерится, подпись из i18n в обеих локалях', async () => {
    const w = mount(V2Toolbar, { props: { density: 'M' }, attachTo: document.body })
    await flushPromises()
    const ids = w
      .findAll('[data-testid^="gv2-mode-"]')
      .map((b) => b.attributes('data-testid'))
    expect(ids).toEqual(['gv2-mode-masonry', 'gv2-mode-rows', 'gv2-mode-bento'])
    expect(w.find('[data-testid="gv2-mode-rows"]').text()).toBe(i18n.global.t('mv.galleryV2.layoutRows'))
    expect(i18n.global.t('mv.galleryV2.layoutRows')).toBe('Rows')
    i18n.global.locale.value = 'ru'
    await nextTick()
    expect(w.find('[data-testid="gv2-mode-rows"]').text()).toBe('Ряды')
    i18n.global.locale.value = 'en'
    w.unmount()
  })

  it('активна ровно одна кнопка, и у Masonry дефолт — клетка', async () => {
    const w = mount(V2Toolbar, { props: { density: 'M' }, attachTo: document.body })
    await flushPromises()
    expect(['masonry', 'rows', 'bento'].map((id) => pressed(w, `gv2-mode-${id}`))).toEqual([
      'true',
      'false',
      'false',
    ])
    await w.setProps({ sizing: 'rows' })
    await nextTick()
    expect(['masonry', 'rows', 'bento'].map((id) => pressed(w, `gv2-mode-${id}`))).toEqual([
      'false',
      'true',
      'false',
    ])
    w.unmount()
  })

  it('Rows/Masonry эмятят update:sizing, Bento — нет (у bento нет модели размера)', async () => {
    const w = mount(V2Toolbar, { props: { density: 'M' }, attachTo: document.body })
    await flushPromises()
    await w.find('[data-testid="gv2-mode-rows"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:sizing')).toEqual([['rows']])
    await w.setProps({ sizing: 'rows' })
    await nextTick()
    await w.find('[data-testid="gv2-mode-masonry"]').trigger('click')
    await nextTick()
    expect(w.emitted('update:sizing')).toEqual([['rows'], ['fixed']])
    /* Bento переключает ветку стора и НЕ трогает преф вида: выбранная модель
     * обязана пережить уход в bento и возврат. */
    await w.setProps({ sizing: 'fixed' })
    await nextTick()
    await w.find('[data-testid="gv2-mode-bento"]').trigger('click')
    await flushPromises()
    expect(w.emitted('update:sizing')).toEqual([['rows'], ['fixed']])
    expect(useGallery().layout).toBe('bento')
    w.unmount()
  })

  it('смена ТОЛЬКО модели не перезапрашивает страницу (сетка не меняется)', async () => {
    const w = mount(V2Toolbar, { props: { density: 'M' }, attachTo: document.body })
    await flushPromises()
    const before = mockFetch.mock.calls.length
    await w.find('[data-testid="gv2-mode-rows"]').trigger('click')
    await flushPromises()
    expect(mockFetch.mock.calls.length).toBe(before)
    expect(useGallery().layout).toBe('masonry')
    expect(window.location.search).not.toContain('layout=')
    w.unmount()
  })
})

// ─── Сцена: единственное место, где sizing превращается в геометрию ──────────

describe('V2GalleryStage — sizing доходит до V2JustifiedWall', () => {
  it('дефолт сцены = клетка, переданный sizing = выбранная модель', () => {
    const fixed = mount(V2GalleryStage, {
      props: { items: ITEMS, density: 'M' },
      attachTo: document.body,
    })
    expect(fixed.find('[data-wall="justified"]').attributes('data-sizing')).toBe('fixed')
    fixed.unmount()
    const rows = mount(V2GalleryStage, {
      props: { items: ITEMS, density: 'M', sizing: 'rows' },
      attachTo: document.body,
    })
    expect(rows.find('[data-wall="justified"]').attributes('data-sizing')).toBe('rows')
    rows.unmount()
  })

  it('layout=bento рисует bento, и sizing на него не влияет', () => {
    const w = mount(V2GalleryStage, {
      props: { items: ITEMS, density: 'M', layout: 'bento', sizing: 'rows' },
      attachTo: document.body,
    })
    expect(w.find('[data-testid="gv2-grid-bento"]').exists()).toBe(true)
    expect(w.find('[data-wall="justified"]').exists()).toBe(false)
    w.unmount()
  })
})
