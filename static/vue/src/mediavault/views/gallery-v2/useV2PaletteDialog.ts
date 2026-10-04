import { nextTick, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { V2PaletteState } from './v2PaletteState'
import type { V2PaletteRow } from './useV2PaletteRows'

/* Клавиатура и ловушка фокуса диалога палитры (логика v1 дословно): стрелки
 * двигают активную строку с закольцовкой, Enter применяет её, Esc выходит из
 * режима страницы обратно в список и закрывает палитру, а Tab не должен увести
 * фокус за пределы диалога.
 *
 * Открытие/закрытие здесь же: при открытии запоминается вызвавший элемент и
 * фокус падает в строку поиска, при закрытии фокус возвращается вызвавшему —
 * иначе Ctrl+K из поля в сайдбаре оставлял бы каретку в поле палитры. */

export function useV2PaletteDialog(
  open: Readonly<Ref<boolean>>,
  state: V2PaletteState,
  rows: ComputedRef<V2PaletteRow[]>,
  close: () => void,
  activate: (row: V2PaletteRow | undefined) => void,
  applyPage: () => void,
  move: (delta: number) => void,
) {
  function focusables(): HTMLElement[] {
    if (!state.dialog.value) return []
    return Array.from(
      state.dialog.value.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null || el === document.activeElement)
  }

  function onTrapTab(e: KeyboardEvent): void {
    if (e.key !== 'Tab' || !state.dialog.value) return
    const items = focusables()
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  function onListKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      activate(rows.value[state.activeIndex.value])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }

  function onPageKey(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault()
      applyPage()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      state.mode.value = 'list'
      void nextTick(() => state.searchInput.value?.focus())
    }
  }

  watch(open, (isOpen) => {
    if (isOpen) {
      state.invoker.value = document.activeElement as HTMLElement | null
      state.filter.value = ''
      state.activeIndex.value = 0
      state.mode.value = 'list'
      state.pageRaw.value = ''
      state.status.value = ''
      void nextTick(() => state.searchInput.value?.focus())
    } else if (state.invoker.value) {
      /* Return focus to whoever opened the palette (Ctrl+K invoker). */
      const back = state.invoker.value
      state.invoker.value = null
      if (document.contains(back)) {
        try {
          back.focus()
        } catch {
          // Focus restore must never break teardown.
        }
      }
    }
  })

  return { onTrapTab, onListKey, onPageKey }
}