// ─── Точное решение одного ряда (порт b1:925-948 solveRow) ──────────────────
//
// Вход — кандидат в ряд, выход — либо widths с точным флашем, либо null.
// null означает ровно одно: «при FLOOR этот полос не выставить, выброси один
// элемент и посчитай заново». Это единственный выход, который не переставляет
// массив, поэтому он и выбран.
//
// КЛЮЧЕВАЯ ФОРМУЛА (KEY FORMULA):
//
//   avail = W - GAP*(k-1)
//   rowH0 = avail / Σar          ← натуральная высота ряда
//   Σ натуральных ширин = avail   ровно
//
// Дальше пол может потребовать зажима снизу. Прототип в этом месте масштабирует
// ОСТАВШИЕСЯ ширины коэффициентом `sc` (b1:945) и возвращает `rowH` = rowH0.
// Это ломает инвариант «ширина = высота x AR» у всех незажатых плиток ряда:
// они получают ширину ar*rowH*sc при высоте rowH0, то есть отношение уплывает
// на множитель sc. Здесь поэтому масштабный коэффициент входит в САМ rowH:
//
//   rowH = sc * rowH0 = (avail - FLOOR*nflo) / Σ_free ar
//
// Тогда для незажатой плитки width_i = ar_i * rowH точно по построению, а для
// зажатой width_i = FLOOR, и сумма всё равно флашит:
//
//   Σ widths = FLOOR*nflo + rowH*Σ_free ar = FLOOR*nflo + budget = avail
//
// Рамка 1px при border-box в эту арифметику НЕ входит сознательно: пакер решает
// в координатах медиа-бокса (см. BORDER в constants.ts), поэтому Σ widths +
// GAP*(k-1) === W, а «ширина = высота x AR» проверяется с допуском на рамку.

import { FLOOR, GAP } from './constants'
import { effAr } from './aspect'
import type { ArFallbacks, PackItem, RowSolve } from './types'

/** Решить один ряд кандидатов. null => пол не выставим, выброси элемент. */
export function solveRow(
  group: readonly PackItem[],
  containerWidth: number,
  fb?: ArFallbacks,
): RowSolve | null {
  const k = group.length
  if (k === 0) return null

  const avail = containerWidth - GAP * (k - 1)
  const ars = group.map((item) => effAr(item, fb))
  const sum = ars.reduce((a, b) => a + b, 0)
  if (!(avail > 0) || !(sum > 0)) return null

  const rowH0 = avail / sum
  const naturals = ars.map((ar) => ar * rowH0)
  // Зажим срабатывает строго ниже пола; 1e-9 отсекает ровно-FLOOR из-за
  // накопленной погрешности суммирования.
  const floored = naturals.map((w) => w < FLOOR - 1e-9)

  let nflo = 0
  let freeSum = 0
  let freeCount = 0
  for (let i = 0; i < k; i++) {
    if (floored[i]) nflo++
    else {
      freeSum += ars[i]!
      freeCount++
    }
  }

  // Ряд из одних щелей не выставить в пол при любом разумном контейнере:
  // натуральные ширины меньше FLOOR у всех, а сумма упёрлась бы в пол.
  // Возвращаем null — вызывающий выбросит элемент и пересчитает.
  if (nflo === k) return null

  const budget = avail - FLOOR * nflo
  if (freeCount === 0 || budget < FLOOR * freeCount) return null

  const rowH = budget / freeSum
  const widths = naturals.map((_w, i) => (floored[i] ? FLOOR : ars[i]! * rowH))

  return { widths, rowH, floored, naturals, shortBy: 0 }
}
