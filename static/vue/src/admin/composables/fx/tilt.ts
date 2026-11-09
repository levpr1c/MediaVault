import { onUnmounted, watch, type Ref } from 'vue'
import { useMotionValue, useSpring } from 'motion-v'

/**
 * useTilt — 3D-наклон элемента за курсором + spotlight-пятно.
 *
 * Реализация на motion-v: цель (`useMotionValue`) пишется на `pointermove`
 * мгновенно, а к ней едет `useSpring` — то есть и наклон, и пятно
 * интерполируются движком, а не самописным rAF-циклом. Прежний цикл был
 * общим на все элементы и останавливался, когда доводить было нечего;
 * пружины останавливаются сами (motion-dom не планирует кадр, когда
 * анимации нет), поэтому тот же самотормозящий контракт сохранён без
 * ручного `Set` активных элементов и `requestAnimationFrame`.
 *
 * Два разных отклика, как и раньше:
 *   • углы — быстрая пружина (отклик «как раньше», lerp 0.15/кадр);
 *   • пятно (--mx/--my) — мягкая пружина с задержкой ~0.3 с, поэтому оно
 *     дрейфует за курсором, а не прыгает.
 * На `pointerleave` цели обнуляются: элемент плавно возвращается в плоскость,
 * пятно — в точку покоя, затем inline-`transform` снимается (мусора не
 * остаётся).
 *
 * CSS-переменные:
 *   --mx / --my — позиция курсора (0–100%) для spotlight-градиента
 *   (radial-gradient at var(--mx) var(--my), ... — стили в T5).
 *
 * Гейт reduced-motion — тот же и в том же месте (`bind`): слушатели не
 * вешаются, `--mx`/`--my` остаются на CSS-дефолте (= точка покоя).
 *
 * Слушатели пассивные; cleanup в onUnmounted — отвязка слушателей и подписок
 * на motion-значения (риск утечек при навигации между вью).
 */

export interface TiltOptions {
  /** Максимальный угол наклона по каждой оси, градусы. */
  maxDeg?: number
  /** Перспектива transform, px. */
  perspective?: number
  /** Позиция spotlight в покое, % (0..100). По умолчанию центр — 50/50. */
  restX?: number
  /** Позиция spotlight в покое, % (0..100). По умолчанию центр — 50/50. */
  restY?: number
}

/** Порог сходимости к нулю — ниже него inline-transform снимается. */
const SETTLE_EPS = 0.04
/** Порог сходимости позиции spotlight к точке покоя, % (0..100). */
const POSITION_EPS = 0.5
/** Наклон: отклик, эквивалентный прежнему lerp 0.15 за кадр. */
const TILT_SPRING = { stiffness: 260, damping: 28, restDelta: 0.01 } as const
/** Spotlight: мягче и медленнее наклона — дрейф за курсором с задержкой ~0.3 с. */
const SPOT_SPRING = { stiffness: 90, damping: 26, restDelta: 0.01 } as const

export function useTilt(elRef: Ref<HTMLElement | null>, options: TiltOptions = {}) {
  const maxDeg = options.maxDeg ?? 5
  const perspective = options.perspective ?? 600
  const restX = options.restX ?? 50
  const restY = options.restY ?? 50

  // Цели (пишутся на pointermove) → пружины (то, что видно).
  const targetX = useMotionValue(0)
  const targetY = useMotionValue(0)
  const targetMX = useMotionValue(restX)
  const targetMY = useMotionValue(restY)
  const rotX = useSpring(targetX, TILT_SPRING)
  const rotY = useSpring(targetY, TILT_SPRING)
  const spotX = useSpring(targetMX, SPOT_SPRING)
  const spotY = useSpring(targetMY, SPOT_SPRING)

  /** Записать текущее состояние пружин в инлайн-стиль элемента. */
  function apply(): void {
    const el = elRef.value
    if (!el) return
    const mx = spotX.get()
    const my = spotY.get()
    el.style.setProperty('--mx', `${mx.toFixed(1)}%`)
    el.style.setProperty('--my', `${my.toFixed(1)}%`)
    const x = rotX.get()
    const y = rotY.get()
    const atRest =
      targetX.get() === 0 &&
      targetY.get() === 0 &&
      Math.abs(x) < SETTLE_EPS &&
      Math.abs(y) < SETTLE_EPS &&
      Math.abs(mx - restX) < POSITION_EPS &&
      Math.abs(my - restY) < POSITION_EPS
    if (atRest) {
      // В покое не оставляем inline-мусора: плоскости достаточно CSS.
      el.style.transform = ''
      el.style.setProperty('--mx', `${restX}%`)
      el.style.setProperty('--my', `${restY}%`)
      return
    }
    el.style.transform =
      `perspective(${perspective}px) rotateX(${x.toFixed(2)}deg) rotateY(${y.toFixed(2)}deg)`
  }

  const unsubscribes = [rotX, rotY, spotX, spotY].map((v) => v.on('change', apply))

  function onPointerMove(e: PointerEvent): void {
    const el = elRef.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    // Spotlight: целимся в курсор — само пятно догоняет пружиной.
    targetMX.set(x * 100)
    targetMY.set(y * 100)
    // Наклон: по Y зеркалим (курсор сверху → верх карточки отворачивается).
    targetX.set(-(y - 0.5) * 2 * maxDeg)
    targetY.set((x - 0.5) * 2 * maxDeg)
  }

  function onPointerLeave(): void {
    // Пятно плавно возвращается в точку покоя, углы уходят в ноль.
    targetMX.set(restX)
    targetMY.set(restY)
    targetX.set(0)
    targetY.set(0)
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
    // Элемент ушёл — возвращаем его к плоскости без анимации.
    targetX.set(0)
    targetY.set(0)
    targetMX.set(restX)
    targetMY.set(restY)
    el.style.transform = ''
  }

  watch(
    elRef,
    (el, prev) => {
      if (prev) unbind(prev)
      if (el) bind(el)
    },
    { immediate: true },
  )

  onUnmounted(() => {
    const el = elRef.value
    if (el) unbind(el)
    for (const off of unsubscribes) off()
  })
}
