<script setup lang="ts">
/**
 * FolderPicker — root-folder dropdown + breadcrumb navigation.
 * Derives root segments from media_dir path. No API calls.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhFolderOpen, PhCaretDown, PhCaretRight } from '@phosphor-icons/vue'

const props = defineProps<{
  modelValue: string
  mediaDir?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()

const showDropdown = ref(false)

/** Root segments derived from mediaDir. */
const roots = computed(() => {
  if (!props.mediaDir) return []
  const parts = props.mediaDir.split('/').filter(Boolean)
  return parts
})

/** Breadcrumb segments from current modelValue relative to mediaDir. */
const breadcrumbs = computed(() => {
  const dir = props.modelValue
  if (!dir || !props.mediaDir) return []
  const relative = dir.startsWith(props.mediaDir)
    ? dir.slice(props.mediaDir.length)
    : dir
  return relative.split('/').filter(Boolean)
})

function selectRoot(index: number): void {
  const parts = roots.value.slice(0, index + 1)
  const path = '/' + parts.join('/')
  emit('update:modelValue', path)
  showDropdown.value = false
}

function selectBreadcrumb(index: number): void {
  const allParts = roots.value.concat(breadcrumbs.value.slice(0, index + 1))
  const path = '/' + allParts.join('/')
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
      <button class="fp-root-btn" type="button" @click="toggleDropdown">
        <PhFolderOpen :size="16" />
        <span class="fp-root-label">{{ roots[roots.length - 1] ?? t('cm.tagfetch.local') }}</span>
        <PhCaretDown :size="14" />
      </button>
      <Transition name="fp-dd">
        <div v-if="showDropdown" class="fp-dd-list">
          <button
            v-for="(root, i) in roots"
            :key="i"
            class="fp-dd-item"
            type="button"
            @click="selectRoot(i)"
          >
            <PhFolderOpen :size="14" />
            {{ root }}
          </button>
        </div>
      </Transition>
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
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.fp-root-btn:hover {
  background: var(--surface2);
  border-color: var(--border-light);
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
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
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
  background: var(--surface2);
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
  border-radius: 4px;
  white-space: nowrap;
  transition: background var(--transition), color var(--transition);
}

.fp-crumb:hover {
  background: var(--accent-glow);
  color: var(--accent-hover);
}

.fp-dd-enter-active,
.fp-dd-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.fp-dd-enter-from,
.fp-dd-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .fp-dd-enter-active,
  .fp-dd-leave-active {
    transition: none !important;
  }
}
</style>
