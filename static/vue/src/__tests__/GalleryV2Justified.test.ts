import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import V2JustifiedWall from '../mediavault/views/gallery-v2/V2JustifiedWall.vue'
import V2JustifiedWallSource from '../mediavault/views/gallery-v2/V2JustifiedWall.vue?raw'
import { GRID_ROW_AR } from '../mediavault/views/gallery-v2/rows/constants'
import { cellWidthFor, columnsFor } from '../mediavault/views/gallery-v2/rows/packGrid'

/* ─── Контракт стены выровненных рядов (порт b1).
 *
 * Компонента ещё нет — это и есть RED. Все ассерты про ГЕОМЕТРИЮ, а не про
 * наличие тегов: happy-dom не считает раскладку, поэтому контракт требует
 * явной геометрии в пикселях на ряде и на плитке. Это не избыточное
 * ограничение, а необходимое условие: ширины плиток приходят из пакера,
 * поэтому без явной высоты ряда рамка 1px и неокруглённый rowH ломают
 * соотношение media box (KEY FORMULA в плане: рамка вносится в бюджет
 * решения). Плюс только так геометрия вообще проверяема без layout-движка.
 *
 * Ширина контейнера задаётся подменой clientWidth/getBoundingClientRect и
 * событием ResizeObserver. window.innerWidth НЕ используется и не должен
 * появляться в исходнике: проект запрещает его в 5 существующих сьютах.
 * ──────────────────────────────────────────────────────────────────────── */

interface FixtureFile {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
}

const FIXTURE_PATH = join(
  process.cwd(),
  '..',
  '..',
  'docs',
  'visions',
  'fixtures',
  'gallery-sample.json',
)
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as { files: FixtureFile[] }

/** Ровно 60 плиток — как в сценарии S1. */
const ITEMS: FixtureFile[] = FIXTURE.files.slice(0, 60)

/** Измеренные прототипом ширины S3-сценария; 1280 — базовая для DOM-ассертов. */
const W_BASE = 1280
const W_NARROW = 768
const GAP = 12

// ─── Окружение: ширина контейнера + управляемый ResizeObserver ───────────

let containerWidth = W_BASE

const realGetBoundingClientRect = Element.prototype.getBoundingClientRect

/** Подменяет любой источник ширины: clientWidth, offsetWidth и gBCR. */
function stubLayoutWidth(get: () => number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => get(),
    configurable: true,
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    get: () => get(),
    configurable: true,
  })
  Element.prototype.getBoundingClientRect = function (
    this: Element,
  ): DOMRect {
    const width = get()
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: width,
      bottom: 0,
      width,
      height: 0,
      toJSON: () => ({}),
    } as DOMRect
  }
}

interface FakeObserver {
  cb: ResizeObserverCallback
  targets: Set<Element>
  observe(t: Element): void
  unobserve(t: Element): void
  disconnect(): void
  fire(width: number): void
}

let observers: FakeObserver[] = []

/** ResizeObserver, который не срабатывает сам — только по явному fire(). */
function fireResize(width: number): void {
  containerWidth = width
  for (const o of observers) o.fire(width)
}

/** Ждём и микроtask-очередь, и возможный debounce репака (масон-идiom: 200 мс). */
async function settle(): Promise<void> {
  await nextTick()
  await new Promise((r) => setTimeout(r, 260))
  await nextTick()
}

class ControllableResizeObserver implements FakeObserver {
  targets = new Set<Element>()
  cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
    observers.push(this)
  }
  observe(t: Element): void {
    this.targets.add(t)
  }
  unobserve(t: Element): void {
    this.targets.delete(t)
  }
  disconnect(): void {
    this.targets.clear()
  }
  fire(width: number): void {
    const entries = [...this.targets].map(
      (target) =>
        ({
          target,
          contentRect: { width, height: 900 },
          borderBoxSize: [{ blockSize: 900, inlineSize: width }],
          contentBoxSize: [{ blockSize: 900, inlineSize: width }],
          devicePixelContentBoxSize: [{ blockSize: 900, inlineSize: width }],
        }) as unknown as ResizeObserverEntry,
    )
    this.cb(entries, this as unknown as ResizeObserver)
  }
}

/** По умолчанию здесь — ИМЕННО выровненные ряды, хотя компонент по умолчанию
 *  фиксированную клетку: этот файл контракта про geometry рядов, и молча
 *  переключать его модель через дефолт компонента нельзя. */
