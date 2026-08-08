import { onUnmounted, watch, type Ref } from 'vue'

/**
 * useTilt — 3D-наклон элемента за курсором + spotlight-пятно.
 *
 * Паттерн демо C: углы доводятся к цели через lerp (по умолчанию 0.15) в
 * ОБЩЕМ rAF-цикле, который крутится только пока есть недоведённые элементы
 * и останавливается, когда анимировать нечего. При pointerleave цели
 * обнуляются — элемент плавно возвращается в плоскость, затем transform
 * сбрасывается (не оставляет inline-мусора).
 *
 * Spotlight: позиция пятна (--mx/--my) НЕ пишется мгновенно на pointermove —
 * она интерполируется в том же rAF-цикле к целевой позиции по времени
 * (экспоненциальное приближение, постоянная времени SPOT_TIME_MS ≈ 300 ms),
 * поэтому пятно плавно дрейфует за курсором с задержкой ~0.3 с независимо
 * от частоты кадров. На pointerleave пятно так же плавно возвращается
 * в точку покоя (restX/restY).
 *
 * CSS-переменные:
 *   --mx / --my — позиция курсора (0–100%) для spotlight-градиента
 *   (radial-gradient at var(--mx) var(--my), ... — стили в T5).
 *
 * Слушатели пассивные; cleanup в onUnmounted — отмена rAF и слушателей
 * (риск утечек при навигации между вью).
 */

export interface TiltOptions {
  /** Максимальный угол наклона по каждой оси, градусы. */
  maxDeg?: number
  /** Коэффициент lerp за кадр (0..1). */
  lerp?: number
  /** Перспектива transform, px. */
  perspective?: number
  /** Позиция spotlight в покое, % (0..100). По умолчанию центр — 50/50. */
  restX?: number
  /** Позиция spotlight в покое, % (0..100). По умолчанию центр — 50/50. */
  restY?: number
}

/** Элемент, участвующий в общем rAF-цикле. */
interface TiltItem {
  el: HTMLElement
  /** Текущие углы (интерполируются к целевым). */
  curX: number
  curY: number
  /** Целевые углы. */
  targetX: number
  targetY: number
  /** Текущая позиция spotlight, % (0..100). */
  curMX: number
  curMY: number
  /** Целевая позиция spotlight, % (0..100). */
  targetMX: number
  targetMY: number
  /** Точка покоя spotlight, % (0..100). */
  restX: number
  restY: number
  maxDeg: number
  lerp: number
  perspective: number
}

// ─── Общий rAF-цикл (паттерн демо C) ─────────────────────────────────────────

const active = new Set<TiltItem>()
let rafId: number | null = null
/** Метка времени последнего кадра — для dt-зависимого сглаживания позиции. */
let lastFrame = 0

/** Порог сходимости к нулю — ниже него transform сбрасывается. */
const SETTLE_EPS = 0.04
/** Порог сходимости позиции spotlight к цели, % (0..100). */
const POSITION_EPS = 0.5
/** Постоянная времени экспоненциального сглаживания позиции, ms (~0.3 с задержка). */
const SPOT_TIME_MS = 300
/** Максимальный dt между кадрами, ms (clamp — после скрытой вкладки rAF не тикал). */
const MAX_FRAME_MS = 250

