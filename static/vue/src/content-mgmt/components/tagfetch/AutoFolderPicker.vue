<script setup lang="ts">
/**
 * AutoFolderPicker — checkbox folder tree for selecting scan folders.
 * 2 levels: roots + children, lazy-loads children via GET /api/browse.
 * Uses useFolderTree composable for checked/indeterminate state.
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhFolderOpen,
  PhFolderNotchOpen,
  PhFolder,
  PhCheck,
  PhMinus,
  PhCircleNotch,
} from '@phosphor-icons/vue'
import { useFolderTree, type FolderTreeNode } from '../../composables/useFolderTree'
import type { BrowseResponse } from './auto-types'

const props = defineProps<{
  modelValue: string[]
  disabled?: boolean
  mediaDir?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const { t } = useI18n()

const {
  roots,
  setRoots,
  checkedPaths,
  allChecked,
  someChecked,
  toggleNode,
  toggleAll,
} = useFolderTree()

const loadingRoots = ref(true)

/** Build initial root nodes from mediaDir. */
async function loadRoots(): Promise<void> {
  if (!props.mediaDir) return
  loadingRoots.value = true

  try {
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(props.mediaDir)}`)
    if (!resp.ok) return
    const data = (await resp.json()) as BrowseResponse

    const treeNodes: FolderTreeNode[] = data.entries
      .filter(e => e.is_dir)
      .map(e => ({
        name: e.name,
        rel_path: e.rel_path,
        children: undefined,
        checked: false,
        indeterminate: false,
      }))

    // Synthetic ROOT node: checking it means «the entire media_dir».
    // UI-only contract (backend prefix expansion lands in task 21):
    // toggling this leaf just adds/removes '' in the checked list — it
    // does NOT auto-check real folders; the backend expands '' to all
    // subfolders at scan time.
    treeNodes.unshift({
      name: '/',
      rel_path: '',
      children: undefined,
      checked: false,
      indeterminate: false,
    })

    setRoots(treeNodes)
  } catch {
    // silently fail
  } finally {
    loadingRoots.value = false
  }
}

/** Lazy-load children of a folder node. */
async function loadChildren(node: FolderTreeNode): Promise<void> {
  if (node.children) return // already loaded
  if (!node.rel_path) return // synthetic media_dir root: nothing to lazy-load client-side

  try {
    // /api/browse expects ABSOLUTE paths (silent '/' fallback otherwise —
    // rel_path here would list the filesystem ROOT and mass-check bogus
    // children). Join with mediaDir like FileBrowser does.
    const absPath = props.mediaDir
      ? `${props.mediaDir.replace(/\/+$/, '')}/${node.rel_path}`
      : node.rel_path
    const resp = await fetch(`/api/browse?path=${encodeURIComponent(absPath)}`)
    if (!resp.ok) return
    const data = (await resp.json()) as BrowseResponse

    node.children = data.entries
      .filter(e => e.is_dir)
      .map(e => ({
        name: e.name,
        rel_path: e.rel_path,
        children: undefined,
        checked: node.checked,
        indeterminate: false,
      }))
  } catch {
    // silently fail
  }
}

/** Handle node click: toggle + lazy-load children. */
async function handleToggle(node: FolderTreeNode): Promise<void> {
  await loadChildren(node)
  toggleNode(node)
  emit('update:modelValue', checkedPaths.value)
}

/** Handle select-all toggle. */
function handleToggleAll(): void {
  // Ensure children loaded for all root nodes
  for (const root of roots.value) {
    void loadChildren(root)
  }
  toggleAll()
  emit('update:modelValue', checkedPaths.value)
}

/** Expand/collapse state for children. */
const expanded = ref<Set<string>>(new Set())

function toggleExpand(node: FolderTreeNode): void {
  if (expanded.value.has(node.rel_path)) {
    expanded.value.delete(node.rel_path)
  } else {
    expanded.value.add(node.rel_path)
    void loadChildren(node)
  }
}

function isExpanded(node: FolderTreeNode): boolean {
  return expanded.value.has(node.rel_path)
}

// Sync checkedPaths → parent v-model on root change
watch(checkedPaths, (paths) => {
  emit('update:modelValue', paths)
})

// Re-load roots when mediaDir becomes available (async setting fetch)
watch(() => props.mediaDir, (val) => {
  if (val) void loadRoots()
})

// Initial load
void loadRoots()
</script>

<template>
  <div class="afp glass-panel" :class="{ 'afp--disabled': disabled }">
    <!-- Select-all checkbox -->
    <div class="afp-select-all">
      <button
        class="afp-checkbox"
        type="button"
        :disabled="disabled"
        :aria-label="t('cm.tagfetch.selectAll')"
        @click="handleToggleAll"
      >
        <PhCheck v-if="allChecked" :size="12" />
        <PhMinus v-else-if="someChecked" :size="12" />
      </button>
      <span class="afp-select-all-label">{{ t('cm.tagfetch.selectAll') }}</span>
      <span class="afp-count">({{ checkedPaths.length }})</span>
    </div>

    <!-- Loading state -->
    <div v-if="loadingRoots" class="afp-loading">
      <PhCircleNotch :size="16" class="afp-spin" :aria-hidden="true" />
      <span>{{ t('cm.tagfetch.loadingDirs') }}</span>
    </div>

    <!-- Root nodes -->
    <div v-else class="afp-tree">
      <div v-for="root in roots" :key="root.rel_path" class="afp-node">
        <div class="afp-node-row">
          <!-- Expand toggle (synthetic root: static icon, nothing to expand client-side) -->
          <button
            v-if="root.rel_path"
            class="afp-expand"
            type="button"
            :disabled="disabled"
            @click="toggleExpand(root)"
          >
            <PhFolderOpen v-if="isExpanded(root)" :size="16" />
            <PhFolder v-else :size="16" />
          </button>
          <span v-else class="afp-expand afp-expand--static">
            <PhFolderOpen :size="16" />
          </span>

          <!-- Checkbox -->
          <button
            class="afp-checkbox"
            type="button"
            :disabled="disabled"
            :aria-label="root.name"
            @click="handleToggle(root)"
          >
            <PhCheck v-if="root.checked" :size="12" />
            <PhMinus v-else-if="root.indeterminate" :size="12" />
          </button>

          <span class="afp-node-name">{{ root.name }}</span>
          <span v-if="!root.rel_path" class="afp-node-caption">
            {{ t('cm.tagfetch.foldersRootCaption') }}
          </span>
        </div>

        <!-- Children (lazy-loaded) -->
        <div v-if="isExpanded(root) && root.children" class="afp-children">
          <div v-for="child in root.children" :key="child.rel_path" class="afp-node afp-node--child">
            <div class="afp-node-row">
              <PhFolderNotchOpen :size="14" class="afp-child-icon" />
              <button
                class="afp-checkbox afp-checkbox--sm"
                type="button"
                :disabled="disabled"
                :aria-label="child.name"
                @click="handleToggle(child)"
              >
                <PhCheck v-if="child.checked" :size="10" />
                <PhMinus v-else-if="child.indeterminate" :size="10" />
              </button>
              <span class="afp-node-name afp-node-name--sm">{{ child.name }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.afp {
  border-radius: var(--radius-panel);
  padding: 8px 0;
  max-height: 280px;
  overflow-y: auto;
}

.afp--disabled {
  opacity: 0.5;
  pointer-events: none;
}

.afp-select-all {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  /* Inner strip, same treatment as .fb-toolbar: a translucent wash so the
     panel's blur still reads through it instead of an opaque header block. */
  background: color-mix(in srgb, var(--surface) 40%, transparent);
  border-bottom: 1px solid var(--border);
}

.afp-select-all-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.afp-count {
  font-size: 12px;
  color: var(--text2);
}

.afp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 16px;
  text-align: center;
  color: var(--text2);
  font-size: 13px;
}

.afp-spin {
  flex-shrink: 0;
  color: var(--accent);
  animation: afp-spin 0.8s linear infinite;
}

@keyframes afp-spin {
  to { transform: rotate(360deg); }
}

.afp-tree {
  padding: 4px 0;
}

.afp-node {
  user-select: none;
}

.afp-node-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  cursor: pointer;
  transition: background var(--transition);
}

.afp-node-row:hover {
  /* Translucent so the hover reads as a wash over the glass, not an opaque
     bar painted on top of it. */
  background: color-mix(in srgb, var(--surface2) 55%, transparent);
}

.afp-node--child {
  padding-left: 20px;
}

.afp-expand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  flex-shrink: 0;
  transition: color var(--transition);
}

.afp-expand:hover {
  color: var(--text);
}

.afp-expand--static {
  cursor: default;
}

.afp-expand--static:hover {
  color: var(--text2);
}

.afp-checkbox {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 2px solid var(--border-light);
  border-radius: var(--radius-chip);
  /* Unchecked box = a hole in the glass. var(--bg) is opaque #121212, so the
     unchecked squares read as dark cut-outs. 55% wash matches .fp-root-btn. */
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
  transition: border-color var(--transition), background var(--transition);
}

.afp-checkbox:hover {
  border-color: var(--accent);
}

/* Keyboard target: the box, the twisty and the select-all box are real
   buttons, so they take the accent ring every other control in this build
   wears. */
.afp-checkbox:focus-visible,
.afp-expand:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.afp-checkbox--sm {
  width: 16px;
  height: 16px;
}

.afp-child-icon {
  width: 14px;
  height: 14px;
  color: var(--text2);
  flex-shrink: 0;
}

.afp-node-name {
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.afp-node-name--sm {
  font-size: 12px;
}

.afp-node-caption {
  font-size: 12px;
  color: var(--text2);
  white-space: nowrap;
}

.afp-children {
  padding-left: 8px;
}

/* ── prefers-reduced-motion (idiom B): hover/check feedback appears
   instantly (.action-btn is gated globally in style.css) ── */
@media (prefers-reduced-motion: reduce) {
  .afp-node-row,
  .afp-expand,
  .afp-checkbox,
  .afp-spin {
    transition: none !important;
    animation: none !important;
  }
}
</style>
