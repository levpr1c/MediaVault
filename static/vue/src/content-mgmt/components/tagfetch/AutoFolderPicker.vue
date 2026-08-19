<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCaretRight, PhFolder, PhFolderOpen } from '@phosphor-icons/vue'
import { useTilt } from '../../composables/fx/tilt'
import type { BrowseEntry, BrowseResponse } from './auto-types'
import { useFolderTree, type TreeNode } from './useFolderTree'

const { t } = useI18n()

/* ── Props & emits ── */
const props = defineProps<{
  mediaDir: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', paths: string[]): void
}>()

/* ── State ── */
const loading = ref(true)
const rootNodes = ref<TreeNode[]>([])
const loadingPaths = ref<Set<string>>(new Set())

/* ── Tree checkbox composable ── */
const {
  checkedPaths,
  totalPaths,
  allChecked,
  someChecked,
  toggleNode,
  toggleSelectAll,
  nodeIsChecked,
  nodeIsIndeterminate,
} = useFolderTree({ emit, rootNodes })

/* ── Fetch helpers ── */
async function fetchEntries(dirPath: string): Promise<BrowseEntry[]> {
  const res = await fetch(`/api/browse?path=${encodeURIComponent(dirPath)}`)
  if (!res.ok) return []
  const data: BrowseResponse = await res.json()
  return data.entries.filter((e) => e.is_dir)
}

/* ── Load top-level dirs ── */
async function loadRoots() {
  loading.value = true
  const entries = await fetchEntries(props.mediaDir)
  rootNodes.value = entries.map((e) => ({
    entry: e,
    children: [],
    expanded: false,
    loaded: false,
    checked: false,
  }))
  loading.value = false
}

/* ── Expand / collapse ── */
async function toggleExpand(node: TreeNode) {
  if (node.expanded) {
    node.expanded = false
    return
  }
  node.expanded = true
  if (node.loaded) return
  loadingPaths.value.add(node.entry.path)
  const entries = await fetchEntries(node.entry.path)
  node.children = entries.map((e) => ({
    entry: e,
    children: [],
    expanded: false,
    loaded: false,
    checked: false,
  }))
  node.loaded = true
  loadingPaths.value.delete(node.entry.path)
}

/* ── Init ── */
const rootEl = ref<HTMLElement | null>(null)
useTilt(rootEl, { maxDeg: 2, restX: 25, restY: 45 })

loadRoots()
</script>

<template>
  <div ref="rootEl" class="tf-glass rounded-[14px] p-4">
    <!-- Header -->
    <div class="flex items-center gap-1.5 mb-3">
      <PhFolder class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" :weight="'fill'" />
      <span class="tf-eyebrow" style="margin-bottom:0">{{ t('cm.tagfetch.exclusions') }}</span>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="flex items-center gap-2 py-3 text-sm text-[var(--text2)]">
      <div class="w-4 h-4 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
      {{ t('cm.tagfetch.loadingDirs') }}
    </div>

    <!-- Empty -->
    <div v-else-if="rootNodes.length === 0" class="py-3 text-sm text-[var(--text2)]">
      {{ t('cm.tagfetch.noDirs') }}
    </div>

    <!-- Tree -->
    <div v-else class="flex flex-col gap-0.5">
      <!-- Select All -->
      <label
        class="flex items-center gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer select-none transition-colors hover:bg-[var(--surface2)]"
        :class="{ 'opacity-40 pointer-events-none': disabled }"
      >
        <input
          type="checkbox"
          class="auto-checkbox"
          :checked="allChecked"
          :indeterminate.prop="someChecked"
          @change="toggleSelectAll"
        />
        <span class="text-[13px] font-semibold text-[var(--text)]">{{ t('cm.tagfetch.selectAll') }}</span>
        <span class="text-[11px] text-[var(--text2)] ml-auto">{{ checkedPaths.size }}/{{ totalPaths }}</span>
      </label>

      <!-- Separator -->
      <div class="h-px bg-[var(--border)] mx-2 my-1" />

      <!-- Root nodes -->
      <div v-for="node in rootNodes" :key="node.entry.path">
        <div
          class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl select-none transition-colors"
          :class="[
            node.checked ? 'bg-[var(--accent-glow)]' : 'hover:bg-[var(--surface2)]',
            disabled ? 'opacity-40 pointer-events-none' : 'cursor-pointer',
          ]"
        >
          <!-- Expand arrow -->
          <button
            type="button"
            class="w-5 h-5 flex items-center justify-center shrink-0 rounded transition-transform"
            :class="{ 'rotate-90': node.expanded }"
            :disabled="disabled"
            @click.stop="toggleExpand(node)"
          >
            <PhCaretRight class="w-3.5 h-3.5 text-[var(--text2)]" />
          </button>

          <!-- Checkbox -->
          <input
            type="checkbox"
            class="auto-checkbox"
            :checked="nodeIsChecked(node)"
            :indeterminate.prop="nodeIsIndeterminate(node)"
            :disabled="disabled"
            @change="toggleNode(node)"
            @click.stop
          />

          <!-- Folder icon + name -->
          <div class="flex items-center gap-1.5 min-w-0">
            <PhFolderOpen v-if="node.expanded" class="w-4 h-4 text-[var(--accent)] shrink-0" :weight="'fill'" />
            <PhFolder v-else class="w-4 h-4 text-[var(--text2)] shrink-0" :weight="'fill'" />
            <span class="text-[13px] font-medium text-[var(--text)] truncate">{{ node.entry.name }}</span>
          </div>

          <!-- Loading indicator -->
          <div v-if="loadingPaths.has(node.entry.path)" class="w-3.5 h-3.5 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin ml-auto shrink-0" />
        </div>

        <!-- Children -->
        <div v-if="node.expanded && node.children.length > 0" class="ml-5 flex flex-col gap-0.5">
          <div
            v-for="child in node.children"
            :key="child.entry.path"
            class="flex items-center gap-2 px-2.5 py-1 rounded-lg select-none transition-colors"
            :class="[
              child.checked ? 'bg-[var(--accent-glow)]' : 'hover:bg-[var(--surface2)]',
              disabled ? 'opacity-40 pointer-events-none' : 'cursor-pointer',
            ]"
          >
            <input
              type="checkbox"
              class="auto-checkbox"
              :checked="child.checked"
              :disabled="disabled"
              @change="toggleNode(child)"
              @click.stop
            />
            <PhFolder class="w-3.5 h-3.5 text-[var(--text2)] shrink-0" :weight="'fill'" />
            <span class="text-[12px] text-[var(--text)] truncate">{{ child.entry.name }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.auto-checkbox {
  appearance: none;
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--border-light);
  border-radius: var(--radius-inner);
  background: var(--surface2);
  cursor: pointer;
  position: relative;
  flex-shrink: 0;
  transition: all 0.15s ease;
}
.auto-checkbox:checked {
  background: var(--accent);
  border-color: var(--accent);
}
.auto-checkbox:checked::after {
  content: '';
  position: absolute;
  left: 4px;
  top: 1px;
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.auto-checkbox:indeterminate {
  background: var(--accent);
  border-color: var(--accent);
}
.auto-checkbox:indeterminate::after {
  content: '';
  position: absolute;
  left: 3px;
  top: 6px;
  width: 8px;
  height: 2px;
  background: #fff;
  border-radius: 1px;
}
.auto-checkbox:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
