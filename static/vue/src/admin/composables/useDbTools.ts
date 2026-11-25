import { computed, ref, type Component } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'
import {
  PhArrowsClockwise,
  PhCopy,
  PhDatabase,
  PhFingerprint,
  PhGlobe,
  PhImage,
  PhMagnifyingGlass,
  PhSelection,
  PhTag,
  PhTrash,
  PhTrashSimple,
} from '@phosphor-icons/vue'

export interface DbTool {
  id: string
  labelKey: string
  icon: Component
  danger?: boolean
  confirmKey?: string
  kind: 'post' | 'sse' | 'rehash' | 'findDup' | 'saveFetched' | 'samples'
  endpoint?: string
  /** Which labelled row this tool belongs in. Fifteen equally-weighted buttons in
   *  one grid read as a wall; grouped by what they act on, the screen says what
   *  the panel can do without a sentence explaining it. */
  group: 'thumbs' | 'cache' | 'tags' | 'duplicates' | 'data'
}

/**
 * DB tools grid + export/import for DatabaseView.
 * Extracted from admin/views/DatabaseView.vue verbatim.
 */
export function useDbTools(deps: {
  t: (key: string) => string
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  errorText: (err: unknown) => string
  readError: (resp: Response) => Promise<string>
  onStartRegen: () => void
  onStartRehash: () => void
  onOpenDuplicates: () => void
  onOpenSamples: () => void
}) {
  const { t, notify, errorText, readError, onStartRegen, onStartRehash, onOpenDuplicates, onOpenSamples } = deps

  const tools: DbTool[] = [
    // ── Миниатюры ──
    { id: 'generate_missing_thumbnails', labelKey: 'admin.database.generateMissingThumbnails', icon: PhImage, kind: 'post', endpoint: '/api/generate_missing_thumbnails', group: 'thumbs' },
    { id: 'regenerate_thumbnails', labelKey: 'admin.database.regenerateThumbnails', icon: PhArrowsClockwise, danger: true, confirmKey: 'admin.database.confirmRegenerateThumbnails', kind: 'sse', group: 'thumbs' },
    { id: 'clear_thumb_cache', labelKey: 'admin.database.clearThumbCache', icon: PhImage, danger: true, confirmKey: 'admin.database.confirmClearThumbCache', kind: 'post', endpoint: '/api/clear_thumb_cache', group: 'thumbs' },
    // ── Кэш ──
    { id: 'save_fetched_tags', labelKey: 'admin.database.saveFetchedTags', icon: PhTag, kind: 'saveFetched', group: 'cache' },
    { id: 'clear_browser_cache', labelKey: 'admin.database.clearBrowserCache', icon: PhGlobe, danger: true, confirmKey: 'admin.database.confirmClearBrowserCache', kind: 'post', endpoint: '/api/clear_browser_cache', group: 'cache' },
    { id: 'clear_tag_cache', labelKey: 'admin.database.clearTagCache', icon: PhTag, danger: true, confirmKey: 'admin.database.confirmClearTagCache', kind: 'post', endpoint: '/api/clear_tag_cache', group: 'cache' },
    // ── Теги ──
    { id: 'clear_tags', labelKey: 'admin.database.clearTags', icon: PhTag, danger: true, confirmKey: 'admin.database.confirmClearTags', kind: 'post', endpoint: '/api/clear_tags', group: 'tags' },
    // ── Дубликаты и превью ──
    // One button, not two: `remove_duplicates` opened this same modal (identical
    // `kind: 'findDup'` handler), so it was a second label for one action. Removal
    // happens inside the modal, per file, with a keeper chosen first.
    { id: 'find_duplicates', labelKey: 'admin.database.findDuplicates', icon: PhMagnifyingGlass, kind: 'findDup', group: 'duplicates' },
    { id: 'deduplicate', labelKey: 'admin.database.deduplicate', icon: PhCopy, danger: true, confirmKey: 'admin.database.confirmDeduplicate', kind: 'post', endpoint: '/api/deduplicate', group: 'duplicates' },
    { id: 'find_samples', labelKey: 'admin.database.findSamples', icon: PhSelection, kind: 'samples', group: 'duplicates' },
    // ── Данные ──
    { id: 'rehash', labelKey: 'admin.database.rehash', icon: PhFingerprint, kind: 'rehash', group: 'data' },
    { id: 'clear_database', labelKey: 'admin.database.clearDatabase', icon: PhDatabase, danger: true, confirmKey: 'admin.database.confirmClearDatabase', kind: 'post', endpoint: '/api/clear_database', group: 'data' },
    { id: 'clear_all', labelKey: 'admin.database.clearAll', icon: PhTrash, danger: true, confirmKey: 'admin.database.confirmClearAll', kind: 'post', endpoint: '/api/clear_all', group: 'data' },
    { id: 'delete_all', labelKey: 'admin.database.deleteAll', icon: PhTrashSimple, danger: true, confirmKey: 'admin.database.confirmDeleteAll', kind: 'post', endpoint: '/api/delete_all', group: 'data' },
  ]

  /** Fixed order: the panel reads top-down from "safe, reversible" to "erases
   *  rows", which is the order a reader needs, not the order of the array. */
  const TOOL_GROUPS = ['thumbs', 'cache', 'tags', 'duplicates', 'data'] as const

  const toolGroups = computed(() =>
    TOOL_GROUPS.map((group) => ({
      group,
      labelKey: `admin.database.toolGroup.${group}`,
      tools: tools.filter((tool) => tool.group === group),
    })).filter((entry) => entry.tools.length > 0),
  )

  const confirmTarget = ref<DbTool | null>(null)

  function onToolClick(tool: DbTool): void {
    if (tool.confirmKey) {
      confirmTarget.value = tool
      return
    }
    executeTool(tool)
  }

  function confirmAction(): void {
    const tool = confirmTarget.value
    if (!tool) return
    confirmTarget.value = null
    executeTool(tool)
  }

  function executeTool(tool: DbTool): void {
    switch (tool.kind) {
      case 'sse':
        onStartRegen()
        break
      case 'rehash':
        onStartRehash()
        break
      case 'findDup':
        onOpenDuplicates()
        break
      case 'samples':
        onOpenSamples()
        break
      case 'saveFetched':
        void saveFetchedTags()
        break
      default:
        if (tool.endpoint) void runPost(tool.endpoint)
    }
  }

  /**
   * Save cached tags for every auto-scanned file — admin-side entry point for
   * the auto-mode "save all from cache" button.
   *
   * Two steps because the write endpoint takes the scope as its argument: the
   * auto_scan marker table supplies it, so files scanned in earlier sessions
   * are covered too. Tags themselves come from the backend's in-process
   * api_cache, which a restart empties — paths still resolve but carry none,
   * so the 0/N reported below can be legitimately zero.
   */
  async function saveFetchedTags(): Promise<void> {
    try {
      const listResp = await fetch('/api/auto_scanned_paths')
      if (!listResp.ok) throw new Error(await readError(listResp))
      const { paths } = (await listResp.json()) as { paths?: string[] }
      if (!paths || paths.length === 0) {
        notify(t('admin.database.noScannedPaths'), 'info')
        return
      }
      const resp = await fetch('/api/save_all_fetched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
      })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { saved?: number; total?: number }
      notify(`${t('admin.database.savedFetchedTags')}: ${data.saved ?? 0}/${data.total ?? paths.length}`, 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  async function runPost(endpoint: string): Promise<void> {
    try {
      const resp = await fetch(endpoint, { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      notify(t('admin.database.done'), 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  // ─── Export / Import (вне сетки 13) ───
  function exportDb(): void {
    window.open('/api/export_db', '_blank')
  }

  const importFile = ref<File | null>(null)

  function onImportFile(e: Event): void {
    const input = e.target as HTMLInputElement
    importFile.value = input.files?.[0] ?? null
  }

  async function importDb(): Promise<void> {
    if (!importFile.value) {
      notify(t('admin.database.chooseFile'), 'error')
      return
    }
    const fd = new FormData()
    fd.append('file', importFile.value)
    try {
      const resp = await fetch('/api/import_db', { method: 'POST', body: fd })
      if (!resp.ok) throw new Error(await readError(resp))
      notify(t('admin.database.importOk'), 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  return {
    tools, toolGroups, confirmTarget, onToolClick, confirmAction, executeTool, runPost,
    exportDb, importFile, onImportFile, importDb,
  }
}
