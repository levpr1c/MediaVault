<script setup lang="ts">
/**
 * «Добавить артиста» — one field, one button, and the rule stated once.
 *
 * ── WHY A DIALOG AND NOT AN INLINE FIELD ───────────────────────────────────
 * The page's own top row is the source pills (owner: «один ряд»), so an artist field
 * cannot live there. The card list is the page's content; putting a text input at its
 * top would make the list look like a search result rather than a set of feeds.
 *
 * ── WHY THE TYPEAHEAD IS THE EXISTING ONE ──────────────────────────────────
 * `TagCombobox` already owns the debounce, the stale-response guard, the keyboard
 * model and the "a dead typeahead is not a page failure" rule; a second field here
 * would be a copy of all four. The composable narrows its rows to `category =
 * 'artist'` (see `useFeeds.searchArtistTags`), so what this dialog offers is what the
 * backend would treat as an artist.
 *
 * ── WHY THE BUTTON IS NOT A "PICK AND CLOSE" ───────────────────────────────
 * Picking a tag in the field is a CHOICE; adding a feed is a WRITE. They are two
 * gestures on purpose: the reader sees the tag they are about to add, and a failed
 * POST leaves the dialog open with the tag still there instead of vanishing with the
 * error.
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhPlus, PhX } from '@phosphor-icons/vue'

import ModalShell from '../../../../shared/modal/ModalShell.vue'
import { useModalMotion } from '../../../../shared/modal/useModalMotion'
import type { TagStat } from '../types'
import TagCombobox from './TagCombobox.vue'

const props = defineProps<{
  searchTags: (query: string) => Promise<TagStat[]>
  /** A POST is in flight; the button says so and refuses a second press. */
  busy: boolean
  /** The parent's write failed. The dialog shows the sentence and stays open. */
  failure?: string | null
}>()

const emit = defineEmits<{
  close: []
  add: [tag: string]
}>()

const { t } = useI18n()
const modalMotion = useModalMotion()

const chosen = ref<string | null>(null)

function pick(tag: string): void {
  chosen.value = tag
}

function onAdd(): void {
  const tag = chosen.value?.trim() ?? ''
  if (tag === '' || props.busy) return
  emit('add', tag)
}

const canAdd = computed<boolean>(() => (chosen.value ?? '').trim() !== '' && !props.busy)
</script>

<template>
  <Teleport to="body">
    <ModalShell
      overlay-class="nwf-picker-backdrop"
      panel-class="nwf-picker"
      :close-on-backdrop="true"
      :close-on-esc="true"
      :lock-scroll="true"
      :dialog-label="t('mv.new.feeds.addTitle')"
      :motion-preset="modalMotion"
      @close="emit('close')"
    >
      <header class="nwf-picker-head">
        <h2 class="nwf-picker-title">{{ t('mv.new.feeds.addTitle') }}</h2>
        <button
          class="nwf-picker-close"
          type="button"
          data-testid="nwf-picker-close"
          :aria-label="t('mv.new.feeds.closeSheet')"
          @click="emit('close')"
        >
          <PhX :size="15" weight="bold" aria-hidden="true" />
        </button>
      </header>

      <p class="nwf-picker-hint">{{ t('mv.new.feeds.addHint') }}</p>

      <TagCombobox
        :value="chosen"
        :search-tags="searchTags"
        :label="t('mv.new.feeds.addField')"
        @pick="pick"
        @clear="chosen = null"
      />

      <p v-if="failure" class="nwf-picker-error" data-testid="nwf-picker-error">{{ failure }}</p>

      <div class="nwf-picker-actions">
        <button
          class="nwf-picker-add"
          type="button"
          data-testid="nwf-picker-add"
          :disabled="!canAdd"
          @click="onAdd"
        >
          <PhPlus :size="13" weight="bold" aria-hidden="true" />
          {{ busy ? t('mv.new.feeds.addBusy') : t('mv.new.feeds.addAction') }}
        </button>
        <button class="nwf-picker-cancel" type="button" @click="emit('close')">
          {{ t('mv.new.feeds.cancel') }}
        </button>
      </div>
    </ModalShell>
  </Teleport>
</template>

<style>
.nwf-picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.66);
}

.nwf-picker {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(92vw, 420px);
  padding: 16px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--text);
}
</style>

<style scoped>
.nwf-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.nwf-picker-title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.nwf-picker-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.nwf-picker-close:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.nwf-picker-close:focus-visible,
.nwf-picker-add:focus-visible,
.nwf-picker-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-picker-hint {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text2);
}

.nwf-picker-error {
  padding: 6px 9px;
  border-left: 2px solid var(--danger);
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.nwf-picker-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 2px;
}

.nwf-picker-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background var(--transition), opacity var(--transition);
}

.nwf-picker-add:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}

.nwf-picker-add:disabled {
  opacity: 0.45;
  cursor: default;
}

.nwf-picker-cancel {
  height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.nwf-picker-cancel:hover {
  color: var(--text);
}

@media (prefers-reduced-motion: reduce) {
  .nwf-picker-close,
  .nwf-picker-add {
    transition: none;
  }
}
</style>
