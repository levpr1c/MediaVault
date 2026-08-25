import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorText, notify, parseTags, readApiError } from '../utils'
import type { CategoryVm } from '../components/tabs/tab-types'

/**
 * useComicsTagging — comics data/logic for the tag manager COMICS tab.
 *
 * Extracted verbatim from ComicsTaggerTab.vue (structural split): the
 * comics masonry list (GET /api/comics/list), per-comic page loading
 * (POST /api/comics/get), the page-viewer state (open/close/navigation),
 * per-page tag editing (POST /api/comics/pages/tag|untag + GET
 * /api/fileinfo refresh) and whole-comic drop tagging (one POST per
 * page). Backend contract is path-based — see src/app/routes/comics.py;
 * page ids are STABLE across saves (differential update), so viewer
 * state may rely on paths/indexes as before.
 *
 * Presentation stays in ComicsTaggerTab.vue: it reads the dragged tag
 * off the DragEvent (dataTransfer with `dragTag` fallback), signals the
 * shell via `dragEnd`, then delegates the API work to `dropTagOnComic`.
 *
 * Renames vs. the pre-extraction component: loadComicPages → openComic,
 * closeComicViewer → closeViewer, onComicsDrop → dropTagOnComic (tag
 * reading moved to the caller).
 */

/** Row of GET /api/comics/list. */
export interface ComicListItem {
  id: number
  title: string
  cover: string | null
  source: string
  page_count: number
}

/** Page row of POST /api/comics/get. */
export interface ComicPage {
  page_number: number
  path: string
}

/** Response of POST /api/comics/get. */
export interface ComicDetail {
  id: number
  title: string
  cover: string | null
  pages: ComicPage[]
}

/** Add-tag suggestion entry rendered by the viewer. */
export interface TagSuggestion {
  name: string
}

interface FileInfoResponse {
  db_tags?: string
}

export interface UseComicsTaggingOptions {
  /** Full category list (unfiltered) — suggestion source + membership snapshot. */
  categories: () => CategoryVm[]
  /** Tag currently dragged from the shell-owned sidebar (drop fallback). */
  dragTag: () => string
}

export interface UseComicsTaggingReturn {
  // ── Comics list ──
  comics: Ref<ComicListItem[]>
  comicsLoading: Ref<boolean>
  comicsError: Ref<string>
  loadComics: () => Promise<void>

  // ── Selected comic / page viewer ──
  selectedComic: Ref<ComicDetail | null>
  comicPages: Ref<ComicPage[]>
  currentPageIndex: Ref<number>
  /** True while the viewer overlay should be shown (open AND comic loaded). */
  viewerVisible: ComputedRef<boolean>
  openComic: (comic: ComicListItem) => Promise<void>
  navigatePage: (direction: -1 | 1) => Promise<void>
  closeViewer: () => void

  // ── Page tags ──
  pageTags: Ref<Record<string, string[]>>
  currentPageTags: ComputedRef<string[]>
  saving: Ref<boolean>
  resolvePageTagSource: (tag: string) => string
  addPageTag: (tag: string) => void
  removePageTag: (tag: string) => void

  // ── Add-tag search ──
  tagSearch: Ref<string>
  filteredSuggestions: ComputedRef<TagSuggestion[]>

  // ── Drop tagging (whole comic → every page) ──
  dropTagOnComic: (tag: string, comic: ComicListItem) => Promise<void>
}

