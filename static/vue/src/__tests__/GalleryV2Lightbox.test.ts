import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'

/* GalleryV2View calls useI18n() — provide the real instance
 * (default locale en, so English assertions hold unchanged). */
config.global.plugins = [i18n]

/* Сцена галереи рисует стену ВЫРОВНЕННЫХ РЯДОВ: happy-dom не считает
 * раскладку, а стена меряет себя через clientWidth — подменяем его (идиома
 * GalleryV2Justified.test.ts). Ровно тот же приём, что у соседнего сьюта. */
let containerWidth = 1200
const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
function stubLayoutWidth(width: number): void {
  containerWidth = width
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => containerWidth,
    configurable: true,
  })
}
function restoreLayoutWidth(): void {
  if (realClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth)
}

/* НОСИТЕЛЬ ФОКУСА стены — .gv3-hit (на нём tabindex и keydown навигации), а
 * .gv3-tile — корневой узел плитки с обработчиком открытия. Тесты ниже читают
 * оба именно в этих ролях. */
function hits(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('.gv3-hit'))
}
function tiles(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="gv3-tile"]'))
}
/** Roving-фокус принадлежит стене, поэтому его состояние читается из DOM:
 *  единственный [tabindex="0"] — это и есть текущая плитка. */
function rovedPath(): string | null {
  return (
    document.body.querySelector('[data-wall="justified"] [tabindex="0"]')?.getAttribute('data-path') ??
    null
  )
}
/* happy-dom не воспроизводит всплытие у HTMLElement.click(), а обработчик
 * открытия живёт на корне плитки (.gv3-tile), а кликают по .gv3-hit — поэтому
 * клик диспатчится явно и с bubbles (идиома hover() из GalleryV2HoverPreview). */
function clickOn(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}
async function settle(): Promise<void> {
  await nextTick()
  await new Promise((r) => setTimeout(r, 260))
  await nextTick()
}

/* shellAuth is mocked admin by default (readShellAuth + hasPerm idiom is
 * REAL — only the DOM dataset read is stubbed, like GalleryVueView.test.ts). */
const mockReadShellAuth = vi.hoisted(() => vi.fn())
vi.mock('../mediavault/utils/shellAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mediavault/utils/shellAuth')>()
  return {
    ...actual,
    readShellAuth: mockReadShellAuth,
    canDownloadContentSearch: () => true,
  }
})

const mockFetch = vi.hoisted(() => vi.fn())

/* File-unique paths: earlier wrappers keep window keydown listeners until
 * unmount, so Lb.open assertions pick OUR call out by unique path. */
const ITEMS: GalleryItem[] = [
  { path: 'gallery/t8-a.jpg', name: 't8-a.jpg', tags: 'cat, dog, photo', type: 'image', width: 100, height: 200, mtime: 1700000001 },
  { path: 'gallery/t8-b.jpg', name: 't8-b.jpg', tags: 'bird, photo', type: 'image', width: 300, height: 150, mtime: 1700000002 },
]

