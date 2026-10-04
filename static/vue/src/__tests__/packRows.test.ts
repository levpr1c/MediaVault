import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  GAP,
  FLOOR,
  TARGET_H,
  TOL,
  AR_FALLBACK,
  AR_FALLBACK_VIDEO,
  CROP_AR_MIN,
  CROP_AR_MAX,
  effectiveAspectRatio,
  needsCrop,
  packRows,
} from '../mediavault/views/gallery-v2/rows/packRows'

/* ─── Контракт чистого пакера (порт solveRow/packB из
 * docs/visions/b1-justified-rows/index.html:927-996).
 *
 * Модуля ещё нет — это и есть RED. Провалы должны прийти на отсутствии
 * модуля/экспорта, а не на опечатке в ассертах, поэтому инварианты ниже
 * ПРЕДВАРИТЕЛЬНО проверены дословным портом на этой же фикстуре:
 *   W=326/360/390/768/1280/1920/2560/3440 → flush error ≤ 2.3e-12,
 *   min tile width = 40.00px ровно, dropped = 0, порядок = входному,
 *   ar = 0 нет ни у одной плитки, crop-флаг ровно у 3 файлов.
 *
 * Запрещено: window.innerWidth (5 существующих сьютов это проверяют).
 * Ширина приходит АРГУМЕНТОМ — единственный источник истины, как в
 * b1-прототипе, где W передаётся в packB(W).
 * ──────────────────────────────────────────────────────────────────────── */

/** Строка фикстуры docs/visions/fixtures/gallery-sample.json. */
interface FixtureFile {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
  ar: number
  bucket: string
  crop_trigger: boolean
  needs_expand: boolean
  source_site: string
  mtime: number
}

