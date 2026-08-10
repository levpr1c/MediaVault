import { ref, computed, type Ref, type ComputedRef } from 'vue'

// ── Shared Types ───────────────────────────────────────────────

/** Search result from /api/content-mgmt/search */
export interface CsSearchResult {
  id: number | string
  title?: string
  preview_url?: string
  large_file_url?: string
  sample_url?: string
  thumbnail?: string
  file_url?: string
  tags?: string | string[]
  tags_by_category?: Record<string, string[]>
  width?: number | null
  height?: number | null
  author?: string
  avatar_url?: string
  created_at?: string
  url?: string
  mid?: number
  pages?: number
  page_urls?: string[]
  file_previews?: CsFilePreview[]
  file_count?: number
  is_ai_generated?: boolean
  token?: string
  chapters_count?: number
}

/** Result with source tag attached */
export interface CsResultWithSource extends CsSearchResult {
  _source: string
}

/** File preview for gallery-type results */
export interface CsFilePreview {
  type: string
  preview_url?: string
  url?: string
}

/** Lightbox item built from search result */
export interface CsLightboxItem {
  path: string
  _source: string
  name: string
  _displayName: string
  _sourceSite: string
  _sourceUrl: string
  _tagsByCategory: Record<string, string[]>
  width: number | null
  height: number | null
  tags: string
  _gid?: string | number
  _mid?: number | string
  _numPages?: number
  _galleryTitle?: string
  _pageUrls?: string[]
  _pageTypes?: string[]
  _pagePosters?: string[]
  _poster?: string
  _galleryUrl?: string
  _token?: string
  _galleryFetched?: boolean
  _galleryType?: string
  _pageSizes?: Array<{ width?: number; height?: number }>
  _author?: string
  _avatarUrl?: string
  _createdAt?: string
}

/** Plugin source from API */
export interface CsPluginSource {
  id: string
  label?: string
  type?: string
}

/** Download task status */
export interface CsTaskStatus {
  status: 'running' | 'completed' | 'failed'
  result?: { count: number; comics_id?: number }
  message?: string
  progress?: number
  total?: number
}

/** Check manga dir response */
export interface CsMangaCheck {
  error?: string
  exists?: boolean
  dir?: string
}

/** API response from /api/content-mgmt/search */
interface CsSearchResponse {
  results?: Record<string, { results: CsSearchResult[]; total: number }>
  cat_colors?: Record<string, string>
  nhentai_warning?: boolean
  error?: string
}

// ── Constants ──────────────────────────────────────────────────

/** Maps API site keys to short names */
const SITE_MAP: Record<string, string> = {
  rule34: 'r34',
  danbooru: 'dan',
  nhentai: 'nhentai',
  ehentai: 'eh',
  realbooru: 'realbooru',
  gelbooru: 'gelbooru',
  e621: 'e621',
  joyreactor: 'jr',
}

const FETCH_MULTIPLIER = 3
/** Backend booru client uses limit=100 per API page */
const API_PAGE_SIZE = 100

// ── useSearch ──────────────────────────────────────────────────

