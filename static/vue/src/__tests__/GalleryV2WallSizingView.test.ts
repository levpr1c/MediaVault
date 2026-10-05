import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'
import { WALL_SIZING_STORAGE_KEY } from '../mediavault/views/gallery-v2/v2WallSizing'

/* Сквозной путь модели размера стены: тулбар → оболочка (useV2Gallery) →
 * сцена → V2JustifiedWall, плюс переживание перезагрузки. Контракт самого
 * значения (v2WallSizing), сегмента LAYOUT (V2Toolbar) и сцены живут в
 * GalleryV2WallSizing.test.ts — здесь только то, что видно на экране.
 *
 * Условия достоверности: ширина контейнера подменена (happy-dom не считает
 * раскладку, а стена меряет себя через clientWidth) и выждано debounce
 * репака в 200 мс — идиома GalleryV2View.test.ts. */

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

async function settle(): Promise<void> {
  await nextTick()
  await new Promise((r) => setTimeout(r, 260))
  await nextTick()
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

/** Вид с наполненной сеткой: стене нужен непустой вход, иначе пакеру нечего мерить. */
async function mountLoaded(): Promise<VueWrapper> {
  const w = mount(GalleryV2View, { attachTo: document.body })
  await settle()
  const store = useGallery()
  store.items = [...ITEMS]
  store.total = ITEMS.length
  await settle()
  return w
}

/** Текущая модель размера по DOM стены (единственный носитель значения). */
function wallSizingOf(w: VueWrapper): string | undefined {
  return w.find('[data-wall="justified"]').attributes('data-sizing')
}

function pressed(w: VueWrapper, id: string): string | undefined {
  return w.find(`[data-testid="${id}"]`).attributes('aria-pressed')
}

/** Клик по кнопке LAYOUT внутри тулбара вида. */
async function clickLayout(w: VueWrapper, id: string): Promise<void> {
  await w.find('[data-testid="gv2-toolbar"]').find(`[data-testid="gv2-mode-${id}"]`).trigger('click')
  await settle()
}

/** Ширина бокса клетки из инлайн-стиля пакера (happy-dom не считает layout). */
function widthOf(el: Element): number {
  const m = (el.getAttribute('style') ?? '').match(/(?:^|;)\s*width\s*:\s*(-?[\d.]+)px/)
  if (!m) throw new Error(`нет width в px: "${el.getAttribute('style') ?? ''}"`)
  return Number(m[1])
}

/** Ширины клеток ПЕРВОГО ряда стены — то, чем две модели различаются зримо. */
function firstRowWidths(w: VueWrapper): number[] {
  return w
    .findAll('[role="row"]')[0]!
    .findAll('[role="gridcell"]')
    .map((c) => widthOf(c.element))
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

describe('GalleryV2View — выбор модели доходит до стены и переживает remount', () => {
  it('клик по Rows переключает data-sizing стены на rows и обратно', async () => {
    const w = await mountLoaded()
    expect(wallSizingOf(w)).toBe('fixed')

    await clickLayout(w, 'rows')
    expect(wallSizingOf(w)).toBe('rows')
    expect(pressed(w, 'gv2-mode-rows')).toBe('true')
    expect(pressed(w, 'gv2-mode-masonry')).toBe('false')
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBe('rows')

    await clickLayout(w, 'masonry')
    expect(wallSizingOf(w)).toBe('fixed')
    expect(pressed(w, 'gv2-mode-masonry')).toBe('true')
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBe('fixed')
    w.unmount()
  })

  it('перезагрузка: значение подхватывается из хранилища без клика', async () => {
    const first = await mountLoaded()
    await clickLayout(first, 'rows')
    expect(wallSizingOf(first)).toBe('rows')
    first.unmount()

    /* Новый экземпляр вида (перезагрузка) — тот же ключ на диске, ноль кликов. */
    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/')
    const again = await mountLoaded()
    expect(wallSizingOf(again)).toBe('rows')
    expect(pressed(again, 'gv2-mode-rows')).toBe('true')
    again.unmount()
  })

  it('мусор в хранилище не вскрывает невыбранную модель', async () => {
    localStorage.setItem(WALL_SIZING_STORAGE_KEY, 'bento')
    const w = await mountLoaded()
    expect(wallSizingOf(w)).toBe('fixed')
    expect(pressed(w, 'gv2-mode-masonry')).toBe('true')
    w.unmount()
  })

  it('Bento не сломан: ветка стора побеждает сохранённые ряды, и возврат их восстанавливает', async () => {
    localStorage.setItem(WALL_SIZING_STORAGE_KEY, 'rows')
    const w = await mountLoaded()
    const store = useGallery()
    expect(wallSizingOf(w)).toBe('rows')

    await clickLayout(w, 'bento')
    expect(store.layout).toBe('bento')
    expect(window.location.search).toContain('layout=bento')
    expect(w.find('[data-testid="gv2-grid-bento"]').exists()).toBe(true)
    expect(w.find('[data-wall="justified"]').exists()).toBe(false)
    /* Сегмент остаётся single-select даже при конфликте URL/хранилища. */
    expect(pressed(w, 'gv2-mode-bento')).toBe('true')
    expect(pressed(w, 'gv2-mode-rows')).toBe('false')
    expect(localStorage.getItem(WALL_SIZING_STORAGE_KEY)).toBe('rows')

    await clickLayout(w, 'rows')
    expect(store.layout).toBe('masonry')
    expect(wallSizingOf(w)).toBe('rows')
    w.unmount()
  })

  it('статусная строка называет модель, а не имя ветки стора', async () => {
    const w = await mountLoaded()
    const bar = (): string => w.find('[data-testid="gv2-statusbar"]').text()
    expect(bar()).toContain('layout fixed')
    await clickLayout(w, 'rows')
    expect(bar()).toContain('layout rows')
    expect(bar()).not.toContain('masonry')
    w.unmount()
  })

  /* Главный смысл кнопки — РАЗНИЦА В ГЕОМЕТРИИ, а не смена атрибута: в клетке
   * все боксы одной ширины, в рядах ширина выведена из AR каждой плитки. На тех
   * же трёх фикстурах (0.5 / 1.78 / 0.0) это обязано быть видно в инлайн-стиле
   * пакера, иначе кнопка переключает подпись, а не раскладку. */
  it('кнопка меняет геометрию ряда: клетка = ровные ширины, ряды = разные', async () => {
    const w = await mountLoaded()
    const cell = firstRowWidths(w)
    expect(cell.length).toBeGreaterThan(1)
    expect(new Set(cell).size).toBe(1)

    await clickLayout(w, 'rows')
    const row = firstRowWidths(w)
    expect(row.length).toBeGreaterThan(1)
    expect(new Set(row).size).toBeGreaterThan(1)

    await clickLayout(w, 'masonry')
    expect(new Set(firstRowWidths(w)).size).toBe(1)
    w.unmount()
  })
})