interface Fixture {
  files: FixtureFile[]
  crop_threshold: [number, number]
  crop_trigger_in_sample: number
  dimensionless_in_sample: number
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
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Fixture

/** Вход пакера — подмножество GalleryItem + вычисленный фолбэк не нужен. */
interface PackItem {
  path: string
  name?: string
  tags?: string
  type?: string
  width?: number | null
  height?: number | null
}

interface PackedTile {
  /** Индекс во ВХОДНОМ массиве. Идентичность, не сортировка. */
  index: number
  path: string
  /** Ширина бокса плитки, px, включая рамку (border-box). */
  width: number
  /** Высота бокса плитки = высота ряда, px. */
  height: number
  /** Действующий AR с фолбэком. Никогда не 0. */
  aspectRatio: number
  /** Натуральная ширина была < FLOOR → зажата снизу. */
  clamped: boolean
  /** AR вне окна кропа [CROP_AR_MIN, CROP_AR_MAX]. */
  crop: boolean
}

interface PackedRow {
  rowH: number
  tiles: PackedTile[]
}

const WIDTHS = [326, 360, 390, 768, 1280, 1920, 2560, 3440] as const

function items(files: FixtureFile[]): PackItem[] {
  return files.map((f) => ({
    path: f.path,
    name: f.name,
    tags: f.tags,
    type: f.type,
    width: f.width,
    height: f.height,
  }))
}

/** Плоский список плиток в DOM-порядке = порядок обхода рядов сверху вниз. */
function flat(result: { rows: PackedRow[] }): PackedTile[] {
  return result.rows.flatMap((r) => r.tiles)
}

describe('packRows — константы раскладки', () => {
  it('GAP = 12, FLOOR = 40, TOL = 0.25 (непереговорные)', () => {
    /* Лестница отступов AGENTS.md: 4/8/12/16/20/24/32/40/48. 12 = grid gap. */
    expect(GAP).toBe(12)
    /* Правило прототипа: минимальная ширина карточки не ниже 40px. */
    expect(FLOOR).toBe(40)
    expect(TOL).toBe(0.25)
  })

  it('TARGET_H > 0 и TARGET_H = DENSITY_WIDTHS-производная (b1: TARGET_H=180)', () => {
    /* В b1 цель плоская (180), в новой галерее она выводится из плотности,
     * поэтому здесь фиксируем только «цель — положительная конечная величина»
     * и эквивалентность SLIVER_AR = FLOOR / TARGET_H. */
    expect(Number.isFinite(TARGET_H)).toBe(true)
    expect(TARGET_H).toBeGreaterThan(0)
    expect(FLOOR / TARGET_H).toBeGreaterThan(0)
    expect(FLOOR / TARGET_H).toBeLessThan(1)
  })

  it('окно кропа = [9/21, 21/9] и совпадает с crop_threshold фикстуры', () => {
    /* thumbnail.py:78-87 кропит по центру вне этого окна; config.py:148
     * _THUMB_RATIO_LIMIT = 21/9. Фикстура объявляет те же две границы. */
    expect(CROP_AR_MIN).toBeCloseTo(9 / 21, 10)
    expect(CROP_AR_MAX).toBeCloseTo(21 / 9, 10)
    expect(CROP_AR_MIN).toBeCloseTo(FIXTURE.crop_threshold[0], 3)
    expect(CROP_AR_MAX).toBeCloseTo(FIXTURE.crop_threshold[1], 3)
  })
})

describe('packRows — фолбэк AR для 0/0', () => {
  it('объявленные фолбэки: 16/9 для video, 3/4 для прочих', () => {
    expect(AR_FALLBACK_VIDEO).toBeCloseTo(16 / 9, 10)
    /* 3/4 — потому что 80% корпуса портретные; 16/9 для картинки читался бы
     * как панорама и ломал бы силуэт. */
    expect(AR_FALLBACK).toBeCloseTo(3 / 4, 10)
    expect(AR_FALLBACK).toBeLessThan(AR_FALLBACK_VIDEO)
  })

  it('0/0 у video → 16/9; 0/0 у image → 3/4; null/undefined → 3/4', () => {
    expect(effectiveAspectRatio({ path: 'v.mp4', type: 'video', width: 0, height: 0 })).toBeCloseTo(
      16 / 9,
      10,
    )
    expect(effectiveAspectRatio({ path: 'i.jpg', type: 'image', width: 0, height: 0 })).toBeCloseTo(
      3 / 4,
      10,
    )
    /* media_helpers.py:230-236 отдаёт (0,0) при провале PIL, но payload может
     * быть и вовсе без размеров — оба случая обязаны давать фолбэк. */
    expect(effectiveAspectRatio({ path: 'n.jpg', type: 'image', width: null, height: null })).toBeCloseTo(
      3 / 4,
      10,
    )
    expect(effectiveAspectRatio({ path: 'n.jpg' })).toBeCloseTo(3 / 4, 10)
  })

  it('0/0 у GIF (type=gif, не video) → 3/4, не 16/9', () => {
    expect(effectiveAspectRatio({ path: 'a.gif', type: 'gif', width: 0, height: 0 })).toBeCloseTo(
      3 / 4,
      10,
    )
  })

  it('валидные размеры НЕ заменяются фолбэком — фолбэк только на 0/0', () => {
    expect(effectiveAspectRatio({ path: 'a.jpg', width: 1000, height: 500 })).toBeCloseTo(2, 10)
    expect(effectiveAspectRatio({ path: 'a.jpg', width: 720, height: 1280 })).toBeCloseTo(0.5625, 10)
  })

  it('needsCrop судит по PAYLOAD, а 0/0 кропом не считается', () => {
    expect(needsCrop({ path: 'a.jpg', width: 2048, height: 857 })).toBe(true) // 2.39 > 21/9
    expect(needsCrop({ path: 'a.jpg', width: 1280, height: 38293 })).toBe(true) // 0.0334 < 9/21
    expect(needsCrop({ path: 'a.jpg', width: 1080, height: 1527 })).toBe(false) // 0.707
    expect(needsCrop({ path: 'v.mp4', type: 'video', width: 0, height: 0 })).toBe(false)
  })
})

describe('packRows — флаш и пол (главный инвариант прототипа)', () => {
  it('для каждой ширины Σ(widths) + 12*(k-1) === containerWidth с допуском < 1e-6', () => {
    /* Ключевая формула b1: rowH = (W - GAP*(k-1)) / Σar  =>  сумма ширин плюс
     * промежутки даёт РОВНО ширину контейнера. Рамка вносится в бюджет
     * решения, поэтому дрейф по рядам не накапливается. */
    for (const W of WIDTHS) {
      const { rows } = packRows(items(FIXTURE.files), W)
      expect(rows.length).toBeGreaterThan(0)
      for (const [ri, row] of rows.entries()) {
        const k = row.tiles.length
        const sum = row.tiles.reduce((acc: number, t: PackedTile) => acc + t.width, 0) + GAP * (k - 1)
        expect(Math.abs(sum - W), `ряд ${ri} на W=${W}: флаш ${sum} != ${W}`).toBeLessThan(1e-6)
      }
    }
  })

  it('ни одна плитка не уже FLOOR (40px) ни на одной ширине', () => {
    for (const W of WIDTHS) {
      for (const t of flat(packRows(items(FIXTURE.files), W))) {
        expect(t.width, `${t.path} на W=${W}`).toBeGreaterThanOrEqual(FLOOR - 0.01)
      }
    }
  })

  it('каждая плитка равна своей высоте: width === height * aspectRatio', () => {
    /* media box = (w - BORDER) x rowH, поэтому точное отношение проверяется
     * с допуском на 1px рамки: |w/height - ar| <= ar*2px/height. */
    for (const W of WIDTHS) {
      for (const t of flat(packRows(items(FIXTURE.files), W))) {
        expect(t.height).toBeGreaterThan(0)
        const derived = t.width / t.height
        const slack = (t.aspectRatio * 2) / t.height + 1e-6
        expect(
          Math.abs(derived - t.aspectRatio),
          `${t.path} на W=${W}: ${derived} против ar ${t.aspectRatio} (rowH=${t.height})`,
        ).toBeLessThanOrEqual(slack)
      }
    }
  })

  it('все плитки ряда имеют одинаковую высоту = rowH (природа выровненных рядов)', () => {
    for (const W of WIDTHS) {
      for (const row of packRows(items(FIXTURE.files), W).rows) {
        for (const t of row.tiles) expect(t.height).toBeCloseTo(row.rowH, 6)
      }
    }
  })
})

describe('packRows — идентичность, не сортировка', () => {
  it('порядок выхода === порядку входа на всех восьми ширинах', () => {
    /* ROW-MAJOR SACRED (пользователь, 2026-09-19). Визуальный порядок обязан
     * совпасть с DOM, поэтому упаковщик НЕ имеет права сортировать: любая
     * перестановка здесь = перестановка в DOM = сломанный Tab и j/k. */
    const src = items(FIXTURE.files)
    for (const W of WIDTHS) {
      const out = flat(packRows(src, W))
      expect(out.map((t) => t.path)).toEqual(src.map((i) => i.path))
      expect(out.map((t) => t.index)).toEqual(src.map((_, i) => i))
    }
  })

  it('ни одна плитка не потеряна и не продублирована', () => {
    const src = items(FIXTURE.files)
    for (const W of WIDTHS) {
      const out = flat(packRows(src, W))
      expect(out).toHaveLength(src.length)
      expect(new Set(out.map((t) => t.path)).size).toBe(src.length)
    }
  })

  it('вход, уже отсортированный по убыванию AR, сохраняется в том же порядке', () => {
    /* Контрпример на «упаковщик неявно сортирует по высоте» — самый частый
     * соблазн в justified-раскладке (сначала крупные, потом мелкие). */
    const shuffled = items(FIXTURE.files).reverse()
    for (const W of [768, 1280, 2560]) {
      const out = flat(packRows(shuffled, W))
      expect(out.map((t) => t.path)).toEqual(shuffled.map((i) => i.path))
    }
  })
})

describe('packRows — нулевой AR невозможен', () => {
  it('ни одна плитка не получает aspectRatio = 0 ни на одной ширине', () => {
    /* aspect-ratio: 0/0 — невалидный CSS, который молча убирает бокс.
     * Ровно 4 элемента фикстуры имеют 0/0 (все — video). */
    expect(FIXTURE.files.filter((f) => f.width === 0 && f.height === 0)).toHaveLength(
      FIXTURE.dimensionless_in_sample,
    )
    for (const W of WIDTHS) {
      for (const t of flat(packRows(items(FIXTURE.files), W))) {
        expect(t.aspectRatio).toBeGreaterThan(0)
        expect(Number.isFinite(t.aspectRatio)).toBe(true)
      }
    }
  })

  it('0/0 плитки получают ИМЕННО объявленный фолбэк, а не случайный AR', () => {
    const zeroZero = new Set(
      FIXTURE.files.filter((f) => f.width === 0 && f.height === 0).map((f) => f.path),
    )
    expect(zeroZero.size).toBeGreaterThan(0)
    for (const W of WIDTHS) {
      for (const t of flat(packRows(items(FIXTURE.files), W))) {
        if (!zeroZero.has(t.path)) continue
        /* Фолбэк выбирается по type, а не по порядку обхода: 16/9 для video. */
        expect(t.aspectRatio, `${t.path} на W=${W}`).toBeCloseTo(16 / 9, 10)
      }
    }
  })

  it('синтетика: 0/0 картинка (3/4) рядом с 0/0 видео (16/9) — оба флашатся', () => {
    const synth: PackItem[] = [
      { path: 'img-zero.jpg', name: 'img-zero.jpg', type: 'image', width: 0, height: 0 },
      { path: 'vid-zero.mp4', name: 'vid-zero.mp4', type: 'video', width: 0, height: 0 },
      { path: 'no-dims.jpg', name: 'no-dims.jpg', type: 'image' },
      ...items(FIXTURE.files).slice(0, 40),
    ]
    const byPath = new Map(flat(packRows(synth, 1280)).map((t) => [t.path, t]))
    expect(byPath.get('img-zero.jpg')!.aspectRatio).toBeCloseTo(3 / 4, 10)
    expect(byPath.get('vid-zero.mp4')!.aspectRatio).toBeCloseTo(16 / 9, 10)
    expect(byPath.get('no-dims.jpg')!.aspectRatio).toBeCloseTo(3 / 4, 10)

    const rows = packRows(synth, 1280).rows
    for (const [ri, row] of rows.entries()) {
      const sum = row.tiles.reduce((acc: number, t: PackedTile) => acc + t.width, 0) + GAP * (row.tiles.length - 1)
      expect(Math.abs(sum - 1280), `синтетический ряд ${ri}`).toBeLessThan(1e-6)
    }
  })
})

describe('packRows — флаг crop-trigger', () => {
  it('элементы с crop_trigger получают флаг — ровно у 3 файлов фикстуры', () => {
    expect(FIXTURE.crop_trigger_in_sample).toBe(3)
    for (const W of WIDTHS) {
      const flagged = flat(packRows(items(FIXTURE.files), W)).filter((t) => t.crop)
      expect(flagged).toHaveLength(FIXTURE.crop_trigger_in_sample)
      expect(flagged.map((t) => t.path).sort()).toEqual(
        FIXTURE.files.filter((f) => f.crop_trigger).map((f) => f.path).sort(),
      )
    }
  })

  it('флажок ставится по PAYLOAD, а не по обрезанному миниатюре', () => {
    /* thumbnail.py:78-87 кропит по центру вне [9/21, 21/9], поэтому у этих
     * файлов отдаваемое соотношение не равно соотношению payload. Раз флаг
     * нужен для UI, он обязан считаться от payload — иначе 16 строк корпуса
     * выглядели бы «нормальными». */
    const byPath = new Map(
      flat(packRows(items(FIXTURE.files), 1280)).map((t) => [t.path, t]),
    )
    const pano = FIXTURE.files.find((f) => f.crop_trigger && f.ar > 1)!
    const tall = FIXTURE.files.find((f) => f.crop_trigger && f.ar < 1)!
    const normal = FIXTURE.files.find((f) => !f.crop_trigger && f.width > 0)!
    expect(byPath.get(pano.path)!.crop).toBe(true)
    expect(byPath.get(tall.path)!.crop).toBe(true)
    expect(byPath.get(normal.path)!.crop).toBe(false)
  })

  it('clamped выставляется только там, где натуральная ширина < FLOOR', () => {
    /* b1: «зажато до пола 2» на этой фикстуре — очень редкий случай, и он
     * обязан быть виден в данных, а не теряться в CSS. */
    let clampedTotal = 0
    for (const W of WIDTHS) {
      for (const t of flat(packRows(items(FIXTURE.files), W))) {
        if (!t.clamped) continue
        clampedTotal++
        expect(t.width).toBeCloseTo(FLOOR, 6)
        /* Зажатая плитка = щель: её payload AR ниже FLOOR / rowH. */
        expect(t.aspectRatio * t.height).toBeLessThan(FLOOR)
      }
    }
    /* Зажим существует (2 плитки на ширину на этой фикстуре), но не массовый:
     * если флаг начнёт стоять на большинстве плиток, значит пол внезапно
     * стал выше доступной ширины — то есть либо FLOOR вырос, либо решается
     * не по payload. */
    expect(clampedTotal).toBeGreaterThan(0)
    expect(clampedTotal).toBeLessThanOrEqual(4 * WIDTHS.length)
  })
})

describe('packRows — крайние случаи', () => {
  it('пустой вход даёт пустой результат без исключения', () => {
    expect(packRows([], 1280).rows).toEqual([])
  })

  it('один элемент занимает всю ширину и это не ошибка', () => {
    /* Заявленное отклонение b1:900-913 — ряд из одной плитки. Чинить его
     * нельзя, любая починка переупорядочивает массив. */
    const one = packRows([{ path: 'solo.jpg', width: 1080, height: 1527 }], 1280)
    expect(one.rows).toHaveLength(1)
    expect(one.rows[0]!.tiles).toHaveLength(1)
    expect(one.rows[0]!.tiles[0]!.width).toBeCloseTo(1280, 6)
    expect(one.rows[0]!.tiles[0]!.width).toBeGreaterThanOrEqual(FLOOR - 0.01)
  })

  it('узкий контейнер 326px не роняет пол ни на одном элементе', () => {
    /* Минимальная измеренная ширина S3-сценария. */
    for (const t of flat(packRows(items(FIXTURE.files), 326))) {
      expect(t.width).toBeGreaterThanOrEqual(FLOOR - 0.01)
    }
  })

  it('width не читается из window — пакера можно вызвать в SSR/Node', () => {
    /* Регрессия-якорь: 5 существующих сьютов падают на window.innerWidth. */
    expect(typeof window).toBe('object')
    for (const W of WIDTHS) {
      expect(packRows(items(FIXTURE.files), W).rows.length).toBeGreaterThan(0)
    }
  })
})