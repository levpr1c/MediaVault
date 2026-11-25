import { ref, computed, watch, onBeforeUnmount, type Ref, type ComputedRef } from 'vue'

import { useRouterMaybe } from '@/shared/routerContext'
import { parsePageQuery } from '@/shared/url'

/**
 * useFileFilters — the Files tab's server-backed list (filters, sort, paging).
 *
 * `/api/gallery` answers this tab's entire toolbar: search (`q`), the
 * untagged-only switch (`untagged=true`), sort and pagination are all query
 * params, and `files` / `total` / `pages` come back already scoped. Nothing here
 * slices or filters a server page: the counter and the paginator both read the
 * response's numbers, so they cannot describe a set the grid is not showing.
 *
 * ── `comics_scope=exclude` IS NOT A TOOLBAR SWITCH ──────────────────────────
 * This tab edits the tags of standalone files. Pages inside a comic archive are
 * pages of that archive, and the comics tab already has them — showing them here
 * put 1251 archive pages among the files, and because 1200 of them live under
 * `Downloads/HentaiChan/…` with `source_site` NULL, no local filter could have
 * told them apart. Only the `comic_pages` table can, so the scope is asked of
 * the server on EVERY request and no toolbar state can widen it back.
 */

export interface GalleryFile {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
  mtime: number
  fetched: boolean
}

export type SortMode = 'name' | 'newest' | 'oldest'
export type ThumbSize = 'S' | 'M' | 'L'

export interface PageItem {
  type: 'page' | 'ellipsis'
  value: number
}

interface GalleryResponse {
  files?: GalleryFile[]
  total?: number
  page?: number
  per_page?: number
  pages?: number
}

const SORT_CYCLE: readonly SortMode[] = ['name', 'newest', 'oldest']
const PAGE_SIZE_OPTIONS: readonly number[] = [0, 30, 60, 90]
const THUMB_WIDTHS: Record<ThumbSize, number> = { S: 240, M: 360, L: 480 }

/**
 * The Files tab's comic scope. A constant, not a `ref`: there is no control for
 * it on this screen (see the header block) — the tagfetch screen owns the only
 * «Учитывать комиксы» switch, and it governs lookups, not this grid.
 */
export const FILES_COMICS_SCOPE = 'exclude'

const LS_THUMB_SIZE = 'content_files_thumb_size'
const LS_PAGE_SIZE = 'content_files_page_size'
const LS_SORT = 'content_files_sort'

export interface UseFileFiltersReturn {
  fileSearch: Ref<string>
  noTagsOnly: Ref<boolean>
  sortBy: Ref<SortMode>
  page: Ref<number>
  pageSize: Ref<number>
  thumbSize: Ref<ThumbSize>
  files: Ref<GalleryFile[]>
  total: Ref<number>
  totalPages: Ref<number>
  loading: Ref<boolean>
  loadError: Ref<string>
  thumbWidth: ComputedRef<number>
  pageNumbers: ComputedRef<PageItem[]>
  fetchGallery: () => Promise<void>
  /**
   * Size of the set the «Без тегов» switch would show — requested from
   * `/api/gallery` with the same `untagged` + `comics_scope` the grid uses.
   */
  fetchUntaggedTotal: () => Promise<number>
  goToPage: (n: number) => void
  changeSort: () => void
  changePageSize: () => void
  changeThumbSize: () => void
  loadPrefs: () => void
}

