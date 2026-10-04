<script setup lang="ts">
// V2CmdPalette: read-only Ctrl+K palette for gallery-v2 (W3-1).
// Allowlist ONLY: search-apply (hero row), go-to-page, clear-query,
// density S/M/L, perPage, sort, layout. Editing rows from v1
// (tagging, clearing marks, folder re-read) are intentionally absent.
// Density is owned by the view wrapper, so picks emit density-change
// (v1 idiom); every other row writes the shared gallery store + refetches.
// Список строк — useV2PaletteRows.ts, применение — useV2PaletteCommands.ts,
// клавиатура и ловушка фокуса — useV2PaletteDialog.ts, правила — gv2CmdPalette.css.
import { ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCommand, PhMagnifyingGlass, PhX } from '@phosphor-icons/vue'
import { useGallery } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { V2PaletteState } from './v2PaletteState'
import { useV2PaletteRows } from './useV2PaletteRows'
import { useV2PaletteCommands } from './useV2PaletteCommands'
import { useV2PaletteDialog } from './useV2PaletteDialog'

const props = withDefaults(defineProps<{ open?: boolean }>(), { open: false })

const emit = defineEmits<{
  'update:open': [open: boolean]
  'density-change': [density: Density]
}>()

const { t } = useI18n()
const gallery = useGallery()

const filter = ref('')
const activeIndex = ref(0)
const mode = ref<'list' | 'page'>('list')
const pageRaw = ref('')
const status = ref('')
const dialog = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const pageInput = ref<HTMLInputElement | null>(null)
const invoker = ref<HTMLElement | null>(null)
/* Те же самые ссылки, а не копии: композаблы и разметка пишут в одно состояние. */
const state: V2PaletteState = {
  filter, activeIndex, mode, pageRaw, status, dialog, searchInput, pageInput, invoker,
}

function close(): void {
  emit('update:open', false)
}

const { visible, rows, move } = useV2PaletteRows(gallery, state)
const { activate, applyPage } = useV2PaletteCommands(gallery, state, close, (d) =>
  emit('density-change', d),
)
const { onTrapTab, onListKey, onPageKey } = useV2PaletteDialog(
  toRef(props, 'open'), state, rows, close, activate, applyPage, move,
)
</script>

<template>
  <div
    v-if="open"
    class="gv2-cmdp-overlay"
    data-testid="gv2-cmdp-overlay"
    @mousedown.self="close"
  >
    <div
      ref="dialog"
      class="gv2-cmdp-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="t('mv.gallery.paletteLabel')"
      data-testid="gv2-cmdp-dialog"
      @keydown="onTrapTab"
    >
      <div class="gv2-cmdp-head">
        <PhCommand class="gv2-cmdp-ico" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="filter"
          type="text"
          class="gv2-cmdp-search"
          :placeholder="t('mv.gallery.paletteFilterPlaceholder')"
          :aria-label="t('mv.gallery.paletteFilterLabel')"
          data-testid="gv2-cmdp-search"
          @keydown="onListKey"
        />
        <button
          type="button"
          class="gv2-cmdp-x"
          :aria-label="t('mv.gallery.paletteClose')"
          :title="t('mv.gallery.paletteClose')"
          data-testid="gv2-cmdp-close"
          @click="close"
        >
          <PhX aria-hidden="true" />
        </button>
      </div>

      <div v-if="mode === 'page'" class="gv2-cmdp-page" data-testid="gv2-cmdp-page-wrap">
        <PhMagnifyingGlass class="gv2-cmdp-ico" aria-hidden="true" />
        <input
          ref="pageInput"
          v-model="pageRaw"
          type="text"
          inputmode="numeric"
          class="gv2-cmdp-search"
          :placeholder="t('mv.gallery.paletteV2PagePlaceholder')"
          :aria-label="t('mv.gallery.paletteV2GoToPage')"
          data-testid="gv2-cmdp-page"
          @keydown="onPageKey"
        />
      </div>

      <ul
        v-else
        class="gv2-cmdp-list"
        role="listbox"
        :aria-label="t('mv.gallery.paletteListLabel')"
        :aria-activedescendant="`gv2-cmdp-row-${activeIndex}`"
        data-testid="gv2-cmdp-list"
      >
        <li
          v-for="(row, i) in rows"
          :id="`gv2-cmdp-row-${i}`"
          :key="row.id"
          :aria-current="i === activeIndex ? 'true' : undefined"
          class="gv2-cmdp-item"
          :class="{ 'gv2-cmdp-item--active': i === activeIndex, 'gv2-cmdp-item--disabled': row.disabled }"
          data-testid="gv2-cmd"
          :data-cmd="row.id"
          @click="activate(row)"
          @mousemove="activeIndex = i"
        >
          <span class="gv2-cmdp-title">{{ row.title }}</span>
          <span class="gv2-cmdp-hint">{{ row.hint }}</span>
        </li>
        <li
          v-if="visible.length === 0"
          class="gv2-cmdp-empty"
          data-testid="gv2-cmdp-empty"
        >
          {{ t('mv.gallery.paletteEmpty') }}
        </li>
      </ul>

      <div class="gv2-cmdp-foot" data-testid="gv2-cmdp-foot">
        <span class="gv2-cmdp-keys">{{ t('mv.gallery.paletteFoot') }}</span>
        <span
          v-if="status"
          class="gv2-cmdp-status"
          role="status"
          data-testid="gv2-cmdp-status"
        >
          {{ status }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Пин-контракт: radiusOf() в GalleryV2Radius читает радиус этих двух
 * правил сырым текстом, поэтому они остаются здесь, а не в gv2CmdPalette.css. */
.gv2-cmdp-dialog {
  width: min(560px, calc(100vw - 32px));
  overflow: hidden;
  border-radius: var(--gv2-card-radius, 10px);
  background: var(--v2c-surface);
  border: 1px solid var(--glass-border);
  color: var(--v2c-on-surface);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
}
.gv2-cmdp-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
}
</style>
<style scoped src="./gv2CmdPalette.css"></style>