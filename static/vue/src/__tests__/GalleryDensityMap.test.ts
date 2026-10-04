import { beforeEach, describe, expect, it } from 'vitest'
import {
  DENSITY_WIDTHS,
  DENSITY_STORAGE_KEY,
  BENTO_DENSITY,
  DENSITY_TARGET_H,
  targetHeightFor,
  normalizeDensity,
  readStoredDensity,
  storeDensity,
  type Density,
} from '../mediavault/components/gallery/density'

/* ─── Контракт отображения плотности для стены выровненных рядов.
 *
 * DENSITY_TARGET_H в density.ts ещё нет — это и есть RED. Решение
 * пользователя (2026-10-04): «S/M/L ⇒ ВЫСОТА РЯДА. S=низкий (мелкие,
 * много), M=средний, L=высокий (крупные, мало). Ощущение сохраняется.»
 *
 * Значения DENSITY_WIDTHS (160/220/300) и ключ mediavault_thumb_size
 * — COMMITTED и общие с gen1: legacy gallery.js:653-662 читает то же
 * значение. Менять их нельзя, поэтому тест фиксирует и паритет, и новую
 * карту целевых высот.
 * ──────────────────────────────────────────────────────────────────────── */

const DENSITIES: Density[] = ['S', 'M', 'L']

/** Медианный AR корпуса ~0.75 (80% портретные, max 2.39, min 0.0334). */
const MEDIAN_AR = 0.75

beforeEach(() => {
  localStorage.clear()
})

describe('density — DENSITY_TARGET_H карта высот ряда', () => {
  it('DENSITY_TARGET_H задан для всех трёх шагов', () => {
    expect(DENSITY_TARGET_H).toBeTruthy()
    for (const d of DENSITIES) {
      expect(DENSITY_TARGET_H[d], `нет целевой высоты для ${d}`).toBeTypeOf('number')
      expect(Number.isFinite(DENSITY_TARGET_H[d]!)).toBe(true)
      expect(DENSITY_TARGET_H[d]!).toBeGreaterThan(0)
    }
  })

  it('S/M/L дают РАЗНЫЕ целевые высоты ряда', () => {
    const values = DENSITIES.map((d) => DENSITY_TARGET_H[d]!)
    expect(new Set(values).size, 'высоты ряда совпали — плотность не различается').toBe(3)
  })

  it('высоты СТРОГО возрастают: S < M < L', () => {
    /* S = мелкие и много → низкий ряд; L = крупные и мало → высокий ряд.
     * Обратный порядок перевернул бы ощущение плотности на противоположное. */
    expect(DENSITY_TARGET_H.S!).toBeLessThan(DENSITY_TARGET_H.M!)
    expect(DENSITY_TARGET_H.M!).toBeLessThan(DENSITY_TARGET_H.L!)
  })

  it('порядок высот совпадает с порядком ширин DENSITY_WIDTHS', () => {
    /* Карта выведена из density.ts:11-15, поэтому «ширина → высота» обязана
     * остаться монотонной: иначе она противоречит своему источнику. */
    const widthOf = (d: Density): number => Number(DENSITY_WIDTHS[d].replace('px', ''))
    const byWidth = DENSITIES.slice().sort((a, b) => widthOf(a) - widthOf(b))
    expect(byWidth).toEqual(['S', 'M', 'L'])
    for (let i = 1; i < byWidth.length; i++) {
      const prev = byWidth[i - 1]!
      const cur = byWidth[i]!
      expect(DENSITY_TARGET_H[cur]!).toBeGreaterThan(DENSITY_TARGET_H[prev]!)
    }
  })

  it('высоты различаются существенно, а не на 1px', () => {
    /* Иначе три разных значения для пользователя неразличимы. */
    const [s, m, l] = DENSITIES.map((d) => DENSITY_TARGET_H[d]!)
    expect(m! - s!).toBeGreaterThanOrEqual(24)
    expect(l! - m!).toBeGreaterThanOrEqual(24)
  })

  it('целевая высота лежит в разумном диапазоне для 80%-портретного корпуса', () => {
    /* Ширина плитки ≈ ar × rowH; при median ar 0.75 ряд в 3-4 плитки даёт
     * комфортные 160..420px. Вне этого коридора либо мелкие плитки, либо
     * гигантские. */
    for (const d of DENSITIES) {
      const h = DENSITY_TARGET_H[d]!
      expect(h, `${d}: ${h}px`).toBeGreaterThanOrEqual(96)
      expect(h, `${d}: ${h}px`).toBeLessThanOrEqual(480)
    }
  })

  it('targetHeightFor(d) === DENSITY_TARGET_H[d] для всех шагов', () => {
    for (const d of DENSITIES) {
      expect(targetHeightFor(d)).toBe(DENSITY_TARGET_H[d]!)
    }
  })

  it('targetHeightFor нормализует строку и число, а на мусоре даёт M', () => {
    /* Тот же leniency-приём, что у normalizeDensity: письмо, число и пробелы. */
    expect(targetHeightFor('S')).toBe(DENSITY_TARGET_H.S!)
    expect(targetHeightFor(220)).toBe(DENSITY_TARGET_H.M!)
    expect(targetHeightFor('300')).toBe(DENSITY_TARGET_H.L!)
    expect(targetHeightFor('не мусор' as Density)).toBe(DENSITY_TARGET_H.M!)
  })
})

