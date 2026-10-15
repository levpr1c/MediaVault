// ─── Density S/M/L shared contract (W2-T12) ─────────────────────────────────
// Legacy parity (gallery.js:653-662 `setThumbSize`, templates/shared/gallery.html:70-72):
//   S = 160px, M = 220px, L = 300px, localStorage key `mediavault_thumb_size`
//   holding the NUMERIC width string ('160' | '220' | '300') so legacy and Vue
//   stay interoperable. Letters are accepted leniently on read.

/** Density step. */
export type Density = 'S' | 'M' | 'L'

/** Column width per step written to `--thumb-col-width` on the grid root. */
export const DENSITY_WIDTHS: Record<Density, string> = {
  S: '160px',
  M: '220px',
  L: '300px',
}

/** Legacy-parity persistence key (gallery.js:662). */
export const DENSITY_STORAGE_KEY = 'mediavault_thumb_size'

/** Bento tile footprint per step: column width + row height. */
export interface BentoDensityPair {
  cols: string
  rows: string
}

/** Bento pairs per step written to `--bento-col/--bento-row` on the grid root.
 * Additive (T2): masonry DENSITY_WIDTHS above stay byte-identical.
 * Ported from .lavish/gallery-v3.html:113-115 (M180/230 is the base pair). */
export const BENTO_DENSITY: Record<Density, BentoDensityPair> = {
  S: { cols: '130px', rows: '175px' },
  M: { cols: '180px', rows: '230px' },
  L: { cols: '260px', rows: '310px' },
}

/** Numeric width strings legacy stores under the key. */
const WIDTH_TO_DENSITY: Record<string, Density> = {
  '160': 'S',
  '220': 'M',
  '300': 'L',
}

/** Normalize a stored/raw value to a Density; null when unknown. */
export function normalizeDensity(value: unknown): Density | null {
  if (value === 'S' || value === 'M' || value === 'L') return value
  if (typeof value === 'string' || typeof value === 'number') {
    const hit = WIDTH_TO_DENSITY[String(value).trim()]
    if (hit) return hit
  }
  return null
}

/** Read the persisted choice; null when absent/invalid/unavailable. */
export function readStoredDensity(): Density | null {
  try {
    return normalizeDensity(localStorage.getItem(DENSITY_STORAGE_KEY))
  } catch {
    return null
  }
}

/** Persist the choice as the legacy numeric width string. */
export function storeDensity(density: Density): void {
  try {
    localStorage.setItem(DENSITY_STORAGE_KEY, DENSITY_WIDTHS[density].replace('px', ''))
  } catch {
    /* storage unavailable (private mode) — density still applies live */
  }
}

// ─── Карта «шаг плотности -> высота ряда» ─────────────────────────────────
// Живёт ЗДЕСЬ, а не рядом с константами раскладки выровненных рядов, потому что
// density.ts — переживающий модуль, а каталог мёртвого поколения галереи — нет.
// Объявления прежде стояли в его `rows/constants.ts`, а отсюда шёл реэкспорт:
// это была мина на защищённом файле, потому что снос каталога сломал бы модуль,
// который трогать нельзя (ширины и ключ legacy-паритета в нём менять запрещено).
// Причина, по которой стоит здесь, ровно та, что была в том комментарии: шаг
// плотности — это и есть выбор высоты ряда, поэтому обе карты обязаны читаться
// из одного места выбора.
//
// ДУБЛЬ: тот каталог пока объявляет собственную копию этой карты (его в этой
// задаче трогать нельзя). Расхождение исчезнет вместе с ним в Todo 6 — до тех
// пор значения здесь менять нельзя. Путь к каталогу намеренно не назван: гард
// «в density.ts нет ни одной ссылки на него» — буквальный grep по исходнику.

/** Карта «плотность -> высота ряда». Решение пользователя (2026-10-04):
 *  S/M/L => ВЫСОТА РЯДА. S = мелкие и много (низкий ряд), L = крупные и мало.
 *  Значения совпадают с DENSITY_WIDTHS: это тот же бюджет на файл, только
 *  повёрнутый на 90 градусов — колонка становится рядом, поэтому ощущение
 *  плотности сохраняется при смене алгоритма. Порядок S<M<L совпадает с
 *  порядком ширин 160/220/300, а разрыв заведомо больше 24px, иначе три
 *  значения для пользователя неразличимы. */
export const DENSITY_TARGET_H: Record<Density, number> = {
  S: 160,
  M: 220,
  L: 300,
}

/** Высота ряда для шага плотности. Нормализует и букву, и число (тот же
 *  leniency-приём, что у normalizeDensity), на мусоре отдаёт M. */
export function targetHeightFor(value: unknown): number {
  const density: Density = normalizeDensity(value) ?? 'M'
  return DENSITY_TARGET_H[density]
}
