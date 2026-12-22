import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'

/* Первый динамический import('../lightbox/mount') тянет весь граф Lightbox.vue
   (6 SFC + @phosphor-icons) — в полном прогоне cold-load превышает дефолтные
   5s. Даём файлу запас. */
vi.setConfig({ testTimeout: 30000 })

/*
 * Unit-тесты извлечённого lightbox-синглтона (C3): mountLightbox() из
 * src/lightbox/mount.ts. Проверяем контракт window.Lb (open/close) и
 * window.__lbState (ContentSearch watch), как раньше в main.ts.
 */

/* Lightbox.vue onMounted создаёт ResizeObserver напрямую (без guard),
   happy-dom его не предоставляет — мокаем инертно. */
class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

interface LbGlobal {
  open: (...args: unknown[]) => void
  close: () => void
}

beforeEach(() => {
  ;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock
})

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).Lb
  delete (window as unknown as Record<string, unknown>).__lbState
  document.querySelectorAll('[data-v-lightbox]').forEach(el => el.remove())
  document.body.querySelectorAll('.shared-lightbox, .lbm').forEach(el => el.remove())
  vi.unstubAllGlobals()
})

/** Make the singleton's `(max-width: 599.98px), (pointer: coarse)` query match. */
function stubPhoneViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

/** Свежий инстанс модуля mount.ts (сброс mounted-флага между тестами). */
async function freshMount(): Promise<void> {
  vi.resetModules()
  const { mountLightbox } = await import('../lightbox/mount')
  mountLightbox()
}

function lb(): LbGlobal {
  return (window as unknown as { Lb: LbGlobal }).Lb
}

function lbState(): { isOpen: boolean; currentIndex: number; data: unknown[] } {
  return (window as unknown as { __lbState: { isOpen: boolean; currentIndex: number; data: unknown[] } }).__lbState
}

describe('mountLightbox()', () => {
  it('создаёт window.Lb с функциями open/close', async () => {
    await freshMount()
    expect(typeof lb().open).toBe('function')
    expect(typeof lb().close).toBe('function')
  })

  it('монтирует detached-контейнер [data-v-lightbox]', async () => {
    await freshMount()
    const container = document.querySelector('[data-v-lightbox]')
    expect(container).not.toBeNull()
    expect(document.body.contains(container)).toBe(true)
  })

  it('open() выставляет __lbState: isOpen=true, currentIndex, data', async () => {
    await freshMount()
    const files = [{ path: '/a.jpg' }, { path: '/b.jpg' }]
    lb().open(1, files)
    expect(lbState().isOpen).toBe(true)
    expect(lbState().currentIndex).toBe(1)
    // state — reactive(): .data возвращает Proxy, поэтому deep-equal
    expect(lbState().data).toStrictEqual(files)
  })

  it('open() без data сохраняет прежние данные', async () => {
    await freshMount()
    const files = [{ path: '/a.jpg' }]
    lb().open(0, files)
    lb().open(2)
    expect(lbState().data).toStrictEqual(files)
    expect(lbState().currentIndex).toBe(2)
  })

  it('close() закрывает лайтбокс', async () => {
    await freshMount()
    lb().open(0, [])
    expect(lbState().isOpen).toBe(true)
    lb().close()
    expect(lbState().isOpen).toBe(false)
  })

  /*
   * ── THE DOWNLOAD CALLBACK ARRIVES AFTER THE MOUNT (2026-12-06) ────────────
   * The singleton mounts its app once, with `onDownload: null`; the callback
   * only exists when `open()` supplies it. A setup-time capture of the prop
   * therefore never saw it and no download control rendered in ANY caller —
   * the owner's report was «в мобильном просмотре на телефоне нету кнопки
   * скачать в режиме поиска». This test opens through the real singleton, so
   * a regression to a non-reactive capture fails here.
   */
  /*
   * ── THE DOWNLOAD CALLBACK ARRIVES AFTER THE MOUNT (2026-12-06) ────────────
   * The singleton mounts its app once with `onDownload: null`; the callback only
   * exists when `open()` supplies it. `Lightbox.vue` used to capture that prop at
   * setup, so the PHONE viewer's `canDownload` never became true — the owner's
   * report was «в мобильном просмотре на телефоне нету кнопки скачать в режиме
   * поиска». These cases open through the real singleton with the mobile media
   * query matching, so they exercise the stale-capture path, not a direct mount.
   */
  it('mobile: open() с onDownload показывает кнопку скачивания после монтирования', async () => {
    stubPhoneViewport()
    await freshMount()
    lb().open(0, [{ path: '/a.jpg', name: 'a.jpg' }], { tagPanel: true, onDownload: vi.fn() })
    await nextTick()
    await nextTick()
    expect(document.querySelector('[data-testid="lbm-download"]')).not.toBeNull()
  })

  it('mobile: open() без onDownload кнопку скачивания не показывает', async () => {
    stubPhoneViewport()
    await freshMount()
    lb().open(0, [{ path: '/a.jpg', name: 'a.jpg' }], { tagPanel: true })
    await nextTick()
    await nextTick()
    expect(document.querySelector('[data-testid="lbm-download"]')).toBeNull()
  })

  it('второй вызов mountLightbox() в том же инстансе модуля — no-op', async () => {
    vi.resetModules()
    const { mountLightbox } = await import('../lightbox/mount')
    mountLightbox()
    mountLightbox()
    expect(document.querySelectorAll('[data-v-lightbox]').length).toBe(1)
  })
})