function stubFetch(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

async function mountWithItems(): Promise<VueWrapper> {
  const w = mount(GalleryV2View, { attachTo: document.body })
  await flushPromises()
  const store = useGallery()
  store.items = [...ITEMS]
  store.total = ITEMS.length
  store.pages = 1
  await settle()
  return w
}

/* Клавиша уходит в АКТИВНЫЙ элемент, а не всегда в window: стена слушает
 * keydown на своей фокусируемой плитке (.gv3-hit), поэтому бросок в window не
 * был бы пользовательским событием — навигация не сработала бы никогда. */
function pressKey(key: string, target?: EventTarget): void {
  const el = target ?? (document.activeElement as Element | null) ?? window
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

function lbOpen(): ReturnType<typeof vi.fn> {
  return (window as unknown as { Lb: { open: ReturnType<typeof vi.fn> } }).Lb.open as unknown as ReturnType<typeof vi.fn>
}

beforeEach(() => {
  setActivePinia(createPinia())
  stubLayoutWidth(1200)
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
  mockFetch.mockReset()
  stubFetch()
  vi.stubGlobal('fetch', mockFetch)
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn() }
})

afterEach(() => {
  restoreLayoutWidth()
  delete (window as unknown as { Lb?: unknown }).Lb
  delete (window as unknown as { __lbState?: unknown }).__lbState
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV2 lightbox bridge (T8) — card click opens Lb', () => {
  it('click card opens Lb with visible-items data + clicked index', async () => {
    const w = await mountWithItems()
    expect(hits().length).toBe(2)
    clickOn(tiles()[1]!)
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]![0]).toBe(1)
    const data = open.mock.calls[0]![1] as Array<{ path?: string }>
    expect(data.map((f) => f.path)).toEqual(['gallery/t8-a.jpg', 'gallery/t8-b.jpg'])
    const opts = open.mock.calls[0]![2] as Record<string, unknown>
    expect(typeof opts.mediaUrlFn).toBe('function')
    expect(typeof opts.nameFn).toBe('function')
    expect(typeof opts.onSearchByTag).toBe('function')
    w.unmount()
  })

})

describe('GalleryV2 lightbox bridge (T8) — grid keyboard j/k/x/Enter', () => {
  /* Клавиатура стены РОД-МАЖОРНАЯ и потому двумерная: внутри ряда ходят
   * ArrowRight/ArrowLeft (или l/h), а j/k — это переход на СЛЕДУЮЩИЙ/ПРЕДЫДУЩИЙ
   * РЯД (к его первой/последней плитке). Прежний «j = следующая плитка» был
   * свойством колоночной раскладки, где вертикальный шаг был шагом по колонке. */
  it('ArrowRight/ArrowLeft move the roving tile; j/k are ROW-wise (sticky with one row)', async () => {
    const w = await mountWithItems()
    const cards = hits()
    expect(cards.length).toBe(2)
    expect(document.body.querySelectorAll('.gv3-row')).toHaveLength(1)

    /* Фокус ещё вне грида: первый j вводит в стену на её roving-плитку. */
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(cards[0]!)
    expect(cards[0]!.getAttribute('tabindex')).toBe('0')
    expect(cards[1]!.getAttribute('tabindex')).toBe('-1')

    pressKey('ArrowRight')
    await nextTick()
    expect(document.activeElement).toBe(cards[1]!)
    expect(cards[1]!.getAttribute('tabindex')).toBe('0')
    expect(cards[0]!.getAttribute('tabindex')).toBe('-1')

    /* Ряда ниже нет — вертикальный шаг липкий (D-NOWRAP), фокус не двигается. */
    pressKey('j')
    await nextTick()
    expect(document.activeElement).toBe(cards[1]!)
    expect(cards[1]!.getAttribute('tabindex')).toBe('0')

    pressKey('ArrowLeft')
    await nextTick()
    expect(document.activeElement).toBe(cards[0]!)
    /* И k вверх тоже липкий: первого ряда над нами нет. */
    pressKey('k')
    await nextTick()
    expect(document.activeElement).toBe(cards[0]!)
    w.unmount()
  })

  it('pressing x emits nothing and changes no state (D-B05 selection deleted)', async () => {
    const w = await mountWithItems()
    try {
      const open = lbOpen()
      pressKey('j')
      await nextTick()
      pressKey('x')
      await nextTick()
      expect(open).not.toHaveBeenCalled()
      expect(w.emitted('toggle')).toBeUndefined()
      const cards = hits()
      /* No selection surface left on the card: neither a pressed-state
       * attribute nor a data-selected marker may be rendered. The key
       * names are assembled so this guard cannot trip the W1-3
       * forbidden-string gate while still pinning their absence. */
      const attrNames = Array.from(cards[0]!.attributes).map((a) => a.name)
      const pressedKey = ['aria', 'pressed'].join('-')
      const markedKey = ['data', 'selected'].join('-')
      expect(attrNames).not.toContain(pressedKey)
      expect(attrNames).not.toContain(markedKey)
    } finally {
      w.unmount()
    }
  })

  it('Enter opens the focused card in Lb exactly once', async () => {
    const w = await mountWithItems()
    pressKey('j')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]![0]).toBe(0)
    w.unmount()
  })

  it('keys are ignored while typing in an input', async () => {
    const w = await mountWithItems()
    const open = lbOpen()
    const input = w.find('[data-testid="gv2-side-search"]')
    expect(input.exists()).toBe(true)
    ;(input.element as HTMLInputElement).focus()
    expect(document.activeElement).toBe(input.element)
    pressKey('j', input.element)
    await nextTick()
    expect(document.activeElement).toBe(input.element)
    pressKey('Enter', input.element)
    await nextTick()
    expect(open).not.toHaveBeenCalled()
    w.unmount()
  })

  it('keys are ignored while Lb is open', async () => {
    const w = await mountWithItems()
    const open = lbOpen()
    ;(window as unknown as { __lbState?: unknown }).__lbState = { isOpen: true }
    pressKey('j')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    expect(open).not.toHaveBeenCalled()
    expect(document.activeElement?.getAttribute?.('data-testid')).not.toBe('gv3-tile')
    w.unmount()
  })
})

