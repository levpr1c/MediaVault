import { ref, computed } from 'vue'

export interface FolderTreeNode {
  name: string
  rel_path: string
  children?: FolderTreeNode[]
  checked: boolean
  indeterminate: boolean
}

/**
 * Checkbox tree composable for folder selection.
 * Recursive check/uncheck, leaf rel_path collection,
 * select-all, per-node checked/indeterminate states.
 */
export function useFolderTree() {
  const roots = ref<FolderTreeNode[]>([])

  function setRoots(items: FolderTreeNode[]): void {
    roots.value = items
  }

  /** Recursively collect all leaf rel_paths that are checked. */
  function collectChecked(node: FolderTreeNode): string[] {
    if (!node.children || node.children.length === 0) {
      return node.checked ? [node.rel_path] : []
    }
    const paths: string[] = []
    for (const child of node.children) {
      paths.push(...collectChecked(child))
    }
    return paths
  }

  /** All checked leaf rel_paths. */
  const checkedPaths = computed<string[]>(() => {
    const result: string[] = []
    for (const root of roots.value) {
      result.push(...collectChecked(root))
    }
    return result
  })

  /** Total number of leaves in tree. */
  function countLeaves(node: FolderTreeNode): number {
    if (!node.children || node.children.length === 0) return 1
    let count = 0
    for (const child of node.children) {
      count += countLeaves(child)
    }
    return count
  }

  /** Total count of checked leaves. */
  const totalChecked = computed(() => {
    return checkedPaths.value.length
  })

  /** Total count of all leaves. */
  const totalPaths = computed(() => {
    let count = 0
    for (const root of roots.value) {
      count += countLeaves(root)
    }
    return count
  })

  /** Whether all leaves are checked. */
  const allChecked = computed(() => totalPaths.value > 0 && totalChecked.value === totalPaths.value)

  /** Whether some (but not all) leaves are checked. */
  const someChecked = computed(() => totalChecked.value > 0 && !allChecked.value)

  /** Propagate checked state down from a node. */
  function propagateDown(node: FolderTreeNode, checked: boolean): void {
    node.checked = checked
    node.indeterminate = false
    if (node.children) {
      for (const child of node.children) {
        propagateDown(child, checked)
      }
    }
  }

  /** Update a node's indeterminate state based on children. */
  function updateIndeterminate(node: FolderTreeNode): void {
    if (!node.children || node.children.length === 0) return
    const all = node.children.every(c => c.checked && !c.indeterminate)
    const none = node.children.every(c => !c.checked && !c.indeterminate)
    node.checked = all
    node.indeterminate = !all && !none
  }

  /** Toggle a single node. */
  function toggleNode(node: FolderTreeNode): void {
    const newChecked = !node.checked
    propagateDown(node, newChecked)
    // walk up from roots to recalculate indeterminate
    for (const root of roots.value) {
      recalcUp(root)
    }
  }

  /** Recursively recalc indeterminate from a node upward. */
  function recalcUp(node: FolderTreeNode): void {
    if (node.children) {
      for (const child of node.children) {
        recalcUp(child)
      }
      updateIndeterminate(node)
    }
  }

  /** Toggle all (select-all / deselect-all). */
  function toggleAll(): void {
    const target = !allChecked.value
    for (const root of roots.value) {
      propagateDown(root, target)
    }
  }

  /** Set checked state for a specific path. */
  function setChecked(path: string, checked: boolean): void {
    function walk(node: FolderTreeNode): boolean {
      if (node.rel_path === path) {
        propagateDown(node, checked)
        return true
      }
      if (node.children) {
        for (const child of node.children) {
          if (walk(child)) return true
        }
      }
      return false
    }
    for (const root of roots.value) {
      walk(root)
    }
    for (const root of roots.value) {
      recalcUp(root)
    }
  }

  return {
    roots,
    setRoots,
    checkedPaths,
    totalChecked,
    totalPaths,
    allChecked,
    someChecked,
    toggleNode,
    toggleAll,
    setChecked,
  }
}
