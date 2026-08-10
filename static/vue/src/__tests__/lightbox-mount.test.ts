import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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
})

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

  it('второй вызов mountLightbox() в том же инстансе модуля — no-op', async () => {
    vi.resetModules()
    const { mountLightbox } = await import('../lightbox/mount')
    mountLightbox()
    mountLightbox()
    expect(document.querySelectorAll('[data-v-lightbox]').length).toBe(1)
  })
})
