import { ref, computed } from 'vue'

// ── Shared Types ───────────────────────────────────────────────

/** Search result from /api/content-mgmt/search */
export interface CsSearchResult {
  id: number | string
  title?: string
  /** The local library's own rows are named by their file, not by a post id. */
  name?: string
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

/**
 * One source's slice of the search answer.
 *
 * `error` is the typed site failure, not a request failure: the server fans out
 * to every selected site in parallel and a site that refuses to answer still
 * gets its own bucket, carrying `{results: [], total: 0, error: 'unreachable'}`.
 * Tokens come from the site clients (`backends/hentaichan/errors.py` — the
 * `reason` class attribute) and are stable API surface.
 */
interface CsSearchSource {
  results: CsSearchResult[]
  total: number
  error?: string
}

/** API response from /api/content-mgmt/search */
interface CsSearchResponse {
  results?: Record<string, CsSearchSource>
  total?: number
  cat_colors?: Record<string, string>
  nhentai_warning?: boolean
  /** Request-level failure (bad query, whole fan-out broke) — NOT per source. */
  error?: string
}

// ── Constants ──────────────────────────────────────────────────

/** Maps API site keys to short names.
 *
 * The KEY is the `results` key the server answers with, the VALUE is the token
 * every downstream branch switches on (`_source`). Both halves are frozen
 * server-side in `src/sources/registry.py` + `services/content_search_search.py`.
 *
 * `hentaichan` is the one entry where key and value coincide, and that is not an
 * omission: the backend already speaks `hentaichan` on both sides
 * (`content_search_search.py` `site_map` maps BOTH `hentaichan` and the legacy
 * `hentailive` token onto a result bucket literally named `hentaichan`). Without
 * this line a hentaichan row would still arrive — the pill would send the right
 * `sites=` token — but `_source` would fall back to the raw site key via
 * `|| siteKey`, so `SITE_LABELS['hentaichan']` would never be consulted and the
 * card would print the lowercase token instead of «HentaiChan».
 */
const SITE_MAP: Record<string, string> = {
  // NOT a site: the local library (`services/search_v2.LOCAL_LIBRARY_SOURCE`).
  // The server answers it from `files`, which is the only place `video` and
  // `photo` mean anything — they are META tags, not content tags.
  library: 'library',
  rule34: 'r34',
  danbooru: 'dan',
  nhentai: 'nhentai',
  hentaichan: 'hentaichan',
  ehentai: 'eh',
  realbooru: 'realbooru',
  gelbooru: 'gelbooru',
  e621: 'e621',
  yandere: 'yandere',
  joyreactor: 'jr',
}

/** Backend booru client uses `limit=100` per API page, PER SOURCE. */
const API_PAGE_SIZE = 100

/**
 * Hard ceiling on how many API pages a single navigation may fetch.
 *
 * The old code walked API pages sequentially until the flat array covered the
 * target UI page. A jump to page 120 meant ~36 requests of ~1.4 s each — the
 * "endless /api/content-mgmt/search" storm. A jump now fetches at most this
 * many pages, in parallel, and renders only the slice it needs.
 */
const MAX_API_PAGES_PER_NAV = 4

// ── useSearch ──────────────────────────────────────────────────

/**
 * Sparse paging model.
 *
 * The feed is addressed by API page, not by a flat index: one API page yields up
 * to `API_PAGE_SIZE` items per selected source, so UI page X maps to API pages
 * `floor((X-1)*pageSize / perApi) .. floor((X*pageSize-1) / perApi)`.
 *
 * `_blocks` caches each API page as it arrives, which is what makes a far jump
 * cheap: page 300 costs 1–2 requests, not 300. `pageItems` is the slice of the
 * block range currently on screen; `allResults` is only an accumulated
 * deduped bag used for tag/category maps.
 */
export function useSearch() {
  // ── Reactive State ─────────────────────────────────────────
  const query = ref<string>('')
  const currentPage = ref<number>(1)
  const pageSize = ref<number>(30)
  const loading = ref<boolean>(false)
  const catColors = ref<Record<string, string>>({})
  const nhentaiWarning = ref<boolean>(false)
  const error = ref<string | null>(null)
  /**
   * Per-source failures, keyed by the SHORT source token (`_source`, i.e. the
   * value side of `SITE_MAP`), reset at the start of every search.
   *
   * Why this exists: the endpoint answers `{results: {hentaichan: {results: [],
   * total: 0, error: 'unreachable'}}}`, and this hook used to read ONLY the
   * top-level `error`, which the server writes when the whole request fails.
   * A site that refused to answer was therefore indistinguishable from a site
   * with nothing to show — the owner picked HentaiChan, the wall stayed empty,
   * and «поиск не работает» was the honest reading of the screen. The top-level
   * `error` stays the request-level channel; this one is per source.
   */
  const sourceErrors = ref<Record<string, string>>({})
  const sourceTypes = ref<Record<string, string>>({})
  const selectedSites = ref<Set<string>>(new Set<string>())

  /** Items rendered on the current page (only the blocks we actually fetched). */
  const pageItems = ref<CsResultWithSource[]>([])
  /** Everything fetched so far, deduped — for tag/category maps only. */
  const allResults = ref<CsResultWithSource[]>([])
  /** Server-reported total across all selected sources (hypothetical count). */
  const remoteTotal = ref<number>(0)

  // ── Internal State ─────────────────────────────────────────
  /** API page number -> items returned by that page. */
  let _blocks = new Map<number, CsResultWithSource[]>()
  /** Measured items per API page (all sources combined); 100 until page 1 lands. */
  let _perApi = API_PAGE_SIZE
  let _ac: AbortController | null = null
  let _filterAi = false

  // ── Computed ──────────────────────────────────────────────

  const totalPages = computed(() => {
    const loadedPages = Math.max(1, Math.ceil(pageItems.value.length / pageSize.value))
    // Prefer the server's reported total: it gives the real (hypothetical)
    // page count even though only a fraction of the results are downloaded.
    if (remoteTotal.value > 0) {
      return Math.max(loadedPages, Math.ceil(remoteTotal.value / pageSize.value))
    }
    return loadedPages
  })

  // ── Internal Helpers ──────────────────────────────────────

  function getActiveSites(): string {
    return Array.from(selectedSites.value).join(',')
  }

  /**
   * Fetch exactly ONE API page and cache it. Returns false when the page came
   * back empty (feed exhausted at that depth).
   */
  async function fetchBlock(pageNum: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false

    const rawQuery = query.value
    const sites = getActiveSites()
    if (!rawQuery || !sites) return false

    try {
      const url =
        `/api/content-mgmt/search?q=${encodeURIComponent(rawQuery)}` +
        `&sites=${encodeURIComponent(sites)}` +
        `&page=${pageNum}` +
        (_filterAi ? '&filter_ai=1' : '')

      const res = await fetch(url, { signal, cache: 'no-store' })
      if (signal.aborted) return false

      if (!res.ok) {
        const errText = await res.text()
        let errMsg: string
        try {
          errMsg = JSON.parse(errText).error || 'HTTP ' + res.status
        } catch {
          errMsg = errText || 'HTTP ' + res.status
        }
        error.value = errMsg
        return false
      }

      const data: CsSearchResponse = await res.json()
      if (signal.aborted) return false

      catColors.value = data.cat_colors || {}
      nhentaiWarning.value = data.nhentai_warning || false

      if (data.error) {
        error.value = data.error
        return false
      }

      // One API page = one entry per source; flatten and dedupe inside the block.
      const block: CsResultWithSource[] = []
      const seenInBlock = new Set<string>()
      const failures: Record<string, string> = {}
      for (const siteKey in data.results || {}) {
        const siteData = data.results![siteKey]
        const shortName = SITE_MAP[siteKey] || siteKey
        // A failed source is still a bucket with a reason. Collect it before
        // the (empty) result list, so it cannot be mistaken for "no matches".
        if (siteData.error) failures[shortName] = String(siteData.error)
        for (const r of siteData.results || []) {
          const key = shortName + ':' + (r.id ?? '')
          if (seenInBlock.has(key)) continue
          seenInBlock.add(key)
          block.push({ ...r, _source: shortName })
        }
      }
      if (Object.keys(failures).length) {
        // Merged, not replaced: a later API page carries only the buckets it
        // asked for, and an earlier page's failure must survive that page.
        sourceErrors.value = { ...sourceErrors.value, ...failures }
      }

      _blocks.set(pageNum, block)

      if (pageNum === 1) {
        // The server total is what the paginator shows as "hypothetical pages".
        remoteTotal.value = data.total || 0
        // Measure the true yield of one API page (sources differ, some are dry).
        _perApi = Math.max(1, block.length)
      }

      // Accumulate for tag/category maps (dedupe across the whole session).
      if (block.length) {
        const seen = new Set(allResults.value.map((r) => r._source + ':' + r.id))
        const fresh = block.filter((r) => {
          const key = r._source + ':' + (r.id ?? '')
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        if (fresh.length) allResults.value = [...allResults.value, ...fresh]
      }

      return block.length > 0
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return false
      if (!signal.aborted) {
        error.value = e instanceof Error ? e.message : 'Fetch failed'
      }
      return false
    }
  }

  /**
   * Make `page` the visible page, fetching at most `MAX_API_PAGES_PER_NAV`
   * API pages. Cached blocks cost zero requests; the loop stops as soon as a
   * block adds nothing new (feed exhausted or provider repeats itself).
   */
  async function applyPage(page: number, signal: AbortSignal): Promise<void> {
    const size = pageSize.value
    const startIdx = (page - 1) * size
    const per = Math.max(1, _perApi)
    const firstApi = Math.floor(startIdx / per) + 1
    const offset = Math.max(0, startIdx - (firstApi - 1) * per)

    let api = firstApi
    let fetched = 0
    let collected: CsResultWithSource[] = []
    const seen = new Set<string>()

    while (fetched < MAX_API_PAGES_PER_NAV) {
      if (!_blocks.has(api)) {
        const ok = await fetchBlock(api, signal)
        if (signal.aborted) return
        if (!ok && (_blocks.get(api)?.length ?? 0) === 0) {
          // Empty page: the feed is exhausted at this depth.
          break
        }
      }
      fetched++

      const block = _blocks.get(api) || []
      let added = 0
      for (const r of block) {
        const key = r._source + ':' + (r.id ?? '')
        if (seen.has(key)) continue
        seen.add(key)
        collected.push(r)
        added++
      }

      if (collected.length >= offset + size) break
      if (added === 0) break // no new material — stop instead of looping
      if (block.length === 0) break
      api++
    }

    pageItems.value = collected.slice(offset, offset + size)
  }

  // ── Methods ────────────────────────────────────────────────

  function setSiteTypes(types: Record<string, string>): void {
    sourceTypes.value = types
  }

  function setSelectedSites(sites: string[]): void {
    selectedSites.value = new Set(sites)
  }

  async function search(q: string, filterAi = false): Promise<void> {
    if (_ac) _ac.abort()
    _ac = new AbortController()
    const signal = _ac.signal

    try {
      window.Lb.close()
    } catch {
      // Lightbox might not be open
    }

    // Reset state — including the API-page cache.
    query.value = q
    _blocks = new Map<number, CsResultWithSource[]>()
    _perApi = API_PAGE_SIZE
    allResults.value = []
    pageItems.value = []
    currentPage.value = 1
    remoteTotal.value = 0
    loading.value = true
    error.value = null
    // A new run owns its own verdict: stale failure lines must not outlive the
    // search that produced them (a source that answers now simply never
    // re-reports, so clearing here is the whole "errors clear" rule).
    sourceErrors.value = {}
    nhentaiWarning.value = false
    _filterAi = filterAi

    if (!getActiveSites()) {
      loading.value = false
      return
    }

    try {
      await fetchBlock(1, signal)
      if (signal.aborted) return
      // Reuses the cached block — only fetches a second page if page 1 is short.
      await applyPage(1, signal)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      error.value = e instanceof Error ? e.message : 'Search failed'
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  async function goToPage(page: number): Promise<void> {
    if (_ac) _ac.abort()
    _ac = new AbortController()
    const signal = _ac.signal

    const target = Math.max(1, Math.min(Math.trunc(page) || 1, totalPages.value))
    // Switch immediately so the paginator never looks dead while we fetch.
    currentPage.value = target

    if (!query.value || !getActiveSites()) {
      pageItems.value = []
      return
    }

    loading.value = true
    // Drop the previous page only when its replacement is not cached yet, so
    // the visible grid never pretends to be page N while showing page N-1.
    const per = Math.max(1, _perApi)
    const firstApi = Math.floor(((target - 1) * pageSize.value) / per) + 1
    if (!_blocks.has(firstApi)) pageItems.value = []
    try {
      await applyPage(target, signal)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        error.value = e instanceof Error ? e.message : 'Page load failed'
      }
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  function setPageSize(size: number): void {
    pageSize.value = size
  }

  // ── Return ─────────────────────────────────────────────────

  return {
    // Reactive state
    query,
    allResults,
    currentPage,
    pageSize,
    loading,
    catColors,
    nhentaiWarning,
    error,
    sourceErrors,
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
