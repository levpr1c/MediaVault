// ─── Пакер выровненных рядов (порт b1:950-996 packB) ──────────────────────
//
// Чистая функция: (вход в порядке идентичности, ширина контейнера) -> раскладка.
// Никакой сортировки: визуальный порядок обязан совпасть с DOM, иначе ломается
// Tab и j/k. Ширина контейнера приходит АРГУМЕНТОМ, а не из глобального окна:
// проект запрещает чтение ширины окна (5 сьютов это проверяют), а контейнер
// меряется ResizeObserver и передаётся сюда вызывающим кодом.
//
// ДВА ОТКЛОНЕНИЯ ОТ ПРОТОТИПА, оба обязательные:
//
// 1. ВЫБРОС ПЕРЕНОСИТСЯ ВПЕРЁД, а не теряется. В b1 solveRow возвращает null,
//    packB делает g.pop() и больше про этот элемент не помнит — он исчезает из
//    результата целиком. Для инструмента это недопустимо (пропала картинка), а
//    для галереи тем более: терять файл нельзя. Здесь выброшенный элемент
//    уходит в начало СЛЕДУЮЩЕГО ряда, поэтому порядок сохраняется, терять
//    нечего, и «drop-and-recompute» остаётся честным.
//
// 2. rowH ВОЗВРАЩАЕТСЯ ПОСЛЕ МАСШТАБИРОВАНИЯ (см. solveRow.ts). Иначе
//    отношение «ширина = высота x AR» уплывает у всех незажатых плиток ряда.

import {
  AR_FALLBACK,
  AR_FALLBACK_VIDEO,
  CROP_AR_MIN,
  CROP_AR_MAX,
  CLAMP_AR_EPS,
  FLOOR,
  GAP,
  ROW_H_MAX,
  ROW_H_MIN,
  SLIVER_AR,
  TARGET_H,
  TOL,
} from './constants'
import { effAr, needsCrop } from './aspect'
import { solveRow } from './solveRow'
import type { ArFallbacks, PackItem, PackerInput, PackResult, PlacedTile, RowPlan } from './types'

/** Плитка вместе с её местом во входе — идентичность не теряется при
 *  группировке, выбросах и переносах. */
interface Entry {
  item: PackItem
  index: number
}

/** AR, который пакер отдаёт плитке. Для незажатой это ровно payload-соотношение
 *  (или фолбэк для 0/0), потому что width = ar * rowH по построению. Для
 *  ЗАЖАТОЙ payload вписан внутрь бокса FLOOR x rowH через contain, поэтому
 *  доминирует геометрия бокса, и AR берётся от ширины бокса; поправка
 *  CLAMP_AR_EPS держит произведение строго под полом. */
function tileAspectRatio(width: number, height: number, clamped: boolean): number {
  return clamped ? (width - CLAMP_AR_EPS) / height : width / height
}

/** Жадная группировка с SLIVER_CARRY (порт b1:954-967), дословно.
 *  Щель — элемент с AR < SLIVER_AR: на целевой высоте ему не существует
 *  законной ширины, группа из одних щелей решилась бы в высоту в десятки
 *  тысяч пикселей, поэтому такая группа не закрывается сама и вбирает
 *  следующие элементы. */
function groupGreedily(
  entries: readonly Entry[],
  containerWidth: number,
  targetHeight: number,
  fb?: ArFallbacks,
): Entry[][] {
  const minAspect = (containerWidth / targetHeight) * (1 - TOL)
  const maxAspect = (containerWidth / targetHeight) * (1 + TOL)

  const groups: Entry[][] = []
  let current: Entry[] = []
  let sum = 0

  for (let n = 0; n < entries.length; n++) {
    const entry = entries[n]!
    const ar = effAr(entry.item, fb)
    if (current.length && sum + ar > maxAspect) {
      groups.push(current)
      current = []
      sum = 0
    }
    current.push(entry)
    sum += ar

    let allSliver = true
    for (const candidate of current) {
      if (effAr(candidate.item, fb) >= SLIVER_AR) {
        allSliver = false
        break
      }
    }
    if (allSliver && n + 1 < entries.length) continue

    if (sum < minAspect) continue
    groups.push(current)
    current = []
    sum = 0
  }
  if (current.length) groups.push(current)
  return groups
}

