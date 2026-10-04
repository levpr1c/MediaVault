// ─── Фиксированная клетка: одинаковая ширина И высота у каждой плитки ────────
//
// Решение пользователя (2026-10-04): «вернуться к системе фиксированной длины»
// и «предумать механизм преопределения высоты и ширины одной карточки». То есть
// размер клетки ЗАДАЁТСЯ, а не выводится из суммы AR, как в solveRow.
//
// ЗАЧЕМ, если уже есть выровненные ряды. У выровненных рядов площадь плитки
// равна ar_i * rowH^2, а высота ряда обратно пропорциональна сумме AR. Поэтому
// при ~80% портретного корпуса горизонтальная плитка получает площадь в ~1.7
// раза больше портретной, и портреты выглядят мелкими (это и было замерено на
// живом экране: 181x258 против 370x214). В фиксированной клетке все плитки
// одного размера, и «крупный портрет» и «крупный горизонтал» — это одно и то
// же требование, а не взаимоисключающие. Разница payload-съотношений снимается
// кропом object-fit: cover, который в этом build обязателен.
//
// ЧЕСТНО О ЦЕНЕ. В одной клетке нельзя, чтобы портрет и горизонталь были
// одновременно крупнее: у портрета ширина = высота * 0.6, у горизонтального
// = высота * 1.5, а площадь у всех одна. «Объединить лучшее» здесь означает
// «сделать клетку крупной», а не «сохранить преимущество обоих» — оно
// математически недостижимо. Замеры кропа против живого корпуса — в
// docs/gallery-v3-sizing.md.
//
// Ширина контейнера приходит АРГУМЕНТОМ (общий запрет проекта на чтение ширины
// окна; контейнер меряется ResizeObserver). Число колонок выводится из неё, а
// не из медиазапроса, поэтому densitY остаётся единственным рычагом размера.

import { DENSITY_WIDTHS, normalizeDensity } from '../../../components/gallery/density'
import { GRID_ROW_AR, GAP, MIN_COLUMNS } from './constants'
import { effAr } from './aspect'
import type { PackItem, PackResult, PlacedTile, RowPlan } from './types'

export interface GridOptions {
  /** Шаг плотности: S/M/L. Мусор трактуется как M — тот же leniency, что и
   *  в normalizeDensity, иначе битый localStorage тихо уронил бы сетку. */
  density?: unknown
  /** Ширина контейнера, px. Единственный источник истины о ширине. */
  containerWidth: number
}

/** Сколько целых колонок помещается при заданной ширине клетки.
 *  +GAP в числителе и знаменателе — потому что за последней колонкой
 *  промежутка нет, а перед первой он есть. */
export function columnsFor(containerWidth: number, cellWidth: number): number {
  if (!(containerWidth > 0) || !(cellWidth >= MIN_COLUMNS)) return 0
  return Math.floor((containerWidth + GAP) / (cellWidth + GAP))
}

/** DENSITY_WIDTHS хранит CSS-строки С ЕДИНИЦЕЙ ('220px'), а не числа, поэтому
 *  нужен parseFloat: Number('220px') === NaN. */
export function cellWidthFor(density: unknown): number {
  const step = normalizeDensity(density) ?? 'M'
  const width = parseFloat(DENSITY_WIDTHS[step])
  return Number.isFinite(width) && width > 0 ? width : parseFloat(DENSITY_WIDTHS.M)
}

/** План разбиения на ряды одинаковых клеток. Чистая функция. */
export function planGrid(items: readonly PackItem[], opts: GridOptions): PackResult {
  const density = normalizeDensity(opts.density) ?? 'M'
  const targetCellW = cellWidthFor(density)
  const W = opts.containerWidth

  const cols = columnsFor(W, targetCellW)
  if (cols < MIN_COLUMNS || !(W > 0)) {
    // Контейнер уже не помещает ни одной клетки: разложить нечего, но вернуть
    // надо ИДЕАЛЬНЫЙ результат с теми же счётчиками, что и непустой случай,
    // иначе вызывающий начнёт считать несуществующие проблемы.
    return {
      rows: [], width: W, targetHeight: targetCellW / GRID_ROW_AR, clamped: 0,
      dropped: items.length, shortRows: 0, outOfBand: 0,
      minAspect: GRID_ROW_AR, maxAspect: GRID_ROW_AR,
    }
  }

  // Ширина клетки пересчитывается ПОСЛЕ выбора числа колонок: так сумма
  // ширин + промежутки даёт ровно W, а не «почти W». Это тот же инвариант
  // флаша, что и в solveRow, только достигается делением, а не подбором.
  const cellW = (W - GAP * (cols - 1)) / cols
  const cellH = cellW / GRID_ROW_AR

  const rows: RowPlan[] = []
  let minAspect = Number.POSITIVE_INFINITY
  let maxAspect = Number.NEGATIVE_INFINITY

  for (let start = 0; start < items.length; start += cols) {
    const slice = items.slice(start, start + cols)
    const tiles: PlacedTile[] = slice.map((item, offset) => {
      const ar = effAr(item)
      if (ar < minAspect) minAspect = ar
      if (ar > maxAspect) maxAspect = ar
      return {
        index: start + offset,
        path: item.path,
        width: cellW,
        height: cellH,
        // У бокса ОДИН AR на всю сетку. Это и есть та самая
        // «предопределённая ширина и высота одной карточки».
        aspectRatio: GRID_ROW_AR,
        clamped: false,
        crop: ar < 9 / 21 || ar > 21 / 9,
      }
    })
    rows.push({
      rowH: cellH,
      tiles,
      naturalWidths: tiles.map(() => cellW),
      shortBy: 0,
    })
  }

  return {
    rows,
    width: W,
    targetHeight: cellH,
    clamped: 0,
    dropped: 0,
    // Последний ряд неполон по определению — это не дефект, а хвост выборки.
    shortRows: rows.length > 0 && rows[rows.length - 1]!.tiles.length < cols ? 1 : 0,
    outOfBand: 0,
    minAspect: Number.isFinite(minAspect) ? minAspect : GRID_ROW_AR,
    maxAspect: Number.isFinite(maxAspect) ? maxAspect : GRID_ROW_AR,
  }
}