function frame(): void {
  rafId = null
  const now = performance.now()
  const dt = Math.min(Math.max(now - lastFrame, 0), MAX_FRAME_MS)
  lastFrame = now
  // Экспоненциальный фактор приближения: 1 - exp(-dt/τ). От времени, не от
  // кадров — задержка ~τ остаётся одинаковой на любой частоте rAF.
  const spot = 1 - Math.exp(-dt / SPOT_TIME_MS)
  for (const it of Array.from(active)) {
    // Spotlight: плавный дрейф к целевой позиции (за курсором с задержкой).
    it.curMX += (it.targetMX - it.curMX) * spot
    it.curMY += (it.targetMY - it.curMY) * spot
    // Углы: прежний per-frame lerp — отклик как раньше, быстрее пятна.
    it.curX += (it.targetX - it.curX) * it.lerp
    it.curY += (it.targetY - it.curY) * it.lerp
    const settled =
      it.targetX === 0 &&
      it.targetY === 0 &&
      it.targetMX === it.restX &&
      it.targetMY === it.restY &&
      Math.abs(it.curX) < SETTLE_EPS &&
      Math.abs(it.curY) < SETTLE_EPS &&
      Math.abs(it.curMX - it.restX) < POSITION_EPS &&
      Math.abs(it.curMY - it.restY) < POSITION_EPS
    if (settled) {
      it.el.style.transform = ''
      // Пятно встало в точку покоя — фиксируем точные значения.
      it.el.style.setProperty('--mx', `${it.restX}%`)
      it.el.style.setProperty('--my', `${it.restY}%`)
      active.delete(it)
      continue
    }
    it.el.style.setProperty('--mx', `${it.curMX.toFixed(1)}%`)
    it.el.style.setProperty('--my', `${it.curMY.toFixed(1)}%`)
    it.el.style.transform =
      `perspective(${it.perspective}px) rotateX(${it.curX.toFixed(2)}deg) rotateY(${it.curY.toFixed(2)}deg)`
  }
  if (active.size > 0) rafId = requestAnimationFrame(frame)
}

function schedule(it: TiltItem): void {
  active.add(it)
  if (rafId === null) {
    // Первый кадр после простоя: dt ≈ 0, чтобы позиция не прыгнула к цели.
    lastFrame = performance.now()
    rafId = requestAnimationFrame(frame)
  }
}

// ─── Composable ──────────────────────────────────────────────────────────────

export function useTilt(elRef: Ref<HTMLElement | null>, options: TiltOptions = {}) {
  const maxDeg = options.maxDeg ?? 5
  const lerp = options.lerp ?? 0.15
  const perspective = options.perspective ?? 600
  const restX = options.restX ?? 50
  const restY = options.restY ?? 50
  let item: TiltItem | null = null

  function onPointerMove(e: PointerEvent): void {
    const el = elRef.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    if (!item) {
      item = { el, curX: 0, curY: 0, targetX: 0, targetY: 0, curMX: restX, curMY: restY, targetMX: 0, targetMY: 0, restX, restY, maxDeg, lerp, perspective }
    }
    // Spotlight: целимся в курсор — само пятно интерполируется в rAF-цикле.
    item.targetMX = x * 100
    item.targetMY = y * 100
    // Наклон: по Y зеркалим (курсор сверху → верх карточки отворачивается).
    item.targetX = -(y - 0.5) * 2 * maxDeg
    item.targetY = (x - 0.5) * 2 * maxDeg
    schedule(item)
  }

  function onPointerLeave(): void {
    const el = elRef.value
    if (!el) return
    // Пятно плавно возвращается в точку покоя, углы уходят в ноль.
    if (item) {
      item.targetMX = restX
      item.targetMY = restY
      item.targetX = 0
      item.targetY = 0
      schedule(item)
    }
  }

  function bind(el: HTMLElement): void {
    // prefers-reduced-motion: tilt/spotlight отключены — слушатели не вешаем,
    // inline-переменные --mx/--my остаются на дефолте (CSS-fallback = точка покоя).
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.addEventListener('pointermove', onPointerMove, { passive: true })
    el.addEventListener('pointerleave', onPointerLeave, { passive: true })
  }

  function unbind(el: HTMLElement): void {
    el.removeEventListener('pointermove', onPointerMove)
    el.removeEventListener('pointerleave', onPointerLeave)
  }

  watch(
    elRef,
    (el, prev) => {
      if (prev) {
        unbind(prev)
        // Элемент сменился — старый item из общего цикла убираем.
        if (item) {
          active.delete(item)
          item = null
        }
      }
      if (el) bind(el)
    },
    { immediate: true },
  )

  onUnmounted(() => {
    const el = elRef.value
    if (el) unbind(el)
    if (item) {
      active.delete(item)
      item = null
    }
  })
}
