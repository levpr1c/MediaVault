<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { PhGlobe } from '@phosphor-icons/vue'
import type { CsLightboxItem } from '../hooks/useSearch'
import type { JrDownloadMode } from '../views/search/ContentSearchShared'

/* ───────── Props / Emits ─────────
 * JoyReactor download-mode dialog (Wave F): shown when a JR post has 3+
 * files — «по одному» (mode 'files') vs «set» (mode 'set'). Teleports to
 * document.body like the monolith; the parent mounts it via v-if, so it
 * self-focuses on mount (replaces the old nextTick(jrDialogEl.focus())).
 */
defineProps<{
  file: CsLightboxItem
  fileCount: number
}>()

const emit = defineEmits<{
  close: []
  confirm: [mode: JrDownloadMode]
}>()

const dialogEl = ref<HTMLElement | null>(null)

onMounted(() => {
  dialogEl.value?.focus()
})
</script>

<template>
  <Teleport to="body">
    <div class="cs-jr-overlay" @click.self="emit('close')">
      <div
        ref="dialogEl"
        class="cs-jr-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="JoyReactor download mode"
        tabindex="-1"
        @keydown.esc.stop="emit('close')"
      >
        <div class="cs-jr-dialog-title">
          <PhGlobe :size="16" weight="fill" />
          <span>Скачивание с JoyReactor</span>
        </div>
        <div class="cs-jr-dialog-sub">Файлов в посте: {{ fileCount }}</div>
        <div class="cs-jr-dialog-actions">
          <button class="cs-jr-dialog-btn" @click="emit('confirm', 'files')">
            Скачать по одному (без папки)
          </button>
          <button class="cs-jr-dialog-btn cs-jr-dialog-btn--primary" @click="emit('confirm', 'set')">
            Скачать как set (папка + metadata.json)
          </button>
        </div>
        <button class="cs-jr-dialog-cancel" @click="emit('close')">Отмена</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* ── JR Download Mode Dialog (Wave F) ── */
.cs-jr-overlay {
  position: fixed;
  inset: 0;
  z-index: 10010;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  animation: csDialogFade 0.15s ease;
}

.cs-jr-dialog {
  width: min(360px, calc(100vw - 32px));
  padding: 20px;
  border: 1px solid var(--border, #333);
  border-radius: 12px;
  background: var(--surface, #1a1a1a);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);
  outline: none;
  animation: csDialogPop 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.cs-jr-dialog:focus-visible {
  box-shadow: 0 0 0 2px var(--primary, #6366f1), 0 8px 32px rgba(0, 0, 0, 0.5);
}

.cs-jr-dialog-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text, #e0e0e0);
  margin-bottom: 4px;
}

.cs-jr-dialog-sub {
  font-size: 12px;
  color: var(--text2, #aaa);
  margin-bottom: 14px;
}

.cs-jr-dialog-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cs-jr-dialog-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 14px;
  border: 1px solid var(--border, #333);
  border-radius: 8px;
  background: transparent;
  color: var(--text, #e0e0e0);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease,
    box-shadow 0.15s ease;
}

.cs-jr-dialog-btn:hover {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 0 8px var(--primary-alpha, rgba(99, 102, 241, 0.2));
}

.cs-jr-dialog-btn--primary {
  background: var(--primary, #6366f1);
  border-color: var(--primary, #6366f1);
  color: #fff;
}

.cs-jr-dialog-btn--primary:hover {
  background: var(--primary-hover, #5558e6);
  box-shadow: none;
}

.cs-jr-dialog-cancel {
  margin-top: 12px;
  width: 100%;
  padding: 7px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.15s;
}

.cs-jr-dialog-cancel:hover {
  color: var(--text, #e0e0e0);
}

@keyframes csDialogFade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes csDialogPop {
  from { opacity: 0; transform: scale(0.96) translateY(4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .cs-jr-overlay,
  .cs-jr-dialog {
    animation: none;
  }

  .cs-jr-dialog-btn,
  .cs-jr-dialog-cancel {
    transition: none;
  }
}
</style>
