import type { Ref } from 'vue'

/* Форма изменяемого состояния палитры Ctrl+K. Отдельный тип, потому что
 * состояние общее для трёх композаблов (список строк, команды, диалог) и для
 * шаблона, который пишет в него v-model'ами и @mousemove. Ссылки обязаны быть
 * общими: копия рефа писала бы мимо композаблов и ломала подсветку и Enter.
 * Рефы объявляет сам V2CmdPalette.vue, чтобы разметка писала в них как в
 * обычные setup-ref. */

export interface V2PaletteState {
  filter: Ref<string>
  activeIndex: Ref<number>
  mode: Ref<'list' | 'page'>
  pageRaw: Ref<string>
  status: Ref<string>
  dialog: Ref<HTMLElement | null>
  searchInput: Ref<HTMLInputElement | null>
  pageInput: Ref<HTMLInputElement | null>
  invoker: Ref<HTMLElement | null>
}