import { isRef, onUnmounted, toValue, watch, type MaybeRef, type Ref } from 'vue'

/**
 * useCountUp — «добегающий» счётчик до значения.
 *
 * Анимация стартует, когда элемент появляется во вьюпорте (IntersectionObserver,
 * threshold 0.4); после завершения observer отключается (unobserve). Без
 * поддержки IO (старые браузеры) — мгновенная установка финального значения.
 *
 * Формат числа — Intl.NumberFormat(переданная locale): локаль НЕ хардкодится,
 * вызывающая сторона передаёт активную локаль i18n (T5). Количество дробных
 * знаков выводится из целевого значения: целое — без дробной части, иначе до 2.
 *
 * Значение может быть реактивным (MaybeRef<number>): если оно меняется после
 * завершения анимации — счётчик перезапускается с текущего отображённого числа.
 *
 * rAF отменяется в cleanup (onUnmounted) — нет утечек при навигации между вью.
 */

export interface CountUpOptions {
  /** Локаль форматирования, напр. 'ru-RU' / 'en-US'. По умолчанию — локаль окружения. */
  locale?: string
  /** Длительность анимации, мс. */
  duration?: number
}

/** Порог видимости элемента для старта анимации. */
const VISIBLE_THRESHOLD = 0.4

function easeOutCubic(p: number): number {
  return 1 - Math.pow(1 - p, 3)
}

/** Форматтер числа по локали; дробность — из целевого значения. */
function createFormatter(to: number, locale?: string): Intl.NumberFormat {
  const maximumFractionDigits = Number.isInteger(to) ? 0 : 2
  return new Intl.NumberFormat(locale, { maximumFractionDigits })
}

export function useCountUp(
  targetRef: Ref<HTMLElement | null>,
  value: MaybeRef<number>,
  options: CountUpOptions = {},
) {
  const duration = options.duration ?? 1200
  const locale = options.locale

  let observer: IntersectionObserver | null = null
  let rafId = 0
  let animating = false
  /** Первый запуск уже произошёл (элемент был виден хотя бы раз). */
  let started = false
  /** Текущее отображённое значение (для рестарта при смене value). */
  let displayed = 0

  function cancelAnimation(): void {
    if (rafId) cancelAnimationFrame(rafId)
    rafId = 0
    animating = false
  }

  function animate(el: HTMLElement, to: number): void {
    cancelAnimation()
    const formatter = createFormatter(to, locale)
    const from = displayed
    const t0 = performance.now()
    animating = true
    const tick = (now: number): void => {
      const p = Math.min(1, (now - t0) / duration)
      const cur = from + (to - from) * easeOutCubic(p)
      el.textContent = formatter.format(cur)
      displayed = cur
      if (p < 1) {
        rafId = requestAnimationFrame(tick)
        return
      }
      rafId = 0
      animating = false
      started = true
      // После завершения наблюдатель больше не нужен.
      observer?.disconnect()
      observer = null
    }
    rafId = requestAnimationFrame(tick)
  }

  function onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const el = targetRef.value
      if (!el) return
      observer?.unobserve(entry.target)
      animate(el, toValue(value))
    }
  }

  function bind(el: HTMLElement): void {
    if (typeof IntersectionObserver === 'undefined') {
      // Без IO — мгновенно в значение.
      el.textContent = createFormatter(toValue(value), locale).format(toValue(value))
      displayed = toValue(value)
      started = true
      return
    }
    observer = new IntersectionObserver(onIntersect, { threshold: VISIBLE_THRESHOLD })
    observer.observe(el)
  }

  function unbind(): void {
    observer?.disconnect()
    observer = null
    cancelAnimation()
    displayed = 0
    started = false
  }

  watch(
    targetRef,
    (el, prev) => {
      if (prev) unbind()
      if (el) bind(el)
    },
    { immediate: true },
  )

  // Реактивность только для ref-значения: plain number анимируется один раз при старте.
  if (isRef(value)) {
    watch(value, (next) => {
      const el = targetRef.value
      if (!el) return
      if (started || animating) animate(el, next)
    })
  }

  onUnmounted(unbind)
}