export function useFileFilters(): UseFileFiltersReturn {
  const fileSearch = ref('')
  const noTagsOnly = ref(false)
  const sortBy = ref<SortMode>('name')
  const page = ref(1)
  const pageSize = ref<number>(30)
  const thumbSize = ref<ThumbSize>('M')

  const files = ref<GalleryFile[]>([])
  const total = ref(0)
  const totalPages = ref(1)
  const loading = ref(true)
  const loadError = ref('')

  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  // ── The page is addressable: `?page=N` ────────────────────────────────────
  //
  // The list is server-paginated, so page 7 is a different result set and the
  // reader can legitimately want to come back to it. Without an address, Back
  // from page 7 left `/content-mgmt/tags` for whatever route preceded it — the
  // owner's report. `goToPage` now PUSHES the new page; every other correction
  // (a filter landing the list on page 1, a page size change) REPLACES, because
  // the reader did not ask to navigate and a pushed reset would make Back look
  // like it did nothing.
  //
  // `useRouterMaybe()` answers `null` when the composable is used outside a
  // mounted app (its own unit suite does exactly that), in which case paging
  // behaves exactly as before — no address, no history entry.
  const router = useRouterMaybe()

  function syncPageUrl(mode: 'push' | 'replace'): void {
    if (router === null) return
    const current = router.currentRoute.value.query.page
    const target = page.value > 1 ? String(page.value) : undefined
    if ((current ?? undefined) === target) return
    const query = { ...router.currentRoute.value.query }
    if (target !== undefined) query.page = target
    else delete query.page
    void router[mode]({ query })
  }

  if (router !== null) {
    // The route may already be resolved when this runs (a deep link, or a test
    // that pushes first); then the first fetch already knows its page.
    const initial = parsePageQuery(router.currentRoute.value.query.page)
    if (initial !== null) page.value = initial
    // Back / Forward → the list. This also catches the INITIAL route resolution
    // (START_LOCATION → the real one) when the app mounts before it settles,
    // which is why the read above is only an optimisation and not the contract.
    watch(
      () => router.currentRoute.value.query.page,
      (raw) => {
        const target = parsePageQuery(raw) ?? 1
        if (target === page.value) return
        page.value = target
        void fetchGallery()
      },
    )
  }

  const thumbWidth = computed<number>(() => THUMB_WIDTHS[thumbSize.value])

  const pageNumbers = computed<PageItem[]>(() => {
    const tp = totalPages.value
    const cp = page.value
    const maxVisible = 7
    const result: PageItem[] = []
    let start = 1
    let end = tp
    if (tp > maxVisible) {
      const half = Math.floor(maxVisible / 2)
      if (cp <= half + 1) end = maxVisible
      else if (cp >= tp - half) start = tp - maxVisible + 1
      else { start = cp - half; end = cp + half }
    }
    if (start > 1) {
      result.push({ type: 'page', value: 1 })
      if (start > 2) result.push({ type: 'ellipsis', value: -1 })
    }
    for (let i = start; i <= end; i++) result.push({ type: 'page', value: i })
    if (end < tp) {
      if (end < tp - 1) result.push({ type: 'ellipsis', value: -1 })
      result.push({ type: 'page', value: tp })
    }
    return result
  })

  function loadPrefs(): void {
    const ts = localStorage.getItem(LS_THUMB_SIZE)
    if (ts === 'S' || ts === 'M' || ts === 'L') thumbSize.value = ts
    const rawPage = localStorage.getItem(LS_PAGE_SIZE)
    if (rawPage !== null) {
      const parsed = Number(rawPage)
      if (PAGE_SIZE_OPTIONS.includes(parsed)) pageSize.value = parsed
    }
    const st = localStorage.getItem(LS_SORT)
    if (st === 'name' || st === 'newest' || st === 'oldest') sortBy.value = st
  }

  function persistPrefs(): void {
    localStorage.setItem(LS_THUMB_SIZE, thumbSize.value)
    localStorage.setItem(LS_PAGE_SIZE, String(pageSize.value))
    localStorage.setItem(LS_SORT, sortBy.value)
  }

  watch([thumbSize, pageSize, sortBy], persistPrefs)

  /**
   * The ONE place a `/api/gallery` URL for this tab is assembled. Both the grid
   * and the «Без тегов» badge go through it, so `comics_scope` cannot be dropped
   * from one request while the other keeps it.
   */
  function galleryParams(pageNo: number, perPage: number): URLSearchParams {
    return new URLSearchParams({
      page: String(pageNo),
      per_page: String(perPage),
      folders: 'gallery,downloads',
      sort: sortBy.value,
      comics_scope: FILES_COMICS_SCOPE,
    })
  }

  async function fetchGallery(): Promise<void> {
    loading.value = true
    loadError.value = ''
    try {
      const pp = pageSize.value > 0 ? Math.min(pageSize.value, 200) : 0
      // `untagged=true` narrows the same set; it can never widen it back to
      // the archive pages, because the scope rides on every request.
      const params = galleryParams(page.value, pp)
      const q = fileSearch.value.trim()
      if (q) params.set('q', q)
      if (noTagsOnly.value) params.set('untagged', 'true')

      const resp = await fetch(`/api/gallery?${params}`)
      if (!resp.ok) throw new Error(`Gallery request failed: ${resp.status}`)
      const data = await resp.json() as GalleryResponse
      files.value = data.files ?? []
      total.value = data.total ?? 0
      totalPages.value = data.pages ?? 1
    } catch (err) {
      loadError.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  /**
   * «Без тегов» badge — the size of the set the switch would show.
   *
   * WHY NOT `/api/content-mgmt/files-without-tags`: that endpoint filters
   * nothing. It walks every row and reported 2064 in the live corpus, comic
   * pages included, while clicking the switch returned 325 — a badge that
   * contradicts the list it toggles is worse than no badge. Asking the gallery
   * for `untagged=true` + `comics_scope=exclude` at `per_page=1` makes the
   * number the exact size of the set the click produces, for one row of payload.
   */
  async function fetchUntaggedTotal(): Promise<number> {
    const params = galleryParams(1, 1)
    params.set('untagged', 'true')
    const resp = await fetch(`/api/gallery?${params}`)
    if (!resp.ok) throw new Error(`Gallery request failed: ${resp.status}`)
    const data = await resp.json() as GalleryResponse
    return data.total ?? 0
  }

  function goToPage(n: number): void {
    page.value = Math.min(Math.max(1, n), totalPages.value)
    void fetchGallery()
    syncPageUrl('push')
  }

  function changeSort(): void {
    const idx = SORT_CYCLE.indexOf(sortBy.value)
    sortBy.value = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length]
  }

  function changePageSize(): void {
    const idx = PAGE_SIZE_OPTIONS.indexOf(pageSize.value)
    pageSize.value = PAGE_SIZE_OPTIONS[(idx + 1) % PAGE_SIZE_OPTIONS.length]
    page.value = 1
    void fetchGallery()
    syncPageUrl('replace')
  }

  function changeThumbSize(): void {
    const order: readonly ThumbSize[] = ['S', 'M', 'L']
    thumbSize.value = order[(order.indexOf(thumbSize.value) + 1) % order.length]
  }

  watch([noTagsOnly, sortBy], () => {
    page.value = 1
    void fetchGallery()
    syncPageUrl('replace')
  })

  watch(fileSearch, () => {
    page.value = 1
    syncPageUrl('replace')
    clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => { void fetchGallery() }, 300)
  })

  onBeforeUnmount(() => { clearTimeout(debounceTimer) })

  return {
    fileSearch,
    noTagsOnly,
    sortBy,
    page,
    pageSize,
    thumbSize,
    files,
    total,
    totalPages,
    loading,
    loadError,
    thumbWidth,
    pageNumbers,
    fetchGallery,
    fetchUntaggedTotal,
    goToPage,
    changeSort,
    changePageSize,
    changeThumbSize,
    loadPrefs,
  }
}