/** Разложить вход на ряды одинаковой высоты, флашащих контейнер. */
export function packRows(
  items: PackerInput,
  containerWidth: number,
  fb?: ArFallbacks,
  targetHeight: number = TARGET_H,
): PackResult {
  const empty: PackResult = {
    rows: [],
    width: containerWidth,
    targetHeight,
    clamped: 0,
    dropped: 0,
    shortRows: 0,
    outOfBand: 0,
    minAspect: 0,
    maxAspect: 0,
  }
  // Контейнер уже ПОСТОРОЖНЕЕ пола: тогда ни одна честная ширина не может
  // быть >= FLOOR, и hold-группировка начала бы терять элементы по одной.
  if (items.length === 0 || !(containerWidth >= FLOOR)) return empty

  const minAspect = (containerWidth / targetHeight) * (1 - TOL)
  const maxAspect = (containerWidth / targetHeight) * (1 + TOL)

  const entries: Entry[] = items.map((item, index) => ({ item, index }))
  const groups = groupGreedily(entries, containerWidth, targetHeight, fb)

  const rows: RowPlan[] = []
  let clamped = 0
  let dropped = 0
  let shortRows = 0
  let outOfBand = 0
  let pending: Entry[] = []

  for (const group of groups) {
    // Выброшенное из ПРЕДЫДУЩЕГО решения идёт перед этим рядом: по входному
    // порядку оно действительно было раньше.
    const candidates = pending.concat(group)
    pending = []
    const popped: Entry[] = []

    let solve = null as ReturnType<typeof solveRow>
    for (let guard = 0; guard <= candidates.length; guard++) {
      solve = solveRow(
        candidates.map((entry) => entry.item),
        containerWidth,
        fb,
      )
      if (solve) break
      const removed = candidates.pop()
      if (!removed) break
      popped.push(removed)
      dropped++
    }
    // Последние выброшенные шли в конце своего ряда, поэтому в следующий они
    // должны войти В НАЧАЛЕ: reverse возвращает исходный порядок.
    pending = popped.reverse()
    if (!solve || !candidates.length) {
      if (candidates.length || popped.length) shortRows++
      continue
    }

    const kept = candidates.length
    const tiles: PlacedTile[] = []
    for (let i = 0; i < kept; i++) {
      const entry = candidates[i]!
      const width = solve.widths[i]!
      const isClamped = solve.floored[i] === true
      if (isClamped) clamped++
      tiles.push({
        index: entry.index,
        path: entry.item.path,
        width,
        height: solve.rowH,
        aspectRatio: tileAspectRatio(width, solve.rowH, isClamped),
        clamped: isClamped,
        crop: needsCrop(entry.item),
      })
    }
    if (solve.rowH < ROW_H_MIN || solve.rowH > ROW_H_MAX) outOfBand++
    rows.push({
      rowH: solve.rowH,
      tiles,
      naturalWidths: solve.naturals.slice(0, kept),
      shortBy: solve.shortBy,
    })
  }

  return {
    rows,
    width: containerWidth,
    targetHeight,
    clamped,
    dropped,
    shortRows,
    outOfBand,
    minAspect,
    maxAspect,
  }
}

// Реэкспорт контракта пакера одним входом: тест-сьют импортирует всё отсюда.
export {
  AR_FALLBACK,
  AR_FALLBACK_VIDEO,
  CROP_AR_MAX,
  CROP_AR_MIN,
  FLOOR,
  GAP,
  TARGET_H,
  TOL,
} from './constants'
export { effectiveAspectRatio, needsCrop } from './aspect'
export { solveRow } from './solveRow'
export type { ArFallbacks, PackItem, PackerInput, PackResult, PlacedTile, RowPlan } from './types'
