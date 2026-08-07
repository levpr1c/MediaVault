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
  maxDeg: number
  lerp: number
  perspective: number
}

// ─── Общий rAF-цикл (паттерн демо C) ─────────────────────────────────────────

const active = new Set<TiltItem>()
let rafId: number | null = null

/** Порог сходимости к нулю — ниже него transform сбрасывается. */
const SETTLE_EPS = 0.04

function frame(): void {
  rafId = null
  for (const it of Array.from(active)) {
    it.curX += (it.targetX - it.curX) * it.lerp
    it.curY += (it.targetY - it.curY) * it.lerp
    const settled =
      it.targetX === 0 &&
      it.targetY === 0 &&
      Math.abs(it.curX) < SETTLE_EPS &&
      Math.abs(it.curY) < SETTLE_EPS
    if (settled) {
      it.el.style.transform = ''
      active.delete(it)
      continue
    }
    it.el.style.transform =
      `perspective(${it.perspective}px) rotateX(${it.curX.toFixed(2)}deg) rotateY(${it.curY.toFixed(2)}deg)`
  }
  if (active.size > 0) rafId = requestAnimationFrame(frame)
}

function schedule(it: TiltItem): void {
  active.add(it)
  if (rafId === null) rafId = requestAnimationFrame(frame)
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
    // Spotlight: позиция курсора в процентах для градиента.
    el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`)
    el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`)
    if (!item) {
      item = { el, curX: 0, curY: 0, targetX: 0, targetY: 0, maxDeg, lerp, perspective }
    }
    // Наклон: по Y зеркалим (курсор сверху → верх карточки отворачивается).
    item.targetX = -(y - 0.5) * 2 * maxDeg
    item.targetY = (x - 0.5) * 2 * maxDeg
    schedule(item)
  }

  function onPointerLeave(): void {
    const el = elRef.value
    if (!el) return
    // Пятно возвращается в точку покоя, углы плавно уходят в ноль.
    el.style.setProperty('--mx', `${restX}%`)
    el.style.setProperty('--my', `${restY}%`)
    if (item) {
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
