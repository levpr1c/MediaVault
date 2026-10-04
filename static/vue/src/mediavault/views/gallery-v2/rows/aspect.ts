// ─── Классификация элементов по AR (порт b1:666-714) ───────────────────────
//
// Здесь единственное место, где решается, какое соотношение у элемента на
// самом деле. Классификация нужна и раскладке (effAr), и UI (флаги), и
// ниже — две разные вещи, которые постоянно путают:
//
//   effAr  — AR для АРИФМЕТИКИ: payload-соотношение, без клампов.
//   boxAr  — AR для БОКСА: payload, зажатый в окно кропа (сервер ведь
//            отдаёт миниатюру, обрезанную по центру до 21:9).
//
// Ловушка, из-за которой эти две величины нельзя слить: у 16 строк живого
// корпуса отдаваемое соотношение НЕ равно соотношению payload, потому что
// thumbnail.py:78-87 кропит всё вне [9/21, 21/9]. Если флаг «кроп» считать
// по отданной миниатюре, UI покажет идеально ровные картинки и потеряет сам
// факт обрезки — поэтому needsCrop судит по PAYLOAD.

import type { PackItem } from './types'
import {
  AR_BOX_MAX,
  AR_BOX_MIN,
  AR_FALLBACK,
  AR_FALLBACK_VIDEO,
  CROP_AR_MAX,
  CROP_AR_MIN,
  SLIVER_CLASS_AR,
} from './constants'
import type { ArFallbacks } from './types'

/** Фолбэки по умолчанию: видео — 16/9, всё остальное — 3/4. */
export const DEFAULT_FALLBACKS: ArFallbacks = {
  image: AR_FALLBACK,
  video: AR_FALLBACK_VIDEO,
}

function isVideo(item: PackItem): boolean {
  return item.type === 'video'
}

/** Есть ли пригодные размеры. (0,0) — норма для видео и для провала PIL
 *  (media_helpers.py:230-236), а payload может прийти и вовсе без размеров. */
export function hasDimensions(item: PackItem): boolean {
  return (item.width ?? 0) > 0 && (item.height ?? 0) > 0
}

/** Класс «0x0»: размеров в строке БД нет вовсе. Порядок бейджа в UI — info,
 *  потому что это НЕ ошибка данных, а нормальный случай корпуса. */
export function isDim(item: PackItem): boolean {
  return !hasDimensions(item)
}

/** Действующий AR для арифметики пакера. Никогда не 0: `aspect-ratio: 0/0` —
 *  невалидный CSS, который молча убирает бокс, поэтому фолбэк обязателен.
 *  Фолбэк выбирается по ТИПУ ФАЙЛА, а не по порядку обхода. */
export function effAr(item: PackItem, fb?: ArFallbacks): number {
  if (hasDimensions(item)) return item.width! / item.height!
  const fallbacks = fb ?? DEFAULT_FALLBACKS
  return isVideo(item) ? fallbacks.video : fallbacks.image
}

/** Публичное имя, под которым тест контракта импортирует effAr. */
export const effectiveAspectRatio = effAr

/** AR для БОКСА: payload, зажатый в окно кропа сервера. Раскладку это не
 *  трогает — она сама берёт effAr; значение нужно только картинке в боксе. */
export function boxAr(item: PackItem, lo?: number): number {
  const low = lo ?? AR_BOX_MIN
  if (!hasDimensions(item)) return DEFAULT_FALLBACKS.image
  const ar = item.width! / item.height!
  return Math.min(Math.max(ar, low), AR_BOX_MAX)
}

/** Класс «щель»: AR настолько мал, что на целевой высоте ряда элементу не
 *  существует законной ширины. Порог жёсткий (порт b1:680). */
export function isSliver(item: PackItem): boolean {
  if (!hasDimensions(item)) return false
  return item.width! / item.height! < SLIVER_CLASS_AR
}

/** Класс «высокая»: AR ниже нижней границы кропа, поэтому отдаваемая
 *  миниатюра будет 9:21, и её соотношение разойдётся с payload. */
export function isTall(item: PackItem): boolean {
  if (!hasDimensions(item)) return false
  const ar = item.width! / item.height!
  return ar >= SLIVER_CLASS_AR && ar < CROP_AR_MIN
}

/** Класс «21:9»: AR выше верхней границы кропа — payload-панорама. */
export function isWide(item: PackItem): boolean {
  if (!hasDimensions(item)) return false
  return item.width! / item.height! > CROP_AR_MAX
}

/** Требует ли сервер центрового кропа. Судится ТОЛЬКО по payload: 0/0 кропом
 *  не считается (нечего кропить), а фолбэкный AR не может триггерить кроп,
 *  потому что сервер про этот файл ничего не знает. */
export function needsCrop(item: PackItem): boolean {
  if (!hasDimensions(item)) return false
  const ar = item.width! / item.height!
  return ar < CROP_AR_MIN || ar > CROP_AR_MAX
}

/** Классы элемента одним объектом — удобно для дебага и для тестов. */
export interface TileClasses {
  dim: boolean
  sliver: boolean
  tall: boolean
  wide: boolean
  crop: boolean
}

export function tileClasses(item: PackItem): TileClasses {
  return {
    dim: isDim(item),
    sliver: isSliver(item),
    tall: isTall(item),
    wide: isWide(item),
    crop: needsCrop(item),
  }
}

/** Гейтовые data-атрибуты плитки. Ключи совпадают с тем, что ищут
 *  docs/visions/tools/gates.mjs, поэтому флаг обязан быть в DOM, а не теряться
 *  в CSS: дефект, который видно только на скриншоте, невозможно отловить. */
export function tileFlags(item: PackItem, clamped = false): Record<string, string> {
  const classes = tileClasses(item)
  const flags: Record<string, string> = {}
  if (classes.crop) flags['data-crop'] = '1'
  if (classes.sliver) flags['data-sliver'] = '1'
  if (clamped) flags['data-clamped'] = '1'
  if (classes.dim || classes.sliver || classes.tall || classes.wide || classes.crop) {
    flags['data-flag'] = '1'
  }
  return flags
}
