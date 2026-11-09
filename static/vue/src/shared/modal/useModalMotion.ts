import { computed, type ComputedRef, type Ref } from 'vue'
import { useReducedMotion } from 'motion-v'
import type { TargetAndTransition, Transition } from 'motion-v'

/**
 * useModalMotion — ОДИН motion-диалект для всего модального семейства.
 *
 * Заменяет пять скопированных CSS-семейств (`fvm-` / `cpv-` / `cmce-` /
 * `cmv-modal-enter-*`, `fp-dd-enter-*`): scrim `opacity .2s` + панель
 * `transform .2s scale(.985)` плюс пять одинаковых блоков
 * `@media (prefers-reduced-motion: reduce)` с `transition: none !important`.
 *
 * Выход анимируется тем же `AnimatePresence`, который держит узел в дереве до
 * конца exit-фазы — у CSS-версии leave зависел от того, успел ли класс
 * примениться, и панель могла «хлопнуть».
 *
 * Гейт reduced-motion обязателен и НЕ выражается одним `MotionConfig`:
 * `MotionConfig reduced-motion="user"` (motion-v 2.11) схлопывает только
 * ПОЗИЦИОННЫЕ ключи (`x`/`y`/`scale`/`rotate`), а `opacity` и `duration`
 * остаются — поэтому здесь явная ветка `useReducedMotion()` →
 * `{duration: 0}` + `initial: false`. `matchMedia` руками не пишем:
 * `useReducedMotion` уже реактивный (vueuse `useMediaQuery`).
 *
 * Значения — из инвентаря анимаций (§5, строка 1): scrim 200 ms
 * `cubic-bezier(.22,1,.36,1)`, панель — spring `stiffness 420 / damping 30`.
 */

/** Длительность затухания scrim, с. */
const SCRIM_S = 0.2
/** Кривая Enter/Exit — та же, что была у пяти CSS-семейств. */
const EASE = [0.22, 1, 0.36, 1] as const
/** Панель: пружина на scale/y, короткий твин на opacity.
 *  Пружина на opacity давала длинный «хвост» — узел жил ~0.7 с после закрытия,
 *  поэтому прозрачность отдельная и конечная (0.18 с). */
const PANEL_SPRING = {
  type: 'spring',
  stiffness: 620,
  damping: 42,
  restDelta: 0.001,
  opacity: { duration: 0.18, ease: EASE },
} as const
/** Поповер (дропдаун FolderPicker): 150 ms — как было в CSS. */
const POPOVER_S = 0.15
/** Подъём панели/поповера на входе, px. */
const PANEL_Y = 4

/**
 * Готовый набор props для `motion.*`: `v-bind` целиком или по одному полю.
 * `initial: false` = «не анимировать вход» (ветка reduce).
 */
export interface ModalMotionPreset {
  initial: TargetAndTransition | false
  animate: TargetAndTransition
  exit: TargetAndTransition
  transition: Transition
}

export interface ModalMotion {
  /** Реагирует ли пользователь на анимации (для тестов/отладки). */
  reduce: Ref<boolean>
  /** Scrim/подложка: только opacity. */
  overlay: ComputedRef<ModalMotionPreset>
  /** Панель: opacity + scale(.985→1) + y(4→0). */
  panel: ComputedRef<ModalMotionPreset>
  /** Выпадающий список: opacity + y(-4→0), без scale. */
  popover: ComputedRef<ModalMotionPreset>
}

/** Собрать пресет один раз: reduce → мгновенно и без входа, иначе — как задано. */
function preset(
  initial: TargetAndTransition,
  animate: TargetAndTransition,
  exit: TargetAndTransition,
  transition: Transition,
  reduced: boolean,
): ModalMotionPreset {
  if (reduced) {
    return {
      initial: false,
      animate: { opacity: 1 },
      exit: { opacity: 1 },
      transition: { duration: 0 },
    }
  }
  return { initial, animate, exit, transition }
}

export function useModalMotion(): ModalMotion {
  const reduced = useReducedMotion()

  const overlay = computed<ModalMotionPreset>(() =>
    preset(
      { opacity: 0 },
      { opacity: 1 },
      { opacity: 0 },
      { duration: SCRIM_S, ease: EASE },
      reduced.value,
    ),
  )

  const panel = computed<ModalMotionPreset>(() =>
    preset(
      { opacity: 0, scale: 0.985, y: PANEL_Y },
      { opacity: 1, scale: 1, y: 0 },
      { opacity: 0, scale: 0.985, y: PANEL_Y },
      PANEL_SPRING,
      reduced.value,
    ),
  )

  const popover = computed<ModalMotionPreset>(() =>
    preset(
      { opacity: 0, y: -PANEL_Y },
      { opacity: 1, y: 0 },
      { opacity: 0, y: -PANEL_Y },
      { duration: POPOVER_S, ease: EASE },
      reduced.value,
    ),
  )

  return { reduce: reduced, overlay, panel, popover }
}
