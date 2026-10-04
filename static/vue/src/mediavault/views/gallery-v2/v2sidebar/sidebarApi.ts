// ── Module-scope fetch + cache (v1 TagSidebar.vue:26-44 shape, own copy) ──
// Same two endpoints, one GET per payload per session, offline -> empty.
//
// Split out of V2Sidebar.vue (was its plain <script> block); the SFC
// re-exports resetV2SidebarCache because the suites import it from there.

export interface CategoryEntry {
  name: string
  color: string
}

export interface CategoriesPayload {
  categories?: CategoryEntry[]
  members?: Record<string, string[]>
  cat_colors?: Record<string, string>
  cat_map?: Record<string, string>
}

export interface PopularTagEntry {
  name: string
  count: number
}

export interface PopularTagsPayload {
  tags?: PopularTagEntry[]
}

let _catsCache: CategoriesPayload | null = null
let _catsInflight: Promise<CategoriesPayload> | null = null
let _tagsCache: PopularTagsPayload | null = null
let _tagsInflight: Promise<PopularTagsPayload> | null = null

/** Drop both module caches (tests / category CRUD invalidation). */
export function resetV2SidebarCache(): void {
  _catsCache = null
  _catsInflight = null
  _tagsCache = null
  _tagsInflight = null
}

export async function loadV2Categories(): Promise<CategoriesPayload> {
  if (_catsCache) return _catsCache
  if (_catsInflight) return _catsInflight
  _catsInflight = (async (): Promise<CategoriesPayload> => {
    try {
      const res = await fetch('/api/categories')
      const data: CategoriesPayload = await res.json().catch(() => ({}))
      _catsCache = data && typeof data === 'object' ? data : {}
      return _catsCache
    } catch {
      // Offline -> empty, view stays alive (v1 contract).
      _catsCache = {}
      return _catsCache
    } finally {
      _catsInflight = null
    }
  })()
  return _catsInflight
}

export async function loadV2PopularTags(): Promise<PopularTagsPayload> {
  if (_tagsCache) return _tagsCache
  if (_tagsInflight) return _tagsInflight
  _tagsInflight = (async (): Promise<PopularTagsPayload> => {
    try {
      const res = await fetch('/api/popular_tags')
      const data: PopularTagsPayload = await res.json().catch(() => ({}))
      _tagsCache = data && typeof data === 'object' ? data : {}
      return _tagsCache
    } catch {
      // Offline -> empty, view stays alive (v1 contract).
      _tagsCache = {}
      return _tagsCache
    } finally {
      _tagsInflight = null
    }
  })()
  return _tagsInflight
}