export function useSearch() {
  // ── Reactive State ─────────────────────────────────────────
  const query = ref<string>('')
  const allResults = ref<CsResultWithSource[]>([])
  const currentPage = ref<number>(1)
  const pageSize = ref<number>(30)
  const hasMore = ref<boolean>(true)
  const loading = ref<boolean>(false)
  const catColors = ref<Record<string, string>>({})
  const nhentaiWarning = ref<boolean>(false)
  const error = ref<string | null>(null)
  const sourceTypes = ref<Record<string, string>>({})
  const selectedSites = ref<Set<string>>(new Set<string>())

  // ── Internal State ─────────────────────────────────────────
  let _ac: AbortController | null = null
  let _pageAc: AbortController | null = null
  let _apiPage = 1
  let _filterAi = false

  // ── Computed ───────────────────────────────────────────────

  const totalPages = computed(() =>
    Math.max(1, Math.ceil(allResults.value.length / pageSize.value)),
  )

  const pageItems = computed(() => {
    const start = (currentPage.value - 1) * pageSize.value
    const end = Math.min(start + pageSize.value, allResults.value.length)
    return allResults.value.slice(start, end)
  })

  // ── Internal Helpers ───────────────────────────────────────

  function notify(msg: string, type: 'info' | 'success' | 'error' | 'warn' = 'info'): void {
    try {
      window.Shared?.notify?.(msg, type)
    } catch {
      console.log(`[${type}] ${msg}`)
    }
  }

  async function fetchPage(
    rawQuery: string,
    sites: string,
    pageNum: number,
    signal: AbortSignal,
    filterAi = false,
  ): Promise<void> {
    if (signal.aborted) return

    try {
      let url =
        `/api/content-mgmt/search?q=${encodeURIComponent(rawQuery)}` +
        `&sites=${encodeURIComponent(sites)}` +
        `&page=${pageNum}` +
        (filterAi ? '&filter_ai=1' : '')

      const res = await fetch(url, { signal, cache: 'no-store' })
      if (signal.aborted) return

      if (!res.ok) {
        const errText = await res.text()
        let errMsg: string
        try {
          errMsg = JSON.parse(errText).error || 'HTTP ' + res.status
        } catch {
          errMsg = errText || 'HTTP ' + res.status
        }
        error.value = errMsg
        return
      }

      const data: CsSearchResponse = await res.json()
      if (signal.aborted) return

      catColors.value = data.cat_colors || {}
      nhentaiWarning.value = data.nhentai_warning || false

      if (data.error) {
        error.value = data.error
        return
      }

      const newItems: CsResultWithSource[] = []
      for (const siteKey in data.results || {}) {
        const siteData = data.results![siteKey]
        const shortName = SITE_MAP[siteKey] || siteKey
        const items = siteData.results || []
        for (const r of items) {
          newItems.push({ ...r, _source: shortName })
        }
      }

      if (!newItems.length) {
        hasMore.value = false
        return
      }

      _apiPage = pageNum

      // Deduplicate by source:id
      const seen = new Set(allResults.value.map((r) => r._source + ':' + r.id))
      const unique = newItems.filter((r) => {
        const key = r._source + ':' + (r.id || '')
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })

      allResults.value = [...allResults.value, ...unique]
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      if (!signal.aborted) {
        error.value = e instanceof Error ? e.message : 'Fetch failed'
      }
    }
  }

  // ── Methods ────────────────────────────────────────────────

  function getActiveSites(): string {
    return Array.from(selectedSites.value).join(',')
  }

  function setSiteTypes(types: Record<string, string>): void {
    sourceTypes.value = types
  }

  function setSelectedSites(sites: string[]): void {
    selectedSites.value = new Set(sites)
  }

  async function search(q: string, filterAi = false): Promise<void> {
    // Abort previous search
    if (_ac) _ac.abort()
    _ac = new AbortController()
    const signal = _ac.signal

    try {
      window.Lb.close()
    } catch {
      // Lightbox might not be open
    }

    // Reset state
    query.value = q
    allResults.value = []
    currentPage.value = 1
    _apiPage = 1
    hasMore.value = true
    loading.value = true
    error.value = null
    nhentaiWarning.value = false
    _filterAi = filterAi

    const sites = getActiveSites()
    if (!sites) {
      loading.value = false
      return
    }

    try {
      // Fetch first page
      await fetchPage(q, sites, 1, signal, filterAi)

      // Auto-fetch more pages until we have enough or no more data
      const fetchTarget = pageSize.value * FETCH_MULTIPLIER
      while (allResults.value.length > 0 && allResults.value.length < fetchTarget) {
        const prevLen = allResults.value.length
        await fetchPage(q, sites, _apiPage + 1, signal, filterAi)
        if (allResults.value.length <= prevLen) break
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      error.value = e instanceof Error ? e.message : 'Search failed'
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  async function goToPage(page: number): Promise<void> {
    if (_pageAc) _pageAc.abort()
    const ac = new AbortController()
    _pageAc = ac
    const signal = ac.signal

    currentPage.value = Math.max(1, Math.min(page, totalPages.value))

    // Fetch more if needed
    const fetchTarget =
      currentPage.value * pageSize.value + (pageSize.value * FETCH_MULTIPLIER) / 2
    if (allResults.value.length < fetchTarget && hasMore.value) {
      const q = query.value
      const sites = getActiveSites()
      if (q && sites) {
        const needed = fetchTarget - allResults.value.length
        const apiPagesNeeded = Math.ceil(needed / API_PAGE_SIZE) + 1
        for (let i = 0; i < apiPagesNeeded; i++) {
          if (
            allResults.value.length >=
            currentPage.value * pageSize.value + pageSize.value * FETCH_MULTIPLIER
          )
            break
          if (signal.aborted) return
          const prevLen = allResults.value.length
          await fetchPage(q, sites, _apiPage + 1, signal, _filterAi)
          if (allResults.value.length <= prevLen) break
        }
      }
    }
  }

  async function loadMore(q: string, sites: string, target: number): Promise<void> {
    const ac = new AbortController()
    const signal = ac.signal
    try {
      while (allResults.value.length < target && hasMore.value) {
        const prevLen = allResults.value.length
        await fetchPage(q, sites, _apiPage + 1, signal, _filterAi)
        if (allResults.value.length <= prevLen) break
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
    }
  }

  function setPageSize(size: number): void {
    pageSize.value = size
    currentPage.value = 1
    const fetchTarget = size * FETCH_MULTIPLIER
    if (allResults.value.length < fetchTarget && hasMore.value) {
      const q = query.value
      const sites = getActiveSites()
      if (q && sites) {
        void loadMore(q, sites, fetchTarget)
      }
    }
  }

  // ── Return ─────────────────────────────────────────────────

  return {
    // Reactive state
    query,
    allResults,
    currentPage,
    pageSize,
    hasMore,
    loading,
    catColors,
    nhentaiWarning,
    error,
    sourceTypes,
    selectedSites,

    // Computed
    totalPages,
    pageItems,

    // Methods
    search,
    goToPage,
    setPageSize,
    getActiveSites,
    setSiteTypes,
    setSelectedSites,
  }
}
