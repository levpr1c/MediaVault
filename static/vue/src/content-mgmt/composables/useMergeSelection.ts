import { ref } from 'vue'
import type { ComicListItem } from '../api/comics'

/**
 * Two-comic merge selection for ComicsEditorView (order matters:
 * first pick = target, second = appended comic).
 * Extracted from content-mgmt/views/ComicsEditorView.vue verbatim.
 */
export function useMergeSelection(deps: {
  t: (key: string, params?: Record<string, string>) => string
  notify: (msg: string, type?: 'success' | 'error' | 'info' | 'warning') => void
  errorText: (err: unknown) => string
  mergeComics: (ids: [number, number]) => Promise<unknown>
}) {
  const { t, notify, errorText, mergeComics } = deps

  // ── Merge selection (exactly two comics, order matters) ──────────────────────

  /** Ordered selection: first pick = target, second = appended comic. */
  const mergeSel = ref<ComicListItem[]>([])

  function toggleMergeSel(comic: ComicListItem): void {
    const idx = mergeSel.value.findIndex((c) => c.id === comic.id)
    if (idx >= 0) {
      mergeSel.value = mergeSel.value.filter((c) => c.id !== comic.id)
      return
    }
    if (mergeSel.value.length >= 2) mergeSel.value = [mergeSel.value[1] as ComicListItem]
    mergeSel.value = [...mergeSel.value, comic]
  }

  function isMergeSel(comic: ComicListItem): boolean {
    return mergeSel.value.some((c) => c.id === comic.id)
  }

  const merging = ref(false)

  async function mergeSelected(): Promise<void> {
    const [a, b] = mergeSel.value
    if (!a || !b) return
    if (!window.confirm(t('cm.editor.mergeConfirm', { a: a.title, b: b.title }))) return
    merging.value = true
    try {
      await mergeComics([a.id, b.id])
      notify(t('cm.editor.merged'), 'success')
      mergeSel.value = []
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      merging.value = false
    }
  }

  return { mergeSel, toggleMergeSel, isMergeSel, merging, mergeSelected }
}
