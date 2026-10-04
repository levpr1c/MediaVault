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

// ─── Реэкспорт карты высот ряда (аддитивно, ничего выше не меняется) ──────────
// DENSITY_TARGET_H/targetHeightFor ОБЪЯВЛЕНЫ в rows/constants.ts, потому что
// density.ts — COMMITTED и общий с gen1: его ширины и ключ legacy-паритета
// менять нельзя, а карта «шаг плотности -> высота ряда» относится к новой
// раскладке выровненных рядов и живёт рядом с её константами. Реэкспорт
// нужен потому, что шаг плотности — это ровно то, чем выбирается высота ряда,
// то есть обе карты должны читаться из одного места выбора.
export { DENSITY_TARGET_H, targetHeightFor } from '../../views/gallery-v2/rows/constants'