export function useComicsTagging(options: UseComicsTaggingOptions): UseComicsTaggingReturn {
  const { t } = useI18n()

  // ── State ────────────────────────────────────────────────────────────────────

  const comics = ref<ComicListItem[]>([])
  const comicsLoading = ref(false)
  const comicsError = ref('')
  const selectedComic = ref<ComicDetail | null>(null)
  const comicPages = ref<ComicPage[]>([])
  const currentPageIndex = ref(0)
  const pageTags = ref<Record<string, string[]>>({})
  const viewerShow = ref(false)
  const tagSearch = ref('')
  /** Snapshot of category membership at load time, for tag source resolution. */
  const comicCategories = ref<Array<{ name: string; members: string[] }>>([])
  const saving = ref(false)

  // ── Data loading ─────────────────────────────────────────────────────────────

  async function loadComics(): Promise<void> {
    comicsLoading.value = true
    comicsError.value = ''
    try {
      const resp = await fetch('/api/comics/list')
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      comics.value = (await resp.json()) as ComicListItem[]
      // Snapshot of category membership for page-tag source resolution.
      comicCategories.value = options.categories().map(c => ({ name: c.name, members: c.members }))
    } catch (err) {
      comicsError.value = errorText(err)
    } finally {
      comicsLoading.value = false
    }
  }

  /** POST /api/comics/get {id} → detail with ordered pages. */
  async function fetchComicDetail(comicId: number): Promise<ComicDetail> {
    const resp = await fetch('/api/comics/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: comicId }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    return (await resp.json()) as ComicDetail
  }

  /** GET /api/fileinfo?path= → db_tags parsed into pageTags[path]. */
  async function loadPageTags(filePath: string): Promise<void> {
    try {
      const resp = await fetch(`/api/fileinfo?path=${encodeURIComponent(filePath)}`)
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      const data = (await resp.json()) as FileInfoResponse
      pageTags.value = { ...pageTags.value, [filePath]: parseTags(data.db_tags ?? '') }
    } catch (err) {
      notify(errorText(err), 'error')
      pageTags.value = { ...pageTags.value, [filePath]: [] }
    }
  }

  // ── Page viewer ──────────────────────────────────────────────────────────────

  /** Open the page viewer for a comic and load the first page tags. */
  async function openComic(comic: ComicListItem): Promise<void> {
    try {
      const detail = await fetchComicDetail(comic.id)
      selectedComic.value = detail
      comicPages.value = detail.pages
      currentPageIndex.value = 0
      viewerShow.value = true
      const first = detail.pages[0]
      if (first) await loadPageTags(first.path)
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  /** Tags of the page currently shown in the viewer. */
  const currentPageTags = computed<string[]>(() => {
    const page = comicPages.value[currentPageIndex.value]
    return page ? (pageTags.value[page.path] ?? []) : []
  })

  /** True while the viewer overlay should be rendered (mirrors old inline condition). */
  const viewerVisible = computed<boolean>(() => viewerShow.value && selectedComic.value !== null)

  /** Known tags matching the add-tag search (suggestion list). */
  const filteredSuggestions = computed<TagSuggestion[]>(() => {
    const q = tagSearch.value.trim().toLowerCase()
    if (!q) return []
    return options.categories()
      .flatMap(c => c.members)
      .filter(name => name.toLowerCase().includes(q))
      .slice(0, 12)
      .map(name => ({ name }))
  })

  /**
   * Source for a page tag: 'manual' when the tag already belongs to a category,
   * otherwise '' — no per-tag origin is exposed to the client.
   */
  function resolvePageTagSource(tag: string): string {
    for (const cat of comicCategories.value) {
      if (cat.members.includes(tag)) return 'manual'
    }
    return ''
  }

  /** POST /api/comics/pages/tag {path, tag, source} for the current page. */
  async function tagComicsPage(tag: string, source: string): Promise<void> {
    const page = comicPages.value[currentPageIndex.value]
    if (!page) return
    saving.value = true
    try {
      const resp = await fetch('/api/comics/pages/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: page.path, tag, source }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      await loadPageTags(page.path)
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      saving.value = false
    }
  }

  /** POST /api/comics/pages/untag {path, tag} for the current page. */
  async function untagComicsPage(tag: string): Promise<void> {
    const page = comicPages.value[currentPageIndex.value]
    if (!page) return
    saving.value = true
    try {
      const resp = await fetch('/api/comics/pages/untag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: page.path, tag }),
      })
      if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      await loadPageTags(page.path)
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      saving.value = false
    }
  }

  function closeViewer(): void {
    viewerShow.value = false
    selectedComic.value = null
    comicPages.value = []
    currentPageIndex.value = 0
    pageTags.value = {}
    tagSearch.value = ''
  }

  /** Prev/next page; tags are re-read from the server for the new page. */
  async function navigatePage(direction: -1 | 1): Promise<void> {
    const next = currentPageIndex.value + direction
    if (next < 0 || next >= comicPages.value.length) return
    currentPageIndex.value = next
    const page = comicPages.value[next]
    if (page) await loadPageTags(page.path)
  }

  function addPageTag(tag: string): void {
    const trimmed = tag.trim()
    if (!trimmed) return
    tagSearch.value = ''
    void tagComicsPage(trimmed, resolvePageTagSource(trimmed))
  }

  function removePageTag(tag: string): void {
    void untagComicsPage(tag)
  }

  watch(selectedComic, (comic) => {
    if (!comic) return
    const page = comicPages.value[currentPageIndex.value]
    if (page && pageTags.value[page.path] === undefined) void loadPageTags(page.path)
  })

  // ── Drop tagging (whole comic → every page) ──────────────────────────────────

  /**
   * Tag EVERY page of a comic sequentially (one POST /api/comics/pages/tag
   * request per page). The caller reads the dragged tag off the DragEvent
   * and resets shell drag state first; this is the API half of the drop.
   */
  async function dropTagOnComic(tag: string, comic: ComicListItem): Promise<void> {
    if (!tag) return
    const source = resolvePageTagSource(tag)
    try {
      const detail = await fetchComicDetail(comic.id)
      saving.value = true
      for (const p of detail.pages) {
        const resp = await fetch('/api/comics/pages/tag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: p.path, tag, source }),
        })
        if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
      }
      notify(t('cm.tagfetch.saved'), 'success')
    } catch (err) {
      notify(errorText(err), 'error')
    } finally {
      saving.value = false
    }
  }

  return {
    comics,
    comicsLoading,
    comicsError,
    loadComics,
    selectedComic,
    comicPages,
    currentPageIndex,
    viewerVisible,
    openComic,
    navigatePage,
    closeViewer,
    pageTags,
    currentPageTags,
    saving,
    resolvePageTagSource,
    addPageTag,
    removePageTag,
    tagSearch,
    filteredSuggestions,
    dropTagOnComic,
  }
}
