import { onUnmounted, watch, type Ref } from 'vue'

/**
 * useRipple — ripple-волна от точки клика по элементам с [data-ripple].
 *
 * Делегированный слушатель на корне: один click на rootEl ловит клики по
 * любому вложенному [data-ripple] (в т.ч. добавленным позже). Для каждого
 * клика создаётся спан .fx-ripple-ink с CSS-переменными --x/--y — координаты
 * точки клика относительно элемента (стили position:absolute, scale+fade
 * ~600ms и keyframes — в CSS бандла-потребителя). Спан удаляется по
 * animationend.
 *
 * Фолбэк-таймер: если CSS отключает анимацию (prefers-reduced-motion →
 * animation:none), animationend не наступит — спан всё равно убирается, чтобы
 * не копиться в DOM.
 *
 * Слушатель пассивный; cleanup в onUnmounted.
 *
 * ЕДИНЫЙ ИСТОЧНИК: копия лежала в admin/composables/fx/ripple.ts и
 * content-mgmt/composables/fx/ripple.ts (код идентичен, различались только
 * комментарии). Вынесена в shared/fx/ — обе SPA-сборки импортируют отсюда.
 * Менять только здесь (прецедент: themeWave вынесена так же).
 */

/** Селектор элементов, на которых срабатывает волна. */
const RIPPLE_SELECTOR = '[data-ripple]'

/** Длительность анимации инка, мс (синхронна с keyframes в CSS бандла). */
const RIPPLE_DURATION_MS = 600

/** Страховка от отключённых анимаций: принудительный remove инка. */
const REMOVE_FALLBACK_MS = RIPPLE_DURATION_MS + 200

export function useRipple(rootEl: Ref<HTMLElement | null>): void {
  function onClick(e: MouseEvent): void {
    const root = rootEl.value
    if (!root) return
    // Делегирование: ищем ближайший элемент с [data-ripple] от точки клика.
    const target = e.target instanceof Element ? e.target.closest(RIPPLE_SELECTOR) : null
    if (!(target instanceof HTMLElement)) return
    const rect = target.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    // Инк накрывает элемент с запасом, чтобы волна дошла до углов.
    const size = Math.max(rect.width, rect.height) * 2.2
    const ink = document.createElement('span')
    ink.className = 'fx-ripple-ink'
    ink.style.width = `${size}px`
    ink.style.height = `${size}px`
    ink.style.setProperty('--x', `${e.clientX - rect.left}px`)
    ink.style.setProperty('--y', `${e.clientY - rect.top}px`)
    ink.addEventListener('animationend', () => ink.remove())
    window.setTimeout(() => ink.remove(), REMOVE_FALLBACK_MS)
    target.appendChild(ink)
  }

  function bind(el: HTMLElement): void {
    el.addEventListener('click', onClick, { passive: true })
  }

  function unbind(el: HTMLElement): void {
    el.removeEventListener('click', onClick)
  }

  watch(
    rootEl,
    (el, prev) => {
      if (prev) unbind(prev)
      if (el) bind(el)
    },
    { immediate: true },
  )

  onUnmounted(() => {
    const el = rootEl.value
    if (el) unbind(el)
  })
}