function mountWall(props: Record<string, unknown> = {}): VueWrapper {
  return mount(V2JustifiedWall, {
    props: { items: ITEMS, containerWidth: W_BASE, sizing: 'rows', ...props },
    attachTo: document.body,
  })
}

// ─── Чтение геометрии из отрендеренного DOM ─────────────────────────────

/** Ряды в DOM-порядке = визуальные ряды сверху вниз. */
function rowsOf(w: VueWrapper): DOMWrapper<Element>[] {
  return w.findAll('[role="row"]')
}

function cellsOf(row: DOMWrapper<Element>): DOMWrapper<Element>[] {
  return row.findAll('[role="gridcell"]')
}

/** `width: 123.45px` → 123.45. Бросает, если px-геометрии нет. */
function px(style: string, prop: 'width' | 'height'): number {
  const m = style.match(new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*(-?[\\d.]+)px'))
  if (!m) throw new Error(`нет ${prop} в px: "${style}"`)
  return Number(m[1])
}

function widthOf(el: Element): number {
  return px(el.getAttribute('style') ?? '', 'width')
}

function heightOf(el: Element): number {
  return px(el.getAttribute('style') ?? '', 'height')
}

function colIndexOf(el: Element): number {
  return Number(el.getAttribute('aria-colindex'))
}

function pathsInDomOrder(w: VueWrapper): string[] {
  return w.findAll('[role="gridcell"]').map((c) => c.attributes('data-path') ?? '')
}

beforeEach(() => {
  containerWidth = W_BASE
  observers = []
  vi.stubGlobal('ResizeObserver', ControllableResizeObserver)
  stubLayoutWidth(() => containerWidth)
  document.body.innerHTML = ''
})

afterEach(() => {
  Element.prototype.getBoundingClientRect = realGetBoundingClientRect
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

// ─── 1. DOM-порядок = порядок фикстуры ──────────────────────────────────

describe('V2JustifiedWall — DOM-порядок (ROW-MAJOR SACRED)', () => {
  it('рендерит все 60 плиток в порядке фикстуры, ни больше ни меньше', async () => {
    const w = mountWall()
    await settle()
    const cells = w.findAll('[role="gridcell"]')
    expect(cells).toHaveLength(60)
    expect(pathsInDomOrder(w)).toEqual(ITEMS.map((i) => i.path))
    w.unmount()
  })

  it('data-path уникален и совпадает один-к-одному с items', async () => {
    const w = mountWall()
    await settle()
    const paths = pathsInDomOrder(w)
    expect(new Set(paths).size).toBe(60)
    expect(paths).toHaveLength(new Set(paths).size)
    w.unmount()
  })

  it('плитка идентифицируется по data-path, а не по индексу соседа', async () => {
    /* useLightboxBridge.ts:356-360: masonry-группировка убила идентичность по
     * индексу. Здесь два соседа в одном ряду обязаны оставаться различимыми. */
    const w = mountWall()
    await settle()
    const firstRow = rowsOf(w)[0]!
    const cells = cellsOf(firstRow)
    expect(cells.length).toBeGreaterThan(1)
    expect(cells[0]!.attributes('data-path')).not.toBe(cells[1]!.attributes('data-path'))
    w.unmount()
  })

  it('НЕ колоночная структура: ни masonry-классов, ни grid-auto-flow: dense', () => {
    /* Решение пользователя: «massonary wall (pinterest type, major row, НЕ
     * column) … Не колонками». Плюс V2BentoGrid.vue:2-5 — dense переставляет
     * визуальный порядок относительно DOM и ломает j/k. */
    expect(V2JustifiedWallSource).not.toContain('masonry-column')
    expect(V2JustifiedWallSource).not.toContain('masonry-item')
    expect(V2JustifiedWallSource).not.toContain('masonry-wall')
    expect(V2JustifiedWallSource).not.toMatch(/grid-auto-flow\s*:\s*dense/)
    expect(V2JustifiedWallSource).not.toMatch(/^\s*columns\s*:/m)
  })

  it('не читает window.innerWidth (запрещено проектом, 5 сьютов проверяют)', () => {
    expect(V2JustifiedWallSource).not.toContain('window.innerWidth')
  })
})

// ─── 2. Геометрия: ряды равной высоты, ширины разные ────────────────────

describe('V2JustifiedWall — геометрия рядов', () => {
  it('у каждой плитки явная px-ширина и px-высота', async () => {
    const w = mountWall()
    await settle()
    for (const c of w.findAll('[role="gridcell"]')) {
      const el = c.element as HTMLElement
      expect(widthOf(el), el.getAttribute('data-path') ?? '').toBeGreaterThan(0)
      expect(heightOf(el), el.getAttribute('data-path') ?? '').toBeGreaterThan(0)
    }
    w.unmount()
  })

  it('в каждом ряду все плитки одной высоты, и это высота ряда', async () => {
    /* Смысл выровненных рядов: ряды равной ВЫСОТЫ, ширины разные. Обратное
     * (колонки равной ширины) — это MasonryWall, здесь оно запрещено. */
    const w = mountWall()
    await settle()
    const rows = rowsOf(w)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const rowH = heightOf(row.element as HTMLElement)
      expect(rowH).toBeGreaterThan(0)
      for (const c of cellsOf(row)) {
        expect(heightOf(c.element as HTMLElement)).toBeCloseTo(rowH, 6)
      }
    }
    w.unmount()
  })

  it('плитки ряда НЕ равной ширины (иначе это колонки, а не ряд)', async () => {
    const w = mountWall()
    await settle()
    /* Полностью одинаковых по ширине рядов быть не должно: у корпуса
     * 0.707 / 1.41 / 2.39 / 0.033 — ровно одна ширина означала бы, что
     * раскладка схлопнулась в колонки. */
    const widths = w
      .findAll('[role="gridcell"]')
      .map((c) => widthOf(c.element as HTMLElement))
    expect(new Set(widths.map((x) => x.toFixed(2))).size).toBeGreaterThan(1)
    w.unmount()
  })

  it('флаш ряда: Σ(widths) + 12*(k-1) === ширина контейнера с допуском < 1e-6', async () => {
    const w = mountWall()
    await settle()
    for (const [ri, row] of rowsOf(w).entries()) {
      const cells = cellsOf(row)
      const sum =
        cells.reduce((a, c) => a + widthOf(c.element as HTMLElement), 0) +
        GAP * (cells.length - 1)
      expect(Math.abs(sum - containerWidth), `ряд ${ri}`).toBeLessThan(1e-6)
    }
    w.unmount()
  })

  it('ни одна плитка не уже 40px (FLOOR)', async () => {
    const w = mountWall()
    await settle()
    for (const c of w.findAll('[role="gridcell"]')) {
      expect(widthOf(c.element as HTMLElement)).toBeGreaterThanOrEqual(39.99)
    }
    w.unmount()
  })
})

// ─── 3. Верх плитки не убывает по DOM-порядку (G10) ──────────────────────

describe('V2JustifiedWall — монотонность верхов по DOM-порядку', () => {
  it('верх каждого ряда строго больше верха предыдущего', async () => {
    /* Топы выводятся из высот рядов: строка 1 = 0, строка i+1 = Σ(h + GAP).
     * Если где-то ряд «прыгнул вверх» — DOM-порядок разошёлся с визуальным,
     * а это ровно тот дефект, который G10 запрещает. */
    const w = mountWall()
    await settle()
    const tops: number[] = []
    let acc = 0
    for (const row of rowsOf(w)) {
      tops.push(acc)
      acc += heightOf(row.element as HTMLElement) + GAP
    }
    expect(tops.length).toBeGreaterThan(1)
    for (let i = 1; i < tops.length; i++) {
      expect(tops[i]!, `ряд ${i} не ниже ряда ${i - 1}`).toBeGreaterThan(tops[i - 1]!)
    }
    w.unmount()
  })

  it('плитка наследует верх своего ряда — ни одна не выпадает в 0', async () => {
    /* Плитка внутри ряда имеет тот же верх, что и ряд: у неё своя высота
     * равна высоте ряда, поэтому «свисание» внутри ряда невозможно по
     * построению — проверяем, что ни одна ячейка не нулевой высоты. */
    const w = mountWall()
    await settle()
    const rows = rowsOf(w)
    for (const row of rows) {
      const rowH = heightOf(row.element as HTMLElement)
      for (const c of cellsOf(row)) {
        expect(heightOf(c.element as HTMLElement)).toBeCloseTo(rowH, 6)
      }
    }
    w.unmount()
  })

  it('ни одного «не-соседнего» ряда: aria-rowindex идёт подряд, без пропусков', async () => {
    /* Если бы стена переставляла плитки ради красоты (как это делает
     * grid-auto-flow: dense), в DOM появились бы ряды с пропущенными или
     * повторяющимися номерами. Здесь последовательность строго 1,2,3,… */
    const w = mountWall()
    await settle()
    const rows = rowsOf(w)
    expect(rows.length).toBeGreaterThan(1)
    rows.forEach((row, i) => {
      expect(row.attributes('aria-rowindex'), `позиция ${i}`).toBe(String(i + 1))
    })
    w.unmount()
  })
})

// ─── 4. Внутри ряда есть переход вправо ─────────────────────────────────

describe('V2JustifiedWall — переходы вправо внутри ряда', () => {
  it('aria-colindex строго возрастает слева направо в каждом ряду', async () => {
    const w = mountWall()
    await settle()
    for (const row of rowsOf(w)) {
      const cols = cellsOf(row).map((c) => colIndexOf(c.element as HTMLElement))
      expect(cols.length).toBeGreaterThan(0)
      expect(cols[0]).toBe(1)
      for (let i = 1; i < cols.length; i++) {
        expect(cols[i]!, `ряд не идёт вправо на позиции ${i}`).toBe(cols[i - 1]! + 1)
      }
    }
    w.unmount()
  })

  it('в каждом ряду длиной ≥2 есть хотя бы ОДИН переход вправо', async () => {
    /* Формулировка контракта: «внутри визуального ряда ≥1 перехода вправо».
     * Ни один ряд не должен читаться как вертикальный стек. */
    const w = mountWall()
    await settle()
    const multi = rowsOf(w).filter((r) => cellsOf(r).length >= 2)
    expect(multi.length).toBeGreaterThan(0)
    for (const row of multi) {
      const cells = cellsOf(row)
      const rights = cells.filter((c, i) => i > 0 && colIndexOf(c.element as HTMLElement) > 1)
      expect(rights.length, 'ряд без перехода вправо').toBeGreaterThanOrEqual(1)
    }
    w.unmount()
  })

  it('обход «строки, потом слева направо» даёт ровно порядок фикстуры', async () => {
    const w = mountWall()
    await settle()
    const walked: string[] = []
    for (const row of rowsOf(w)) {
      const cells = cellsOf(row)
        .slice()
        .sort((a, b) => colIndexOf(a.element as HTMLElement) - colIndexOf(b.element as HTMLElement))
      for (const c of cells) walked.push(c.attributes('data-path') ?? '')
    }
    expect(walked).toEqual(ITEMS.map((i) => i.path))
    w.unmount()
  })
})

// ─── 5. ARIA-контракт сетки ─────────────────────────────────────────────

describe('V2JustifiedWall — ARIA grid', () => {
  it('корень несёт role=grid и aria-rowcount, равное числу рядов', async () => {
    const w = mountWall()
    await settle()
    const root = w.element as HTMLElement
    expect(root.getAttribute('role')).toBe('grid')
    expect(Number(root.getAttribute('aria-rowcount'))).toBe(rowsOf(w).length)
    w.unmount()
  })

  it('каждый ряд — role=row с aria-rowindex от 1, каждая ячейка — role=gridcell', async () => {
    const w = mountWall()
    await settle()
    const rows = rowsOf(w)
    rows.forEach((row, i) => {
      expect(row.attributes('aria-rowindex')).toBe(String(i + 1))
      for (const c of cellsOf(row)) {
        expect(c.attributes('role')).toBe('gridcell')
        expect(Number(c.attributes('aria-colindex'))).toBeGreaterThanOrEqual(1)
      }
    })
    w.unmount()
  })

  it('ячейка объявляет своё содержимое строкой (не картинкой без имени)', async () => {
    const w = mountWall()
    await settle()
    for (const c of w.findAll('[role="gridcell"]')) {
      const text = (c.text() ?? '').trim()
      expect(text.length, c.attributes('data-path')).toBeGreaterThan(0)
    }
    w.unmount()
  })

  it('aria-rowcount совпадает с числом рядов и на 768px, и на 1280px', async () => {
    const w = mountWall()
    await settle()
    for (const width of [W_NARROW, W_BASE]) {
      fireResize(width)
      await settle()
      const root = w.element as HTMLElement
      expect(Number(root.getAttribute('aria-rowcount')), `на ${width}px`).toBe(rowsOf(w).length)
    }
    w.unmount()
  })
})

// ─── 6. Ровно один tabindex=0 + навигация ───────────────────────────────

describe('V2JustifiedWall — roving tabindex', () => {
  it('всегда ровно один tabindex=0 на всю стену', async () => {
    const w = mountWall()
    await settle()
    expect(w.findAll('[tabindex="0"]')).toHaveLength(1)
    for (const c of w.findAll('[role="gridcell"]')) {
      const ti = c.attributes('tabindex')
      expect(ti === undefined || ti === '-1', `tabindex=${ti}`).toBe(true)
    }
    w.unmount()
  })

  it('focused-по-умолчанию плитка = первая, и она же единственная в фокусе', async () => {
    const w = mountWall()
    await settle()
    const focused = w.find('[tabindex="0"]')
    expect(focused.exists()).toBe(true)
    expect(focused.attributes('data-path')).toBe(ITEMS[0]!.path)
    w.unmount()
  })

  it('ArrowRight переносит tabindex=0 на следующую плитку', async () => {
    const w = mountWall()
    await settle()
    const first = w.find('[tabindex="0"]')
    await first.trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    expect(w.findAll('[tabindex="0"]')).toHaveLength(1)
    expect(w.find('[tabindex="0"]').attributes('data-path')).toBe(ITEMS[1]!.path)
    w.unmount()
  })

  it('ArrowDown (j) переносит фокус на первый элемент следующего ряда', async () => {
    const w = mountWall()
    await settle()
    const firstRowPaths = cellsOf(rowsOf(w)[0]!).map((c) => c.attributes('data-path'))
    await w.find('[tabindex="0"]').trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(w.findAll('[tabindex="0"]')).toHaveLength(1)
    expect(w.find('[tabindex="0"]').attributes('data-path')).not.toBe(firstRowPaths[0])
    expect(firstRowPaths).not.toContain(w.find('[tabindex="0"]').attributes('data-path'))
    w.unmount()
  })

  it('клик по плитке делает её единственной с tabindex=0', async () => {
    const w = mountWall()
    await settle()
    await w.findAll('[role="gridcell"]')[5]!.trigger('click')
    await nextTick()
    expect(w.findAll('[tabindex="0"]')).toHaveLength(1)
    expect(w.find('[tabindex="0"]').attributes('data-path')).toBe(ITEMS[5]!.path)
    w.unmount()
  })
})

// ─── 7. ResizeObserver: репак БЕЗ перестановки DOM ───────────────────────

describe('V2JustifiedWall — ResizeObserver репакует, порядок не трогает', () => {
  it('стена реально наблюдается через ResizeObserver', async () => {
    const w = mountWall()
    await settle()
    expect(observers.length).toBeGreaterThan(0)
    const totalTargets = observers.reduce((a, o) => a + o.targets.size, 0)
    expect(totalTargets).toBeGreaterThan(0)
    w.unmount()
  })

  it('сужение 1280 → 768 меняет геометрию, но НЕ порядок DOM', async () => {
    const w = mountWall()
    await settle()
    const before = pathsInDomOrder(w)
    const beforeWidths = w.findAll('[role="gridcell"]').map((c) => widthOf(c.element as HTMLElement))

    fireResize(W_NARROW)
    await settle()

    const after = pathsInDomOrder(w)
    expect(after).toEqual(before)
    expect(after).toEqual(ITEMS.map((i) => i.path))
    const afterWidths = w.findAll('[role="gridcell"]').map((c) => widthOf(c.element as HTMLElement))
    expect(afterWidths).not.toEqual(beforeWidths)
    w.unmount()
  })

  it('после репака рядов стало больше, и флаш по-прежнему точен', async () => {
    const w = mountWall()
    await settle()
    const rowsBefore = rowsOf(w).length
    fireResize(W_NARROW)
    await settle()
    const rowsAfter = rowsOf(w).length
    expect(rowsAfter).toBeGreaterThan(rowsBefore)
    for (const [ri, row] of rowsOf(w).entries()) {
      const cells = cellsOf(row)
      const sum =
        cells.reduce((a, c) => a + widthOf(c.element as HTMLElement), 0) +
        GAP * (cells.length - 1)
      expect(Math.abs(sum - W_NARROW), `ряд ${ri} после репака`).toBeLessThan(1e-6)
    }
    w.unmount()
  })

  it('верх каждого ряда остаётся монотонным после двух репаков', async () => {
    const w = mountWall()
    await settle()
    for (const width of [W_NARROW, W_BASE, 1920]) {
      fireResize(width)
      await settle()
      let acc = 0
      let prevTop = -1
      for (const row of rowsOf(w)) {
        expect(acc).toBeGreaterThan(prevTop)
        prevTop = acc
        acc += heightOf(row.element as HTMLElement) + GAP
      }
      expect(pathsInDomOrder(w)).toEqual(ITEMS.map((i) => i.path))
    }
    w.unmount()
  })

  it('ResizeObserver отключается при размонтировании', async () => {
    const w = mountWall()
    await settle()
    expect(observers.reduce((a, o) => a + o.targets.size, 0)).toBeGreaterThan(0)
    w.unmount()
    await settle()
    expect(observers.reduce((a, o) => a + o.targets.size, 0)).toBe(0)
  })
})
// ─── Фиксированная клетка (sizing=fixed) ──────────────────────────────────
// Решение пользователя 2026-10-04: «вернуться к системе фиксированной длины».
// Отличие не в раскладке, а в размере: у КАЖДОЙ плитки одинаковая ширина И
// высота, площадь не зависит от payload-AR. Поэтому тест фиксирует инвариант
// РАВЕНСТВА размеров, а не преимущество портрета над горизонталью: в одной
// клетке оба крупнее одновременно быть не могут.
//
// Геометрия читается из inline-стиля (widthOf/heightOf), а не через
// getBoundingClientRect: happy-dom не выполняет layout и отдаёт нули.

describe('V2JustifiedWall — фиксированная клетка (sizing=fixed)', () => {
  it('по умолчанию компонент выбирает фиксированную клетку', () => {
    const w = mount(V2JustifiedWall, {
      props: { items: ITEMS, containerWidth: W_BASE },
      attachTo: document.body,
    })
    expect(w.find('[role="grid"]').attributes('data-sizing')).toBe('fixed')
    w.unmount()
  })

  it('у всех плиток одинаковая ширина И одинаковая высота', async () => {
    const w = mountWall({ sizing: 'fixed' })
    await settle()
    const cells = w.findAll('[role="gridcell"]')
    expect(cells.length).toBe(ITEMS.length)
    expect(new Set(cells.map((c) => widthOf(c.element))).size).toBe(1)
    expect(new Set(cells.map((c) => heightOf(c.element))).size).toBe(1)
    w.unmount()
  })

  it('сумма ширин ряда + промежутки === ширине контейнера (флаш)', async () => {
    const w = mountWall({ sizing: 'fixed' })
    await settle()
    for (const row of rowsOf(w)) {
      const tiles = cellsOf(row)
      const sum = tiles.reduce((a, c) => a + widthOf(c.element), 0) + (tiles.length - 1) * GAP
      expect(Math.abs(sum - W_BASE)).toBeLessThanOrEqual(0.5)
    }
    w.unmount()
  })

  it('высота клетки = ширина / GRID_ROW_AR (заданный размер карточки)', async () => {
    const w = mountWall({ sizing: 'fixed' })
    await settle()
    const cell = cellsOf(rowsOf(w)[0]!)[0]!.element
    const expected = widthOf(cell) / GRID_ROW_AR
    expect(Math.abs(heightOf(cell) - expected)).toBeLessThanOrEqual(0.5)
    w.unmount()
  })

  it('число колонок = columnsFor(W, ширина клетки плотности)', async () => {
    const w = mountWall({ sizing: 'fixed', density: 'M' })
    await settle()
    const expected = columnsFor(W_BASE, cellWidthFor('M'))
    expect(expected).toBeGreaterThan(1)
    expect(cellsOf(rowsOf(w)[0]!).length).toBe(expected)
    w.unmount()
  })

  it('плотность S < M < L меняет размер клетки монотонно', async () => {
    const size = async (density: string): Promise<number> => {
      const w = mountWall({ sizing: 'fixed', density })
      await settle()
      const box = widthOf(cellsOf(rowsOf(w)[0]!)[0]!.element)
      w.unmount()
      return box
    }
    expect(await size('S')).toBeLessThan(await size('M'))
    expect(await size('M')).toBeLessThan(await size('L'))
  })

  it('DOM-порядок остаётся порядком фикстуры (ROW-MAJOR не сломан сменой модели)', async () => {
    const w = mountWall({ sizing: 'fixed' })
    await settle()
    expect(pathsInDomOrder(w)).toEqual(ITEMS.map((f) => f.path))
    w.unmount()
  })
})
