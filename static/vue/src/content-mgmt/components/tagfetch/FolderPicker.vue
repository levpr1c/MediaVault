<script setup lang="ts">
/**
 * FolderPicker — root-folder dropdown + breadcrumb navigation.
 * Dropdown lists REAL media_dir subfolders via GET /api/browse
 * (same source as AutoFolderPicker), plus media_dir itself first.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnimatePresence, motion } from 'motion-v'
import { PhFolderOpen, PhCaretDown, PhCaretRight, PhCircleNotch, PhWarningCircle } from '@phosphor-icons/vue'
import { useModalMotion } from '../../../shared/modal/useModalMotion'

const props = defineProps<{
  modelValue: string
  mediaDir?: string
}>()

/** Browse entry incl. the absolute `path` the API returns (media.py _list_dir_sync). */
interface BrowseDirEntry {
  name: string
  is_dir: boolean
  rel_path: string
  path: string
}

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()

/* Один motion-диалект на всё модальное семейство (см. shared/modal/useModalMotion).
   Здесь — пресет `popover`: та же кривая, что у модалок, но 150 ms и без scale. */
const modalMotion = useModalMotion()

interface FolderOption {
  /** Display label: `/ <basename>` for media_dir, rel_path for subfolders. */
  label: string
  /** Full absolute path emitted on selection. */
  path: string
}

const showDropdown = ref(false)
const options = ref<FolderOption[]>([])
const loading = ref(false)
const loadError = ref(false)

/** Basename of a path ('' when empty). */
function basename(path: string | undefined): string {
  if (!path) return ''
  return path.split('/').filter(Boolean).pop() ?? ''
}