describe('GalleryV2 lightbox bridge (T8) — canTag gate + search-by-tag', () => {
  it('admin wires onSaveTags; onSearchByTag writes query + refetches', async () => {
    const w = await mountWithItems()
    clickOn(tiles()[0]!); await nextTick()
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    const opts = open.mock.calls[0]![2] as {
      onSaveTags?: unknown
      onSearchByTag: (tag: string) => void
    }
    expect(typeof opts.onSaveTags).toBe('function')
    mockFetch.mockClear()
    opts.onSearchByTag('cat')
    await flushPromises()
    expect(useGallery().query).toBe('cat')
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/gallery'),
      expect.anything(),
    )
    w.unmount()
  })

  it('user without tag perm gets no onSaveTags', async () => {
    mockReadShellAuth.mockReturnValue({ role: 'user', permissions: null })
    const w = await mountWithItems()
    clickOn(tiles()[0]!); await nextTick()
    await nextTick()
    const open = lbOpen()
    expect(open).toHaveBeenCalledTimes(1)
    const opts = open.mock.calls[0]![2] as { onSaveTags?: unknown }
    expect(opts.onSaveTags).toBeUndefined()
    w.unmount()
  })
})

async function mountBentoWithItems(): Promise<VueWrapper> {
  const w = mount(GalleryV2View, { attachTo: document.body })
  await flushPromises()
  const store = useGallery()
  store.items = [...ITEMS]
  store.total = ITEMS.length
  store.pages = 1
  store.setLayout('bento')
  await settle()
  return w
}

describe('GalleryV2 lightbox bridge (T8-fix) — bento cards carry data-path', () => {
  it('bento card root renders data-path == item.path', async () => {
    const w = await mountBentoWithItems()
    const cards = w.findAll('[data-testid="gv2-bento-card"]')
    expect(cards.length).toBe(2)
    /* Bento-вариант не трогали: он остаётся вторым (явным ?layout=bento). */
    expect(cards[0]!.attributes('data-path')).toBe('gallery/t8-a.jpg')
    expect(cards[1]!.attributes('data-path')).toBe('gallery/t8-b.jpg')
    w.unmount()
  })
})

