// ─── Радиус скругления от длинной стороны (порт b1:701-704 radiusFor) ───────
//
// Таблица замерена на прототипе: длинная сторона 165px -> 16px, 300px -> 20px.
// Линейная интерполяция между этими двумя точками, с зажимом в [0,1], чтобы
// и очень мелкая, и очень крупная плитка не уезжали за пределы шкалы.
//
// Возврат — СТРОКА с единицами: радиус уходит в CSS custom property, и
// тесты гейтов проверяют сырое значение атрибута, а не число.

import { RADIUS_MAX, RADIUS_MIN } from './constants'

/** Длинная сторона, при которой радиус равен RADIUS_MIN. */
const LONG_MIN = 165
/** Длинная сторона, при которой радиус равен RADIUS_MAX. */
const LONG_MAX = 300

/** Радиус скругления плитки по её длинной стороне. */
export function radiusFor(longSide: number): string {
  const t = Math.min(1, Math.max(0, (longSide - LONG_MIN) / (LONG_MAX - LONG_MIN)))
  return (RADIUS_MIN + (RADIUS_MAX - RADIUS_MIN) * t).toFixed(2) + 'px'
}

/** То же числом — для мест, где нужен расчёт, а не CSS (например AR-ширины). */
export function radiusForPx(longSide: number): number {
  const t = Math.min(1, Math.max(0, (longSide - LONG_MIN) / (LONG_MAX - LONG_MIN)))
  return RADIUS_MIN + (RADIUS_MAX - RADIUS_MIN) * t
}
