import { onUnmounted, watch, type Ref } from 'vue'

/**
 * useThemeWave — волна смены темы от точки клика (View Transitions API).
 *
 * Клик по кнопке темы запускает document.startViewTransition: браузер снимает
 * снапшот СТАРОГО корня, колбэк переключает data-theme (внутри — новый
 * снапшот уже НОВОЙ темы), CSS анимирует clip-path: circle() на
 * ::view-transition-new(root) (и держит ::view-transition-old(root) на месте).
 * Внутри круга — НОВАЯ тема, снаружи — старая: это фон-раскрытие, а не заливка
 * поверх UI (в отличие от старого span.fx-theme-wave). Точка клика уходит в
 * CSS-переменные --x/--y на documentElement ДО вызова startViewTransition —
 * координаты вьюпорта, box снапшота root = вьюпорт, поэтому circle(... at --x --y)
 * ложится точно на точку клика.
 *
 * Колбэк onWavePeak (смена data-theme + POST /api/theme) выполняется внутри
 * колбэка startViewTransition — момент захвата нового снапшота. Длительность
 * и тайминги живут в CSS (style.css, ::view-transition-*), JS не дублирует
 * таймеры: завершение перехода = promise transition.finished.
 *
 * При prefers-reduced-motion ИЛИ отсутствии API (старые браузеры) волну не
 * рисуем вовсе — сразу вызываем onWavePeak() (функциональность темы не должна
 * зависеть от анимации).
 *
 * ЕДИНЫЙ ИСТОЧНИК (C2): копия лежала в admin/composables/fx/themeWave.ts и
 * content-mgmt/composables/fx/themeWave.ts (идентичные файлы). Вынесена в
 * shared/fx/ — обе SPA-сборки и админка импортируют отсюда. Менять только здесь.
 */

/** Момент смены темы — весь переход темы целиком (снапшот нового состояния). */
export function useThemeWave(btnRef: Ref<HTMLElement | null>, onWavePeak: () => void): void {
  function onClick(e: MouseEvent): void {
    // Пользователь отказался от анимаций или браузер без View Transitions —
    // только смена темы, без волны.
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      typeof document.startViewTransition !== 'function'
    ) {
      onWavePeak()
      return
    }
    // Точка клика — координаты вьюпорта, до захвата снапшотов.
    const root = document.documentElement
    root.style.setProperty('--x', `${e.clientX}px`)
    root.style.setProperty('--y', `${e.clientY}px`)
    // Колбэк = сам переход темы: старый снапшот = старая тема, новый — новая.
    // try/catch — страховка для браузеров, где API есть, но переход падает
    // (Firefox): тема переключается без исключения и без «залипшего» снапшота.
    try {
      const transition = document.startViewTransition(() => {
        onWavePeak()
      })
      // Уборка пропсов после завершения; при пропущенном переходе (повторный
      // клик) пропсы перезапишутся следующим кликом — не чистим. Оба колбэка
      // чистят — отклонённый переход не должен оставлять снапшот-пропсы.
      void transition.finished.then(
        () => {
          root.style.removeProperty('--x')
          root.style.removeProperty('--y')
        },
        () => {
          root.style.removeProperty('--x')
          root.style.removeProperty('--y')
        },
      )
    } catch {
      onWavePeak()
      root.style.removeProperty('--x')
      root.style.removeProperty('--y')
    }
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
