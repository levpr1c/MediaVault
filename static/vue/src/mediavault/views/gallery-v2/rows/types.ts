// ─── Контракты чистого пакера выровненных рядов (порт b1) ───────────────────
//
// Ни одного DOM-объекта: пакер — чистая функция от (вход, ширина контейнера).
// Ширина приходит АРГУМЕНТОМ, а не из глобального окна: проект запрещает
// чтение ширины окна (5 сьютов это проверяют), контейнер меряется
// ResizeObserver, поэтому единственный источник истины — аргумент.
//
// Порядок типов: PackItem (вход) -> PlacedTile (плитка) -> RowPlan (ряд)
// -> PackResult (раскладка целиком).

/** Минимальный срез GalleryItem, который нужен пакеру.
 *  `width`/`height` nullable: media_helpers.py:230-236 отдаёт (0,0) при провале
 *  PIL, а часть payload-ов приходит вообще без размеров. */
export interface PackItem {
  path: string
  name?: string
  tags?: string
  type?: string
  width?: number | null
  height?: number | null
}

/** Вход пакера: массив в ПОРЯДКЕ ИДЕНТИЧНОСТИ. Сортировать запрещено —
 *  визуальный порядок обязан совпасть с DOM, иначе ломается Tab и j/k. */
export type PackerInput = readonly PackItem[]

/** Плитка, размещённая в ряду. Ширина — ширина БОКСА (border-box), поэтому
 *  сумма ширин ряда плюс промежутки даёт ровно ширину контейнера. */
export interface PlacedTile {
  /** Индекс во ВХОДНОМ массиве. Идентичность, не сортировка. */
  index: number
  path: string
  /** Ширина бокса плитки, px, включая рамку (border-box). */
  width: number
  /** Высота бокса плитки = высота ряда, px. */
  height: number
  /** AR бокса, который надо задать плитке: width/height.
   *  Для незажатой плитки это ровно payload-AR (или фолбэк для 0/0);
   *  для зажатой — геометрия бокса FLOOR x rowH, потому что её payload
   *  вписан внутрь через contain и доминирует именно бокс. */
  aspectRatio: number
  /** Натуральная ширина была < FLOOR -> зажата снизу до пола. */
  clamped: boolean
  /** AR payload-а вне окна кропа [CROP_AR_MIN, CROP_AR_MAX]. */
  crop: boolean
}

/** Один ряд: все плитки одной высоты, сумма ширин флашит контейнер. */
export interface RowPlan {
  /** Высота ряда, px. Одинакова для всех плиток ряда. */
  rowH: number
  tiles: PlacedTile[]
  /** Натуральные ширины (ar_i * rowH) до зажима — нужны для диагностики. */
  naturalWidths: number[]
  /** На сколько ряд короче W (только для ряда из одних щелей). */
  shortBy: number
}

/** Итог раскладки + диагностика, повторяющая счётчики b1. */
export interface PackResult {
  rows: RowPlan[]
  /** Ширина контейнера, для которой решено. */
  width: number
  /** Целевая высота ряда, выведенная из плотности. */
  targetHeight: number
  /** Сколько плиток зажато до пола. */
  clamped: number
  /** Сколько плиток выброшено из групп при решении (и перенесено дальше). */
  dropped: number
  /** Ряды, которые не удалось полностью заполнить. */
  shortRows: number
  /** Ряды вне объявленного диапазона высот (заявленное отклонение b1). */
  outOfBand: number
  /** Границы жадного накопления по сумме AR. */
  minAspect: number
  maxAspect: number
}

/** Фолбэки AR для отсутствующих размеров, раздельно по типу файла. */
export interface ArFallbacks {
  image: number
  video: number
}

/** Результат точного решения одного ряда. null => пол не выставим. */
export interface RowSolve {
  /** Ширины боксов, px. Сумма + GAP*(k-1) === W точно. */
  widths: number[]
  /** Высота ряда, px. */
  rowH: number
  /** Маска зажима: natural < FLOOR. */
  floored: boolean[]
  /** Натуральные ширины ar_i * rowH. */
  naturals: number[]
  /** Недостача до W; 0 в нормальном случае. */
  shortBy: number
}
