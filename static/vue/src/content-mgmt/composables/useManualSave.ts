import { ref } from 'vue'

export type SaveSource = 'r34' | 'dan' | 'both'

export interface FetchFileResponse {
  r34: string[]
  r34_image: string
  r34_preview: string
  dan: string[]
  dan_general: string[]
  dan_artist: string[]
  dan_character: string[]
  dan_copyright: string[]
  dan_meta: string[]
  dan_image: string
  dan_preview: string
  db_tags: string
  tag_categories: Record<string, string>
  md5: string
}


/**
 * Manual save flow for TagFetchManualView (fetch display state + save ops).
 * Extracted from content-mgmt/views/TagFetchManualView.vue verbatim.
 */
export function useManualSave(deps: {
  selected: { value: { rel_path: string } | null }
  t: (key: string) => string
  notify: (msg: string, type?: 'success' | 'error' | 'info' | 'warning') => void
  errorText: (err: unknown) => string
  readApiError: (resp: Response, fallback: string) => Promise<string>
}) {
  const { selected, t, notify, errorText, readApiError } = deps
  const fetching = ref(false)
  const savingSource = ref<SaveSource | null>(null)
  const savingAll = ref(false)
  const savingVisibleAll = ref(false)
  const clearing = ref(false)

  const fetchedData = ref<FetchFileResponse | null>(null)
  const dbTags = ref('')
  const tagColors = ref<Record<string, string>>({})
  const r34ImgBroken = ref(false)
  const danImgBroken = ref(false)

  function resetFetchState(): void {
    fetchedData.value = null
    dbTags.value = ''
    tagColors.value = {}
    r34ImgBroken.value = false
    danImgBroken.value = false
  }

  async function saveTo(source: SaveSource): Promise<void> {
    if (!selected.value || savingSource.value) return
    savingSource.value = source
    try {
      const resp = await fetch('/api/save_file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selected.value.rel_path, source }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      const data = (await resp.json()) as { ok?: boolean; tags?: string }
      if (data.ok) {
        if (typeof data.tags === 'string') dbTags.value = data.tags
        notify(t('cm.tagfetch.saved'), 'success')
      }
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      savingSource.value = null
    }
  }

  /** POST /api/clear_cache — drop cached API/MD5 results for the current file. */
  async function clearCache(): Promise<void> {
    if (!selected.value || clearing.value) return
    clearing.value = true
    try {
      const resp = await fetch('/api/clear_cache', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selected.value.rel_path }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      const data = (await resp.json()) as { ok?: boolean }
      if (data.ok) {
        resetFetchState()
        notify(t('cm.tagfetch.clearCache'), 'success')
      }
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      clearing.value = false
    }
  }

  /** POST /api/save_all_fetched — save all cached tags for the current file. */
  async function saveAll(): Promise<void> {
    if (!selected.value || savingAll.value) return
    savingAll.value = true
    try {
      const resp = await fetch('/api/save_all_fetched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: [selected.value.rel_path] }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      const data = (await resp.json()) as {
        saved?: number
        total?: number
        results?: Array<{ saved?: boolean }>
      }
      if (data.results?.[0]?.saved && typeof data.results[0].saved === 'boolean') {
        await refreshDbTags()
      }
      notify(`${t('cm.tagfetch.saveAll')}: ${data.saved ?? 0}/${data.total ?? 1}`, 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      savingAll.value = false
    }
  }

  /**
   * POST /api/save_all_fetched for an arbitrary path set — the files visible in
   * the browser list. The endpoint reads only the API cache and skips paths
   * with no entry, so never-fetched files are harmless no-ops; the empty case
   * is guarded here because the endpoint 400s on an empty `paths`.
   */
  async function saveVisibleFromCache(paths: string[]): Promise<void> {
    if (paths.length === 0 || savingVisibleAll.value) return
    savingVisibleAll.value = true
    try {
      const resp = await fetch('/api/save_all_fetched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      const data = (await resp.json()) as {
        saved?: number
        total?: number
        results?: Array<{ path: string; saved?: boolean }>
      }
      if (selected.value && data.results?.some(r => r.path === selected.value?.rel_path && r.saved)) {
        await refreshDbTags()
      }
      notify(`${t('cm.tagfetch.savedFromCache')}: ${data.saved ?? 0}/${data.total ?? paths.length}`, 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      savingVisibleAll.value = false
    }
  }

  /** Re-fetch DB tags for the current file via /api/fetch_file cache hit. */
  async function refreshDbTags(): Promise<void> {
    if (!selected.value) return
    try {
      const resp = await fetch(`/api/fetch_file?path=${encodeURIComponent(selected.value.rel_path)}`)
      if (!resp.ok) return
      const data = (await resp.json()) as FetchFileResponse
      dbTags.value = data.db_tags ?? ''
      tagColors.value = data.tag_categories ?? {}
    } catch {
      // keep previous db tags on failure
    }
  }

  return {
    fetching, savingSource, savingAll, savingVisibleAll, clearing,
    fetchedData, dbTags, tagColors, r34ImgBroken, danImgBroken,
    resetFetchState, saveTo, clearCache, saveAll, saveVisibleFromCache, refreshDbTags,
  }
}