/** Load real subdirectories of media_dir via the browse API. */
async function loadOptions(): Promise<void> {
  if (!props.mediaDir) {
    options.value = []
    return
  }
  loading.value = true
  loadError.value = false
  try {
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(props.mediaDir)}`)
    if (!resp.ok) throw new Error(`browse failed: ${resp.status}`)
    const data = (await resp.json()) as { entries: BrowseDirEntry[] }
    const dirs: FolderOption[] = data.entries
      .filter(e => e.is_dir)
      .map(e => ({ label: e.rel_path || e.name, path: e.path }))
    options.value = [{ label: `/ ${basename(props.mediaDir)}`, path: props.mediaDir }, ...dirs]
  } catch {
    options.value = []
    loadError.value = true
  } finally {
    loading.value = false
  }
}

onMounted(loadOptions)
watch(() => props.mediaDir, loadOptions)

/** Breadcrumb segments from current modelValue relative to mediaDir. */
const breadcrumbs = computed(() => {
  const dir = props.modelValue
  if (!dir || !props.mediaDir) return []
  const relative = dir.startsWith(props.mediaDir)
    ? dir.slice(props.mediaDir.length)
    : dir
  return relative.split('/').filter(Boolean)
})

function selectOption(option: FolderOption): void {
  emit('update:modelValue', option.path)
  showDropdown.value = false
}

function selectBreadcrumb(index: number): void {
  const baseParts = (props.mediaDir ?? '').split('/').filter(Boolean)
  const path = '/' + baseParts.concat(breadcrumbs.value.slice(0, index + 1)).join('/')
  emit('update:modelValue', path)
}

function toggleDropdown(): void {
  showDropdown.value = !showDropdown.value
}

function onClickOutside(e: MouseEvent): void {
  const target = e.target as HTMLElement
  if (!target.closest('.fp-dropdown')) {
    showDropdown.value = false
  }
}

watch(showDropdown, (open) => {
  if (open) {
    document.addEventListener('click', onClickOutside, { once: true })
  }
})
</script>

<template>
  <div class="fp">
    <!-- Root folder dropdown -->
    <div class="fp-dropdown">
      <button
        class="fp-root-btn"
        type="button"
        :disabled="loadError"
        @click="toggleDropdown"
      >
        <PhFolderOpen :size="16" />
        <span class="fp-root-label">{{ basename(mediaDir) || t('cm.tagfetch.local') }}</span>
        <PhCaretDown :size="14" />
      </button>
      <span v-if="loadError" class="fp-error">
        <PhWarningCircle :size="13" :aria-hidden="true" />
        {{ t('cm.tagfetch.loadFailed') }}
      </span>
<AnimatePresence>
          <motion.div
            v-if="showDropdown" key="fp-dd" class="fp-dd-list glass-panel"
            v-bind="modalMotion.popover.value"
          >
          <div v-if="loading" class="fp-dd-loading">
            <PhCircleNotch :size="14" class="fp-spin" :aria-hidden="true" />
            <span>{{ t('cm.tagfetch.loadingDirs') }}</span>
          </div>
          <template v-else>
            <button
              v-for="option in options"
              :key="option.path"
              class="fp-dd-item"
              type="button"
              @click="selectOption(option)"
            >
              <PhFolderOpen :size="14" />
              {{ option.label }}
            </button>
          </template>
        </motion.div>
      </AnimatePresence>
    </div>

    <!-- Breadcrumb navigation -->
    <nav v-if="breadcrumbs.length > 0" class="fp-breadcrumb" aria-label="Folder path">
      <template v-for="(seg, i) in breadcrumbs" :key="i">
        <PhCaretRight :size="12" class="fp-sep" />
        <button
          class="fp-crumb"
          type="button"
          @click="selectBreadcrumb(i)"
        >
          {{ seg }}
        </button>
      </template>
    </nav>
  </div>
</template>

<style scoped>
.fp {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-height: 36px;
}

.fp-dropdown {
  position: relative;
}

.fp-root-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  /* Inner control, NOT a second floating card: it lives inside the glass
     .tfm-picker, so it takes a flat translucent fill and lets the panel's
     own blur read through. */
  background: color-mix(in srgb, var(--surface) 55%, transparent);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.fp-root-btn:hover {
  background: color-mix(in srgb, var(--surface2) 55%, transparent);
  border-color: var(--border-light);
}

.fp-root-btn:focus-visible,
.fp-crumb:focus-visible,
.fp-dd-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.fp-root-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.fp-error {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--danger);
  font-size: 12px;
}

.fp-dd-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  font-size: 13px;
  color: var(--text2);
}

.fp-spin {
  flex-shrink: 0;
  color: var(--accent);
  animation: fp-spin 0.8s linear infinite;
}

@keyframes fp-spin {
  to { transform: rotate(360deg); }
}

.fp-root-label {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fp-dd-list {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: var(--z-dropdown);
  min-width: 200px;
  max-height: 260px;
  overflow-y: auto;
  border-radius: var(--radius-panel);
  box-shadow: var(--glass-shadow-lift);
  transform-origin: top center;
}

.fp-dd-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
  text-align: left;
  transition: background var(--transition);
}

.fp-dd-item:hover {
  /* Translucent, like every other wash inside a glass panel: an opaque
     --surface2 would sit on the blur as a flat block. */
  background: color-mix(in srgb, var(--surface2) 70%, transparent);
}

.fp-breadcrumb {
  display: flex;
  align-items: center;
  gap: 2px;
  overflow: hidden;
}

.fp-sep {
  color: var(--text2);
  flex-shrink: 0;
}

.fp-crumb {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: var(--radius-chip);
  white-space: nowrap;
  transition: background var(--transition), color var(--transition);
}

.fp-crumb:hover {
  background: var(--accent-glow);
  color: var(--accent-hover);
}

/* Вход/выход анимирует AnimatePresence + shared/modal/useModalMotion.ts
   (пресет `popover`). Reduce-блок остаётся ради спиннера загрузки. */
@media (prefers-reduced-motion: reduce) {
  .fp-spin {
    transition: none !important;
    animation: none !important;
  }
}
</style>