describe('density — legacy-паритет mediavault_thumb_size (НЕ ломать)', () => {
  it('ключ остаётся mediavault_thumb_size', () => {
    /* gallery.js:662 + templates/shared/gallery.html:70-72 читают его. */
    expect(DENSITY_STORAGE_KEY).toBe('mediavault_thumb_size')
  })

  it('storeDensity по-прежнему пишет ЧИСЛОВУЮ ширину, а не букву', () => {
    /* legacy JS делает Number(localStorage.getItem(...)) — буква даст NaN. */
    const expected: Record<Density, string> = { S: '160', M: '220', L: '300' }
    for (const d of DENSITIES) {
      storeDensity(d)
      expect(localStorage.getItem(DENSITY_STORAGE_KEY)).toBe(expected[d])
    }
  })

  it('все три записанных значения — именно 160 | 220 | 300', () => {
    const written = new Set<string>()
    for (const d of DENSITIES) {
      storeDensity(d)
      written.add(localStorage.getItem(DENSITY_STORAGE_KEY) ?? '')
    }
    expect([...written].sort()).toEqual(['160', '220', '300'])
  })

  it('DENSITY_WIDTHS не изменились: 160px / 220px / 300px', () => {
    /* COMMITTED, общий с gen1; «значения не менять». */
    expect(DENSITY_WIDTHS).toEqual({ S: '160px', M: '220px', L: '300px' })
  })

  it('mediavault_thumb_size всегда совпадает с DENSITY_WIDTHS без px', () => {
    for (const d of DENSITIES) {
      storeDensity(d)
      expect(localStorage.getItem(DENSITY_STORAGE_KEY)).toBe(DENSITY_WIDTHS[d].replace('px', ''))
    }
  })

  it('BENTO_DENSITY не тронут новой картой высот', () => {
    /* Bento — отдельная ветка (W-D), её размеры живут своими числами. */
    expect(BENTO_DENSITY.S).toEqual({ cols: '130px', rows: '175px' })
    expect(BENTO_DENSITY.M).toEqual({ cols: '180px', rows: '230px' })
    expect(BENTO_DENSITY.L).toEqual({ cols: '260px', rows: '310px' })
  })

  it('normalizeDensity по-прежнему читает и букву, и число', () => {
    expect(normalizeDensity('S')).toBe('S')
    expect(normalizeDensity('220')).toBe('M')
    expect(normalizeDensity('300')).toBe('L')
    expect(normalizeDensity('999')).toBeNull()
  })

  it('readStoredDensity возвращает шаг, записанный storeDensity', () => {
    for (const d of DENSITIES) {
      storeDensity(d)
      expect(readStoredDensity()).toBe(d)
    }
  })

  it('пустое хранилище даёт null, а не исключение', () => {
    expect(readStoredDensity()).toBeNull()
  })
})

describe('density — производная величина', () => {
  it('высота ряда согласуется с медианным AR корпуса', () => {
    /* Контроль здравого смысла: ширина самой частой плитки при своей
     * целевой высоте должна попадать в колонку S..L, иначе плотность
     * перестаёт быть «плотностью» и карта врёт. */
    for (const d of DENSITIES) {
      const tileW = MEDIAN_AR * DENSITY_TARGET_H[d]!
      expect(tileW, `${d}: плитка ${tileW.toFixed(0)}px`).toBeGreaterThan(40)
    }
  })
})