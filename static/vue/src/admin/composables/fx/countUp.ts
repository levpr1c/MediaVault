import { isRef, onUnmounted, toValue, watch, type MaybeRef, type Ref } from 'vue'
import { animate } from 'motion-v'
import type { AnimationPlaybackControls } from 'motion-v'

/**
 * useCountUp — «добегающий» счётчик до значения.
 *
 * Анимация стартует, когда элемент появляется во вьюпорте (IntersectionObserver,
 * threshold 0.4); после завершения observer отключается (unobserve). Без
 * поддержки IO (старые браузеры) — мгновенная установка финального значения.
 *
 * Сам твин исполняет motion-v (`animate(from, to, {duration, ease, onUpdate})`),
 * а не самописный rAF-цикл: кадры планирует движок, `onUpdate` пишет
 * отформатированное число в `textContent`. Кривая прежняя — easeOutCubic.
 *
 * Формат числа — Intl.NumberFormat(переданная locale): локаль НЕ хардкодится,
 * вызывающая сторона передаёт активную локаль i18n (T5). Количество дробных
 * знаков выводится из целевого значения: целое — без дробной части, иначе до 2.
 *
 * Значение может быть реактивным (MaybeRef<number>): если оно меняется после
 * завершения анимации — счётчик перезапускается с текущего отображённого числа.
 *
 * Твин останавливается в cleanup (onUnmounted) — нет утечек при навигации между вью.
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
  let controls: AnimationPlaybackControls | null = null
  let animating = false
  /** Первый запуск уже произошёл (элемент был виден хотя бы раз). */
  let started = false
  /** Текущее отображённое значение (для рестарта при смене value). */
  let displayed = 0

  function cancelAnimation(): void {
    controls?.stop()
    controls = null
    animating = false
  }

  function animateTo(el: HTMLElement, to: number): void {
    cancelAnimation()
    // prefers-reduced-motion: без твина — мгновенно в значение (защита и для
    // рестартов по watch(value) после загрузки данных).
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = createFormatter(to, locale).format(to)
      displayed = to
      started = true
      observer?.disconnect()
      observer = null
      return
    }
    const formatter = createFormatter(to, locale)
    const from = displayed
    animating = true
    controls = animate(from, to, {
      duration: duration / 1000,
      ease: easeOutCubic,
      onUpdate: (latest: number) => {
        el.textContent = formatter.format(latest)
        displayed = latest
      },
      onComplete: () => {
        controls = null
        animating = false
        started = true
        // После завершения наблюдатель больше не нужен.
        observer?.disconnect()
        observer = null
      },
    })
  }

  function onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const el = targetRef.value
      if (!el) return
      observer?.unobserve(entry.target)
      animateTo(el, toValue(value))
    }
  }

  function bind(el: HTMLElement): void {
    const final = toValue(value)
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      typeof IntersectionObserver === 'undefined'
    ) {
      // reduced-motion или без IO — мгновенно в значение.
      el.textContent = createFormatter(final, locale).format(final)
      displayed = final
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
      if (started || animating) animateTo(el, next)
    })
  }

  onUnmounted(unbind)
}
