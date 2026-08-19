import { ref, computed, type Ref } from 'vue'
import type { BrowseEntry } from './auto-types'

export interface TreeNode {
  entry: BrowseEntry
  children: TreeNode[]
  expanded: boolean
  loaded: boolean
  checked: boolean
}

export function useFolderTree(opts: {
  emit: (e: 'update:modelValue', paths: string[]) => void
  rootNodes: Ref<TreeNode[]>
}) {
  const { emit, rootNodes } = opts
  const checkedPaths = ref<Set<string>>(new Set())

  /* ── Collect leaf rel_paths under a node ── */
  function collectPaths(node: TreeNode): string[] {
    const paths: string[] = []
    if (node.children.length === 0) {
      if (node.entry.rel_path) paths.push(node.entry.rel_path)
    } else {
      for (const child of node.children) {
        paths.push(...collectPaths(child))
      }
    }
    return paths
  }

  /* ── Check / uncheck a node and all its descendants ── */
  function setCheckedRecursive(node: TreeNode, checked: boolean) {
    node.checked = checked
    const paths = collectPaths(node)
    for (const p of paths) {
      if (checked) checkedPaths.value.add(p)
      else checkedPaths.value.delete(p)
    }
  }

  function emitUpdate() {
    emit('update:modelValue', Array.from(checkedPaths.value))
  }

  function toggleNode(node: TreeNode) {
    setCheckedRecursive(node, !node.checked)
    emitUpdate()
  }

  function toggleSelectAll() {
    if (allChecked.value) {
      checkedPaths.value.clear()
      for (const node of rootNodes.value) {
        setCheckedRecursive(node, false)
      }
    } else {
      for (const node of rootNodes.value) {
        setCheckedRecursive(node, true)
      }
    }
    emitUpdate()
  }

  /* ── Per-node check state ── */
  function nodeCheckedCount(node: TreeNode): number {
    const paths = collectPaths(node)
    return paths.filter((p) => checkedPaths.value.has(p)).length
  }

  function nodeIsChecked(node: TreeNode): boolean {
    if (node.children.length === 0) return checkedPaths.value.has(node.entry.rel_path)
    return collectPaths(node).every((p) => checkedPaths.value.has(p))
  }

  function nodeIsIndeterminate(node: TreeNode): boolean {
    if (node.children.length === 0) return false
    const total = collectPaths(node).length
    if (total === 0) return false
    const checked = nodeCheckedCount(node)
    return checked > 0 && checked < total
  }

  /* ── Global check state ── */
  const totalPaths = computed(() => {
    let count = 0
    for (const node of rootNodes.value) {
      count += collectPaths(node).length
    }
    return count
  })

  const allChecked = computed(() => checkedPaths.value.size > 0 && checkedPaths.value.size >= totalPaths.value)

  const someChecked = computed(() => {
    if (allChecked.value) return false
    return checkedPaths.value.size > 0
  })

  return {
    checkedPaths,
    totalPaths,
    allChecked,
    someChecked,
    collectPaths,
    setCheckedRecursive,
    toggleNode,
    toggleSelectAll,
    nodeCheckedCount,
    nodeIsChecked,
    nodeIsIndeterminate,
    emitUpdate,
  }
}
