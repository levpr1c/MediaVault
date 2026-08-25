import { ref, computed, watch, onBeforeUnmount, type Ref, type ComputedRef } from 'vue'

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

  async function fetchGallery(): Promise<void> {
    loading.value = true
    loadError.value = ''
    try {
      const pp = pageSize.value > 0 ? Math.min(pageSize.value, 200) : 0
      const params = new URLSearchParams({
        page: String(page.value),
        per_page: String(pp),
        folders: 'gallery,downloads',
        sort: sortBy.value,
      })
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

  function goToPage(n: number): void {
    page.value = Math.min(Math.max(1, n), totalPages.value)
    void fetchGallery()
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
  }

  function changeThumbSize(): void {
    const order: readonly ThumbSize[] = ['S', 'M', 'L']
    thumbSize.value = order[(order.indexOf(thumbSize.value) + 1) % order.length]
  }

  watch([noTagsOnly, sortBy], () => {
    page.value = 1
    void fetchGallery()
  })

  watch(fileSearch, () => {
    page.value = 1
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
    goToPage,
    changeSort,
    changePageSize,
    changeThumbSize,
    loadPrefs,
  }
}
