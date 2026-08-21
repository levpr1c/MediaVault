<script setup lang="ts">
/**
 * ComicPageViewer — fullscreen overlay for viewing a single comic page.
 * Wraps shared ComicViewer with a single-page comic context.
 * Extracts path from pageUrl (patterns: /api/media?path= or /api/thumbnail?path=).
 */
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import type { ComicPage } from '../../shared/viewer/types'

const props = withDefaults(defineProps<{
  pageUrl?: string
  title?: string
  show?: boolean
}>(), {
  pageUrl: '',
  show: true,
})

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()

/** Extract file path from pageUrl (media or thumbnail endpoint). */
function extractPath(url: string): string {
  try {
    const u = new URL(url, window.location.origin)
    return u.searchParams.get('path') ?? url
  } catch {
    return url
  }
}

const filePath = computed(() => extractPath(props.pageUrl))

const pages = computed<ComicPage[]>(() => [{
  id: 0,
  file_path: filePath.value,
  page_number: 1,
}])

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (!props.show) return
  if (document.querySelector('.cv-zoom-overlay')) return
  emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

watch(() => props.show, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})
</script>

<template>
  <Teleport to="body">
    <Transition name="cpv-modal">
      <div v-if="show" class="cpv-backdrop" @click.self="emit('close')">
        <div class="cpv-panel" role="dialog" aria-modal="true">
          <header class="cpv-header">
            <span class="cpv-title">{{ t('cm.tagfetch.preview') }}</span>
            <button
              class="cpv-btn cpv-btn--icon"
              type="button"
              :aria-label="t('cm.tags.close')"
              @click="emit('close')"
            >
              <PhX :size="18" weight="bold" />
            </button>
          </header>
          <div class="cpv-body">
            <ComicViewer :pages="pages" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.cpv-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(6px);
}

.cpv-panel {
  display: flex;
  flex-direction: column;
  width: min(96vw, 1400px);
  height: min(92vh, 920px);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--bg);
  border: 1px solid var(--border);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--text);
}

.cpv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  height: 48px;
  padding: 0 12px 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.cpv-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.cpv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text);
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.cpv-btn:hover {
  background: var(--surface3);
  color: var(--text);
}

.cpv-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.cpv-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

.cpv-modal-enter-active,
.cpv-modal-leave-active {
  transition: opacity 0.2s ease;
}

.cpv-modal-enter-active .cpv-panel,
.cpv-modal-leave-active .cpv-panel {
  transition: transform 0.2s ease;
}

.cpv-modal-enter-from,
.cpv-modal-leave-to {
  opacity: 0;
}

.cpv-modal-enter-from .cpv-panel,
.cpv-modal-leave-to .cpv-panel {
  transform: scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .cpv-modal-enter-active,
  .cpv-modal-leave-active,
  .cpv-modal-enter-active .cpv-panel,
  .cpv-modal-leave-active .cpv-panel {
    animation: none !important;
    transition: none !important;
  }
}
</style>