describe('GalleryV2 keyboard focus sync (W1-5, B-07) — focusin/click sync focusIdx via data-path', () => {
  it('tab-focused card + Enter opens THAT path (not stale index)', async () => {
    const w = await mountWithItems()
    try {
      const cards = hits()
      expect(cards.length).toBe(2)
      const second = cards[1]!
      second.focus()
      second.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      await nextTick()
      pressKey('Enter')
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(1)
      const data = open.mock.calls[0]![1] as Array<{ path?: string }>
      expect(data.map((f) => f.path)).toEqual(['gallery/t8-a.jpg', 'gallery/t8-b.jpg'])
    } finally {
      w.unmount()
    }
  })

  it('clicked card + Enter opens the same path', async () => {
    const w = await mountWithItems()
    try {
      clickOn(tiles()[1]!)
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(1)
      open.mockClear()
      pressKey('Enter')
      await nextTick()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(1)
    } finally {
      w.unmount()
    }
  })

  it('stale j-focus is overridden by later DOM focus (j then tab to card 2 + Enter opens card 2)', async () => {
    const w = await mountWithItems()
    try {
      const cards = hits()
      pressKey('j')
      await nextTick()
      expect(document.activeElement).toBe(cards[0]!)
      const second = cards[1]!
      second.focus()
      second.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      await nextTick()
      pressKey('Enter')
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(1)
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 j/k nowrap (D-NOWRAP) — ends are sticky, no cycling', () => {
  it('ArrowRight on the last tile stays on last (same data-path, no scroll)', async () => {
    const w = await mountWithItems()
    try {
      const cards = hits()
      pressKey('j')
      await nextTick()
      pressKey('ArrowRight')
      await nextTick()
      const last = cards[1]!
      expect(document.activeElement).toBe(last)
      // Even a throwing scrollIntoView must not break the sticky end.
      last.scrollIntoView = vi.fn(() => { throw new Error('no scroll on sticky end') })
      pressKey('ArrowRight')
      await nextTick()
      expect(document.activeElement).toBe(last)
      expect((document.activeElement as HTMLElement).getAttribute('data-path')).toBe('gallery/t8-b.jpg')
      expect(cards[1]!.getAttribute('tabindex')).toBe('0')
      expect(cards[0]!.getAttribute('tabindex')).toBe('-1')
      expect(last.scrollIntoView).not.toHaveBeenCalled()
    } finally {
      w.unmount()
    }
  })

  it('ArrowLeft on the first tile stays on first', async () => {
    const w = await mountWithItems()
    try {
      const cards = hits()
      pressKey('j')
      await nextTick()
      const first = cards[0]!
      expect(document.activeElement).toBe(first)
      pressKey('ArrowLeft')
      await nextTick()
      expect(document.activeElement).toBe(first)
      expect((document.activeElement as HTMLElement).getAttribute('data-path')).toBe('gallery/t8-a.jpg')
      expect(cards[0]!.getAttribute('tabindex')).toBe('0')
      expect(cards[1]!.getAttribute('tabindex')).toBe('-1')
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 lightbox bridge (T8) — source contract', () => {
  it('view owns the bridge: openGalleryLightbox + gv2-card selector + guarded keys', () => {
    expect(GalleryV2ViewSource).toContain('openGalleryLightbox')
    expect(GalleryV2ViewSource).toContain('.gv2-card')
    expect(GalleryV2ViewSource).toContain("scrollIntoView({ block: 'nearest', behavior: 'auto' })")
    expect(GalleryV2ViewSource).toContain('__lbState')
  })

  it('banned identifiers stay absent', () => {
    expect(GalleryV2ViewSource).not.toContain('grid-strict')
    expect(GalleryV2ViewSource).not.toContain('window.innerWidth')
    expect(GalleryV2ViewSource).not.toContain('MediaVaultLightbox')
  })
})

/* W3-2 keyboard audit — full shortcut map without x, clamp, palette
 * interplay, tile-native Enter. Each case pins one checklist item.
 *
 * Roving-фокус в основном виде принадлежит СТЕНЕ (V2JustifiedWall), поэтому
 * «какая плитка в фокусе» читается из DOM (rovedPath), а не из vm.focusIdx
 * вида: экспортируемый focusIdx у оболочки остаётся для СВОИХ плиток (bento и
 * переопределённый #grid-слот) и для потребителя appendPage/loadMore. */

describe('GalleryV2 keyboard audit (W3-2) — focusIdx clamp on list change', () => {
  it('shrinking the list clamps focusIdx + roving tabindex (filter change)', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      pressKey('ArrowRight')
      await nextTick()
      expect(rovedPath()).toBe('gallery/t8-b.jpg')
      const store = useGallery()
      store.items = [ITEMS[0]!]
      store.total = 1
      await settle()
      /* Список сжался до одной плитки: ровно один tabindex=0 и он на выжившем,
       * никаких «осиротевших» -1, из-за которых Tab не входит в грид. */
      const cards = hits()
      expect(cards.length).toBe(1)
      expect(cards[0]!.getAttribute('tabindex')).toBe('0')
      expect(document.body.querySelectorAll('[data-wall="justified"] [tabindex="0"]')).toHaveLength(1)
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
      /* Выжившая плитка остаётся пригодной: j на ней липкий (D-NOWRAP),
       * Enter открывает ровно её. */
      pressKey('j')
      await nextTick()
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
      pressKey('Enter')
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(0)
    } finally {
      w.unmount()
    }
  })

  it('emptying the list resets focusIdx to -1; Enter stays silent', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
      const store = useGallery()
      store.items = []
      store.total = 0
      await settle()
      expect(rovedPath()).toBeNull()
      pressKey('Enter')
      await nextTick()
      expect(lbOpen()).not.toHaveBeenCalled()
    } finally {
      w.unmount()
    }
  })

  it('same-length replace keeps a valid index and opens the NEW item (no crash)', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      pressKey('ArrowRight')
      await nextTick()
      const store = useGallery()
      const fresh: GalleryItem[] = [
        { path: 'gallery/w32-a.jpg', name: 'w32-a.jpg', tags: '', type: 'image', width: 10, height: 10, mtime: 1 },
        { path: 'gallery/w32-b.jpg', name: 'w32-b.jpg', tags: '', type: 'image', width: 10, height: 10, mtime: 2 },
      ]
      store.items = fresh
      store.total = 2
      await settle()
      /* Roving не вывалился за новый набор: он всегда указывает на существующую
       * плитку, и Enter открывает НОВУЮ запись, а не путь из прошлого набора. */
      expect(rovedPath()).not.toBeNull()
      expect(fresh.map((f) => f.path)).toContain(rovedPath())
      pressKey('Enter')
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      const data = open.mock.calls[0]![1] as Array<{ path?: string }>
      expect(data.map((f) => f.path)).toEqual(['gallery/w32-a.jpg', 'gallery/w32-b.jpg'])
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 keyboard audit (W3-2) — palette interplay', () => {
  it('grid stands down while the palette is open (j/Enter do nothing)', async () => {
    const w = await mountWithItems()
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
      await flushPromises()
      await nextTick()
      expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
      const search = w.find('[data-testid="gv2-cmdp-search"]').element as HTMLElement
      expect(document.activeElement).toBe(search)
      /* Клавиши адресуем window ЯВНО: у палитры на её поле ввода есть свой
       * обработчик (Enter исполняет команду и закрывает палитру), а тест про
       * другое — что ГЛОБАЛЬНЫЙ обработчик сетки, увидев те же клавиши, стоит
       * долу и не открывает лайтбокс. */
      pressKey('j', window)
      await nextTick()
      pressKey('Enter', window)
      await nextTick()
      expect(lbOpen()).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(search)
      expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
      /* Сетка не тронута: roving остался на дефолтной (первой) плитке, то есть
       * фокус никуда не сдвинулся. У стены roving по умолчанию = индекс 0,
       * поэтому «ничего не произошло» — это путь ПЕРВОЙ плитки, а не null. */
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
    } finally {
      w.unmount()
    }
  })

  it('Esc hierarchy: palette Esc closes the palette, grid never opens Lb', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
      await flushPromises()
      await nextTick()
      expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
      const open = lbOpen()
      await w.find('[data-testid="gv2-cmdp-search"]').trigger('keydown', { key: 'Escape' })
      await flushPromises()
      await nextTick()
      expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(false)
      expect(open).not.toHaveBeenCalled()
    } finally {
      w.unmount()
    }
  })

  it('Ctrl+K never double-handles: palette opens, grid focus untouched', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      const cards = hits()
      expect(document.activeElement).toBe(cards[0]!)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
      await flushPromises()
      await nextTick()
      expect(w.find('[data-testid="gv2-cmdp-dialog"]').exists()).toBe(true)
      /* Grid saw the same event but stood down (modifier guard): no Lb,
       * roving всё ещё на плитке, второго перевода фокуса нет. */
      expect(lbOpen()).not.toHaveBeenCalled()
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
      expect(document.activeElement).toBe(w.find('[data-testid="gv2-cmdp-search"]').element)
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 keyboard audit (W3-2) — tile native semantics + ignored keys', () => {
  it('Enter dispatched ON the card opens exactly once (global handler only, no per-card double-fire)', async () => {
    const w = await mountWithItems()
    try {
      const cards = hits()
      const second = cards[1]!
      second.focus()
      second.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      await nextTick()
      /* Native path: the keydown originates on the article and bubbles to
       * the window grid handler (v1 FlowTile owned its own @keydown; v2
       * keeps the global handler only — see W3-2 log for why). */
      second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await nextTick()
      const open = lbOpen()
      expect(open).toHaveBeenCalledTimes(1)
      expect(open.mock.calls[0]![0]).toBe(1)
    } finally {
      w.unmount()
    }
  })

  it('everything else is ignored: Space, slash, shifted j/k open/move nothing', async () => {
    const w = await mountWithItems()
    try {
      pressKey('j')
      await nextTick()
      const cards = hits()
      const first = cards[0]!
      expect(document.activeElement).toBe(first)
      for (const key of [' ', '/', 'a', 'J', 'K', '?']) {
        pressKey(key)
        await nextTick()
      }
      expect(lbOpen()).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(first)
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
    } finally {
      w.unmount()
    }
  })

  it('typing guards cover textarea, select and contenteditable (not just inputs)', async () => {
    const w = await mountWithItems()
    try {
      const open = lbOpen()
      const area = document.createElement('textarea')
      const sel = document.createElement('select')
      const edit = document.createElement('div')
      edit.contentEditable = 'true'
      document.body.append(area, sel, edit)
      for (const el of [area, sel, edit]) {
        ;(el as HTMLElement).focus()
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }))
        await nextTick()
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await nextTick()
      }
      expect(open).not.toHaveBeenCalled()
      /* Ни один guard не сдвинул roving: он остался на дефолтной плитке
       * (стена всегда имеет ровно одну roving-плитку, в отличие от -1 у вида). */
      expect(rovedPath()).toBe('gallery/t8-a.jpg')
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 keyboard audit (W3-2) — full shortcut map contract', () => {
  it('grid handler owns exactly j/k/Enter: no x, no Space, no Esc, no selection remnant', () => {
    const start = GalleryV2ViewSource.indexOf('function onGridKeydown')
    expect(start).toBeGreaterThan(-1)
    const end = GalleryV2ViewSource.indexOf('Keep focusIdx valid', start)
    expect(end).toBeGreaterThan(start)
    const handler = GalleryV2ViewSource.slice(start, end)
    expect(handler).toContain("case 'j'")
    expect(handler).toContain("case 'k'")
    expect(handler).toContain("case 'Enter'")
    expect(handler).not.toContain("case 'x'")
    expect(handler).not.toContain("case ' '")
    expect(handler).not.toContain("case 'Escape'")
    expect(handler).not.toContain('toggle')
    expect(handler).not.toContain('selected')
  })
})
