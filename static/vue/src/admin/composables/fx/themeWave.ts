import { onUnmounted, watch, type Ref } from 'vue'

/**
 * useThemeWave — волна смены темы от точки клика.
 *
 * Клик по кнопке темы создаёт спан .fx-theme-wave: position:fixed, inset:0,
 * z-index выше всего, pointer-events:none (стили — в T5). Точка клика
 * передаётся CSS-переменными --x/--y (координаты вьюпорта), а сам эффект —
 * анимация clip-path: circle(0 at var(--x) var(--y)) → circle(150% at var(--x) var(--y))
 * (~600ms). Спан вешается на document.body, а не на кнопку: если у кнопки есть
 * transform (fx-spring), fixed-позиционирование сломалось бы.
 *
 * Колбэк onWavePeak (смена data-theme + POST /api/theme) вызывается на ~40%
 * анимации. Спан удаляется по animationend; фолбэк-таймер страхует случай
 * отключённых анимаций (prefers-reduced-motion) — спан не должен висеть.
 *
 * При prefers-reduced-motion волну не рисуем вовсе — сразу вызываем колбэк
 * (функциональность темы не должна зависеть от анимации).
 */

export interface ThemeWaveOptions {
  /** Длительность волны, мс (синхронна с keyframes в T5 CSS). */
  duration?: number
}

/** Момент смены темы — доля длительности анимации. */
const PEAK_FRACTION = 0.4

/** Длительность волны, мс (по умолчанию — как в T5 keyframes). */
const DEFAULT_DURATION_MS = 600

/** Страховка от отключённых анимаций: принудительный remove спана. */
const REMOVE_FALLBACK_MS = DEFAULT_DURATION_MS + 200

export function useThemeWave(
  btnRef: Ref<HTMLElement | null>,
  onWavePeak: () => void,
  options: ThemeWaveOptions = {},
) {
  const duration = options.duration ?? DEFAULT_DURATION_MS

  function onClick(e: MouseEvent): void {
    // Пользователь отказался от анимаций — только смена темы, без волны.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onWavePeak()
      return
    }
    const wave = document.createElement('span')
    wave.className = 'fx-theme-wave'
    wave.style.setProperty('--x', `${e.clientX}px`)
    wave.style.setProperty('--y', `${e.clientY}px`)
    wave.addEventListener('animationend', () => wave.remove())
    window.setTimeout(() => wave.remove(), REMOVE_FALLBACK_MS)
    document.body.appendChild(wave)
    // Пик волны (~40%) — момент, когда полуэкран уже залит: тут и переключаем тему.
    window.setTimeout(onWavePeak, Math.round(duration * PEAK_FRACTION))
  }

  function bind(el: HTMLElement): void {
    el.addEventListener('click', onClick, { passive: true })
  }

  function unbind(el: HTMLElement): void {
    el.removeEventListener('click', onClick)
  }

  watch(
    btnRef,
    (el, prev) => {
      if (prev) unbind(prev)
      if (el) bind(el)
    },
    { immediate: true },
  )

  onUnmounted(() => {
    const el = btnRef.value
    if (el) unbind(el)
  })
}
