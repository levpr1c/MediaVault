<script setup lang="ts">
/**
 * TagManagerView — tag management page (Files tab).
 *
 * LEFT   : tag chips grouped by category (color-coded, draggable, searchable);
 *          popular tags not in any category form the "uncategorized" section.
 * RIGHT  : masonry file grid (masonry-wall.vue) — thumbnail cards with video
 *          badge, filename and first 4 tag chips; thumb size S/M/L drives the
 *          masonry column width. Toolbar: file search, sort cycle
 *          (name/newest/oldest), page size cycle (All/30/60/90), thumb size,
 *          "untagged only" filter, Find Originals bridge stub.
 *
 * Drag-and-drop: tag chip → file card → POST /api/tags (add). If the tag is
 * already on the file a warning notification is shown instead.
 * Click a card → lightbox (window.Lb) with tag panel; onSaveTags →
 * POST /api/save_file (source='tag_editor').
 *
 * Layout prefs persist to localStorage: content_files_thumb_size,
 * content_files_page_size, content_files_sort.
 *
 * API: GET /api/categories, GET /api/popular_tags,
 *      GET /api/gallery?per_page=0&folders=gallery,downloads,
 *      GET /api/content-mgmt/files-without-tags,
 *      POST /api/tags, POST /api/save_file.
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import MasonryWall from '../../components/masonry-wall.vue'
import type { LightboxFile } from '../../components/Lightbox.vue'
import { CATEGORY_COLORS, chipBg } from '../components/tagfetch/categoryColors'
import { errorText, esc, hexToRgba, notify, readApiError } from '../utils'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

// ── Types ────────────────────────────────────────────────────────────────────

interface CategoryVm {
  name: string
  color: string
  members: string[]
}

/** Row of GET /api/gallery (see routes/media.py api_gallery). */
interface GalleryFile {
  path: string
  name: string
  tags: string
  type: string
  width: number
  height: number
  mtime: number
  fetched: boolean
}

interface CategoriesResponse {
  categories?: Array<{ name: string; color?: string }>
  members?: Record<string, string[]>
}

interface PopularTagsResponse {
  tags?: Array<{ name: string; count: number }>
}

interface GalleryResponse {
  files?: GalleryFile[]
  total?: number
}

interface FilesWithoutTagsResponse {
  ok?: boolean
  files?: GalleryFile[]
}

type PageItem = { type: 'page' | 'ellipsis'; value: number }

// ── Tab state (synced with ?mode= query param) ───────────────────────────────

const activeTab = ref<'files' | 'comics'>(route.query.mode === 'comics' ? 'comics' : 'files')

// Boolean mirrors for template bindings (v-if narrowing makes direct
// `activeTab === 'comics'` comparisons a TS2367 error inside branches)
const isFiles = computed(() => activeTab.value === 'files')
const isComics = computed(() => activeTab.value === 'comics')

function syncTabFromRoute(): void {
  activeTab.value = route.query.mode === 'comics' ? 'comics' : 'files'
}

watch(() => route.query.mode, syncTabFromRoute)

function setTab(tab: 'files' | 'comics'): void {
  activeTab.value = tab
  const query = { ...route.query }
  if (tab === 'comics') query.mode = 'comics'
  else delete query.mode
  void router.replace({ query })
}

// ── Tags state ───────────────────────────────────────────────────────────────

const categories = ref<CategoryVm[]>([])
const popularTags = ref<string[]>([])
const tagSearch = ref('')
/** tag → category name, built at load time for chip coloring. */
const tagCategoryMap = ref<Record<string, string>>({})

// ── Files state ──────────────────────────────────────────────────────────────

const allFiles = ref<GalleryFile[]>([])
const filteredFiles = ref<GalleryFile[]>([])
const selectedFile = ref<GalleryFile | null>(null)
const fileSearch = ref('')
const noTagsOnly = ref(false)
const noTagsCount = ref(0)
const loading = ref(true)
const loadError = ref('')

// ── Pagination / sort / thumb size ───────────────────────────────────────────

const page = ref(1)
const pageSize = ref<number>(30) // 0 = All; default 30 — «All» рендерил ~2770 карточек и вешал браузер
const pageSizeOptions: readonly number[] = [0, 30, 60, 90]
const sortBy = ref<'name' | 'newest' | 'oldest'>('name')
const thumbSize = ref<'S' | 'M' | 'L'>('M')

const THUMB_WIDTHS = { S: 120, M: 180, L: 240 } as const
const SORT_CYCLE = ['name', 'newest', 'oldest'] as const

// ── Drag state ───────────────────────────────────────────────────────────────

const dragTag = ref('')
const dragCategory = ref('')

// ── Layout prefs (localStorage content_files_*) ──────────────────────────────

const LS_THUMB_SIZE = 'content_files_thumb_size'
const LS_PAGE_SIZE = 'content_files_page_size'
const LS_SORT = 'content_files_sort'

function loadPrefs(): void {
  const ts = localStorage.getItem(LS_THUMB_SIZE)
  if (ts === 'S' || ts === 'M' || ts === 'L') thumbSize.value = ts
  const rawPage = localStorage.getItem(LS_PAGE_SIZE)
  if (rawPage !== null) {
    const parsed = Number(rawPage)
    if (pageSizeOptions.includes(parsed)) pageSize.value = parsed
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

// ── Tag helpers ──────────────────────────────────────────────────────────────

/** "a,b,c" → ['a','b','c'] (trimmed, empty dropped). */
function parseTags(tags: string): string[] {
  return tags.split(',').map(s => s.trim()).filter(Boolean)
}

/** Mirrors backend _has_non_meta_tags (database.py): meta + aspect-ratio tags don't count. */
const META_TAGS = new Set(['sound', 'animated', 'photo', 'video', 'gif'])
const ASPECT_RATIO_RE = /^\d+:\d+$/

function isNonMetaTag(tag: string): boolean {
  return tag !== '' && !META_TAGS.has(tag) && !ASPECT_RATIO_RE.test(tag)
}

/** Color for a tag chip from its category (fallback: general). */
function tagColor(tag: string): string {
  const cat = tagCategoryMap.value[tag]
  return CATEGORY_COLORS[cat] ?? CATEGORY_COLORS.general
}

/** Inline style for a colored chip (text color + translucent bg/border). */
function chipStyle(color: string): Record<string, string> {
  return { color, background: chipBg(color, 0.15), borderColor: chipBg(color, 0.35) }
}

/** Tags grouped by category, filtered by the tag search box. */
const displayTags = computed<CategoryVm[]>(() => {
  const q = tagSearch.value.trim().toLowerCase()
  if (!q) return categories.value
  return categories.value
    .map(c => ({ ...c, members: c.members.filter(m => m.toLowerCase().includes(q)) }))
    .filter(c => c.members.length > 0)
})

// ── File helpers / computed views ────────────────────────────────────────────

const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.avi', '.mkv']

function isVideo(file: GalleryFile): boolean {
  const dot = file.name.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.includes(file.name.slice(dot).toLowerCase())
}

function thumbUrl(file: GalleryFile): string {
  return `/api/thumbnail?path=${encodeURIComponent(file.path)}`
}

/** Thumb load bookkeeping: skeleton pulses until the img fires @load (or @error). */
const loadedThumbs = reactive(new Set<string>())

function markThumbLoaded(path: string): void {
  loadedThumbs.add(path)
}

function isThumbLoaded(path: string): boolean {
  return loadedThumbs.has(path)
}

/** First 4 tags of a file for the card chips row. */
function fileTagChips(file: GalleryFile): string[] {
  return parseTags(file.tags).slice(0, 4)
}

const thumbWidth = computed<number>(() => THUMB_WIDTHS[thumbSize.value])

// ── Filtering / sorting / pagination ─────────────────────────────────────────

function applyFilters(): void {
  let list = allFiles.value
  if (noTagsOnly.value) list = list.filter(f => !f.fetched)
  const q = fileSearch.value.trim().toLowerCase()
  if (q) {
    list = list.filter(
      f => f.name.toLowerCase().includes(q) || f.tags.toLowerCase().includes(q),
    )
  }
  const sorted = [...list]
  if (sortBy.value === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name))
  else if (sortBy.value === 'newest') sorted.sort((a, b) => b.mtime - a.mtime)
  else sorted.sort((a, b) => a.mtime - b.mtime)
  filteredFiles.value = sorted
  // clamp current page into the new range
  const tp = pageSize.value > 0 ? Math.max(1, Math.ceil(sorted.length / pageSize.value)) : 1
  page.value = Math.min(Math.max(1, page.value), tp)
}

watch([noTagsOnly, fileSearch], () => {
  page.value = 1
  applyFilters()
})

const paginatedFiles = computed<GalleryFile[]>(() => {
  if (pageSize.value <= 0) return filteredFiles.value
  const start = (page.value - 1) * pageSize.value
  return filteredFiles.value.slice(start, start + pageSize.value)
})

const totalPages = computed<number>(() => {
  if (pageSize.value <= 0) return 1
  return Math.max(1, Math.ceil(filteredFiles.value.length / pageSize.value))
})

/** Page buttons with ellipsis (max 7 visible), pattern of ContentSearchPagination. */
const pageNumbers = computed<PageItem[]>(() => {
  const tp = totalPages.value
  const cp = page.value
  const maxVisible = 7
  const pages: PageItem[] = []
  let start = 1
  let end = tp
  if (tp > maxVisible) {
    const half = Math.floor(maxVisible / 2)
    if (cp <= half + 1) end = maxVisible
    else if (cp >= tp - half) start = tp - maxVisible + 1
    else { start = cp - half; end = cp + half }
  }
  if (start > 1) {
    pages.push({ type: 'page', value: 1 })
    if (start > 2) pages.push({ type: 'ellipsis', value: -1 })
  }
  for (let i = start; i <= end; i++) pages.push({ type: 'page', value: i })
  if (end < tp) {
    if (end < tp - 1) pages.push({ type: 'ellipsis', value: -1 })
    pages.push({ type: 'page', value: tp })
  }
  return pages
})

function goToPage(n: number): void {
  page.value = Math.min(Math.max(1, n), totalPages.value)
}

// ── Toolbar cycles ───────────────────────────────────────────────────────────

function changeSort(): void {
  const idx = SORT_CYCLE.indexOf(sortBy.value)
  sortBy.value = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length]
  applyFilters()
}

function changeThumbSize(): void {
  const order: Array<'S' | 'M' | 'L'> = ['S', 'M', 'L']
  thumbSize.value = order[(order.indexOf(thumbSize.value) + 1) % order.length]
}

function changePageSize(): void {
  const idx = pageSizeOptions.indexOf(pageSize.value)
  pageSize.value = pageSizeOptions[(idx + 1) % pageSizeOptions.length]
  page.value = 1
  applyFilters()
}

const sortLabel = computed<string>(() => {
  if (sortBy.value === 'newest') return t('cm.tags.sortByNewest')
  if (sortBy.value === 'oldest') return t('cm.tags.sortByOldest')
  return t('cm.tags.sortByName')
})

const pageSizeLabel = computed<string>(() =>
  pageSize.value <= 0 ? t('cm.tags.all') : String(pageSize.value),
)

/** Legacy "Find Originals" toolbar bridge — not available inside the SPA. */
function openFindOriginals(): void {
  notify(t('cm.tags.findOriginalsUnavailable'), 'info')
}

// ── Data loading ─────────────────────────────────────────────────────────────

async function fetchJson<T>(resp: Response, fallback: string): Promise<T> {
  if (!resp.ok) throw new Error(await readApiError(resp, fallback))
  return await resp.json() as T
}

async function loadData(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const [catResp, popResp, galResp, ntResp] = await Promise.all([
      fetch('/api/categories'),
      fetch('/api/popular_tags'),
      fetch('/api/gallery?per_page=0&folders=gallery,downloads'),
      fetch('/api/content-mgmt/files-without-tags'),
    ])
    const catData = await fetchJson<CategoriesResponse>(catResp, t('cm.tagfetch.loadFailed'))
    const popData = await fetchJson<PopularTagsResponse>(popResp, t('cm.tagfetch.loadFailed'))
    const galData = await fetchJson<GalleryResponse>(galResp, t('cm.tagfetch.loadFailed'))
    const ntData = await fetchJson<FilesWithoutTagsResponse>(ntResp, t('cm.tagfetch.loadFailed'))

    categories.value = (catData.categories ?? []).map(c => ({
      name: c.name,
      color: c.color || CATEGORY_COLORS[c.name] || CATEGORY_COLORS.uncategorized,
      members: catData.members?.[c.name] ?? [],
    }))
    tagCategoryMap.value = {}
    for (const cat of categories.value) {
      for (const tag of cat.members) tagCategoryMap.value[tag] = cat.name
    }

    popularTags.value = (popData.tags ?? []).map(entry => entry.name)
    // Popular tags not present in any category → "uncategorized" section
    const known = new Set(categories.value.flatMap(c => c.members))
    const orphans = popularTags.value.filter(name => !known.has(name))
    if (orphans.length > 0) {
      categories.value.push({
        name: 'uncategorized',
        color: CATEGORY_COLORS.uncategorized,
        members: orphans,
      })
    }

    allFiles.value = galData.files ?? []
    noTagsCount.value = (ntData.files ?? []).length
    applyFilters()
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

// ── Drag-and-drop tagging ────────────────────────────────────────────────────

function onDragStart(event: DragEvent, tag: string, category: string): void {
  dragTag.value = tag
  dragCategory.value = category
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', tag)
    event.dataTransfer.effectAllowed = 'copy'
  }
}

/**
 * Drop a tag on a file card → POST /api/tags {path, tags:[tag], action:'add'}
 * (contract of routes/tags.py api_tags). If the tag is already on the file,
 * show a warning instead of duplicating.
 */
async function onDrop(event: DragEvent, filePath: string): Promise<void> {
  event.preventDefault()
  const tag = (event.dataTransfer?.getData('text/plain') || dragTag.value).trim()
  dragTag.value = ''
  dragCategory.value = ''
  if (!tag) return
  const file = allFiles.value.find(f => f.path === filePath)
  const currentTags = parseTags(file?.tags ?? '')
  if (currentTags.includes(tag)) {
    notify(`${tag} already exists`, 'warning')
    return
  }
  try {
    const resp = await fetch('/api/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, tags: [tag], action: 'add' }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    if (file) {
      file.tags = currentTags.length > 0 ? `${file.tags},${tag}` : tag
      if (isNonMetaTag(tag) && !file.fetched) {
        file.fetched = true
        noTagsCount.value = Math.max(0, noTagsCount.value - 1)
      }
    }
    notify(t('cm.tagfetch.saved'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

function onDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

// ── Save / lightbox ──────────────────────────────────────────────────────────

/** POST /api/save_file with source='tag_editor' → backend saves the tags string. */
async function saveFile(path: string, tags: string): Promise<{ ok?: boolean }> {
  const resp = await fetch('/api/save_file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, tags, source: 'tag_editor' }),
  })
  if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
  const data = await resp.json() as { ok?: boolean; tags?: string }
  const file = allFiles.value.find(f => f.path === path)
  if (file) {
    if (typeof data.tags === 'string') file.tags = data.tags
    file.fetched = parseTags(file.tags).some(isNonMetaTag)
  }
  return data
}

/** Open the lightbox singleton on this file's page with the tag panel enabled. */
function openLightbox(file: GalleryFile): void {
  selectedFile.value = file
  const data: LightboxFile[] = paginatedFiles.value.map(f => ({
    path: f.path,
    name: f.name,
    tags: f.tags,
    width: f.width,
    height: f.height,
  }))
  const idx = Math.max(0, data.findIndex(d => d.path === file.path))
  try {
    window.Lb?.open(idx, data, {
      tagPanel: true,
      mediaUrlFn: (p: string) => `/api/media?path=${encodeURIComponent(p)}`,
      nameFn: f => f.name ?? '',
      onSaveTags: async (path, tags) => {
        try {
          return await saveFile(path, tags)
        } catch (err) {
          notify(errorText(err), 'error')
          return {}
        }
      },
    })
  } catch {
    // lightbox not available on this page
  }
}

// ── Bootstrap ────────────────────────────────────────────────────────────────

onMounted(() => {
  loadPrefs()
  void loadData()
  if (activeTab.value === 'comics') void loadComics()
})

// ── Comics tab ───────────────────────────────────────────────────────────────
// Masonry grid of comics (GET /api/comics/list) + per-page tag viewer.
// Dragging a tag chip onto a comic card tags EVERY page sequentially via
// POST /api/comics/pages/tag. Backend contract is path-based
// ({path, tag, source} / {path, tag}) — see src/app/routes/comics.py.

/** Row of GET /api/comics/list. */
interface ComicListItem {
  id: number
  title: string
  cover: string | null
  source: string
  page_count: number
}

/** Page row of POST /api/comics/get. */
interface ComicPage {
  page_number: number
  path: string
}

/** Response of POST /api/comics/get. */
interface ComicDetail {
  id: number
  title: string
  cover: string | null
  pages: ComicPage[]
}

/** Subset of GET /api/fileinfo used here. */
interface FileInfoResponse {
  db_tags?: string
}

const comics = ref<ComicListItem[]>([])
const comicsLoading = ref(false)
const comicsError = ref('')
const selectedComic = ref<ComicDetail | null>(null)
const comicPages = ref<ComicPage[]>([])
const currentPageIndex = ref(0)
const pageTags = ref<Record<string, string[]>>({})
const comicPageViewerShow = ref(false)
const comicPageTagSearch = ref('')
const dragComicsTag = ref('')
const dragComicsCategory = ref('')
const comicCategories = ref<Array<{ name: string; members: string[] }>>([])
const comicsSaving = ref(false)

/** Thumbnail URL for a cover or page path ('' when missing). */
function comicThumb(path: string | null | undefined): string {
  if (!path) return ''
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

// Source badge colors fixed by spec: R34=#4488ff, Dan=#44cc44, NH=#ff8800.
type ComicsSourceKind = 'r34' | 'dan' | 'nh'

const COMICS_SOURCE_COLORS: Record<ComicsSourceKind, string> = {
  r34: '#4488ff',
  dan: '#44cc44',
  nh: '#ff8800',
}

/** Badge color for a comic source; '' hides the badge. */
function comicSourceColor(source: string): string {
  const s = source.trim().toLowerCase()
  if (s === 'r34' || s === 'rule34') return COMICS_SOURCE_COLORS.r34
  if (s === 'dan' || s === 'danbooru') return COMICS_SOURCE_COLORS.dan
  if (s === 'nh' || s === 'nhentai') return COMICS_SOURCE_COLORS.nh
  return ''
}

async function loadComics(): Promise<void> {
  comicsLoading.value = true
  comicsError.value = ''
  try {
    const resp = await fetch('/api/comics/list')
    if (!resp.ok) throw new Error(await readApiError(resp, t('cm.tagfetch.loadFailed')))
    comics.value = (await resp.json()) as ComicListItem[]
    // Snapshot of category membership for page-tag source resolution.
    comicCategories.value = categories.value.map(c => ({ name: c.name, members: c.members }))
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

/** Open the page viewer for a comic and load the first page tags. */
async function loadComicPages(comic: ComicListItem): Promise<void> {
  try {
    const detail = await fetchComicDetail(comic.id)
    selectedComic.value = detail
    comicPages.value = detail.pages
    currentPageIndex.value = 0
    comicPageViewerShow.value = true
    const first = detail.pages[0]
    if (first) await loadPageTags(first.path)
  } catch (err) {
    notify(errorText(err), 'error')
  }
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

/** Tags of the page currently shown in the viewer. */
const currentPageTags = computed<string[]>(() => {
  const page = comicPages.value[currentPageIndex.value]
  return page ? (pageTags.value[page.path] ?? []) : []
})

/** Known tags matching the add-tag search (suggestion list). */
const filteredComicsTags = computed<Array<{ name: string }>>(() => {
  const q = comicPageTagSearch.value.trim().toLowerCase()
  if (!q) return []
  return categories.value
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
  comicsSaving.value = true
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
    comicsSaving.value = false
  }
}

/** POST /api/comics/pages/untag {path, tag} for the current page. */
async function untagComicsPage(tag: string): Promise<void> {
  const page = comicPages.value[currentPageIndex.value]
  if (!page) return
  comicsSaving.value = true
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
    comicsSaving.value = false
  }
}

function onComicsDragStart(event: DragEvent, tag: string, category: string): void {
  dragComicsTag.value = tag
  dragComicsCategory.value = category
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', tag)
    event.dataTransfer.effectAllowed = 'copy'
  }
}

function onComicsDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

/**
 * Drop a tag on a comic card → fetch its pages, then tag every page
 * sequentially (one POST /api/comics/pages/tag request per page).
 */
async function onComicsDrop(event: DragEvent, comic: ComicListItem): Promise<void> {
  event.preventDefault()
  const tag = (event.dataTransfer?.getData('text/plain') || dragComicsTag.value).trim()
  dragComicsTag.value = ''
  dragComicsCategory.value = ''
  if (!tag) return
  const source = resolvePageTagSource(tag)
  try {
    const detail = await fetchComicDetail(comic.id)
    comicsSaving.value = true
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
    comicsSaving.value = false
  }
}

function closeComicViewer(): void {
  comicPageViewerShow.value = false
  selectedComic.value = null
  comicPages.value = []
  currentPageIndex.value = 0
  pageTags.value = {}
  comicPageTagSearch.value = ''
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
  comicPageTagSearch.value = ''
  void tagComicsPage(trimmed, resolvePageTagSource(trimmed))
}

function removePageTag(tag: string): void {
  void untagComicsPage(tag)
}

watch(activeTab, (tab) => {
  if (tab === 'comics' && !comicsLoading.value && comics.value.length === 0) void loadComics()
})

watch(selectedComic, (comic) => {
  if (!comic) return
  const page = comicPages.value[currentPageIndex.value]
  if (page && pageTags.value[page.path] === undefined) void loadPageTags(page.path)
})
</script>

<template>
  <div class="tm-page">
    <!-- ═══ FILES TAB: tags sidebar + masonry grid ═══ -->
    <div v-if="activeTab === 'files'" class="tm-layout">
      <!-- ── LEFT PANEL: tag categories sidebar ── -->
      <aside class="tm-tags-panel">
        <!-- Tag search box -->
        <div class="tm-search tm-search--panel">
          <svg
            class="tm-search-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
          <input
            v-model="tagSearch"
            type="search"
            class="tm-search-input"
            :placeholder="t('cm.tags.searchTags')"
          >
        </div>

        <!-- Scrollable categories list -->
        <div class="tm-tags-scroll">
          <div v-if="displayTags.length === 0" class="tm-panel-empty">
            {{ t('cm.tags.noTags') }}
          </div>

          <section v-for="cat in displayTags" :key="cat.name" class="tm-cat">
            <header class="tm-cat-head">
              <span class="tm-dot" :style="{ background: cat.color }" aria-hidden="true"></span>
              <span class="tm-cat-name">{{ cat.name === 'uncategorized' ? t('cm.tags.uncategorized') : cat.name }}</span>
              <span class="tm-cat-count">{{ cat.members.length }}</span>
            </header>

            <div class="tm-chip-wrap">
              <button
                v-for="tag in cat.members"
                :key="tag"
                type="button"
                class="tm-chip"
                :style="chipStyle(cat.color)"
                draggable="true"
                :title="tag"
                @dragstart="onDragStart($event, tag, cat.name)"
              >
                {{ tag }}
              </button>
            </div>
          </section>
        </div>
      </aside>

      <!-- ── RIGHT PANEL: file grid ── -->
      <div class="tm-files-panel">
        <!-- Toolbar: tab switch / search / sort / thumb size / page size / untagged / originals -->
        <div class="tm-toolbar">
          <!-- M3 segmented switch: Files / Comics (slides into toolbar row) -->
          <div class="tm-tabs" role="tablist">
            <span
              class="tm-tab-thumb"
              :class="{ 'tm-tab-thumb--comics': isComics }"
              aria-hidden="true"
            ></span>
            <button
              type="button"
              role="tab"
              class="tm-tab"
              :class="{ 'tm-tab--active': isFiles }"
              :aria-selected="isFiles"
              @click="setTab('files')"
            >
              {{ t('cm.tags.files') }}
            </button>
            <button
              type="button"
              role="tab"
              class="tm-tab"
              :class="{ 'tm-tab--active': isComics }"
              :aria-selected="isComics"
              @click="setTab('comics')"
            >
              {{ t('cm.tags.comics') }}
            </button>
          </div>

          <div class="tm-search tm-search--file">
            <svg
              class="tm-search-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="16.5" y1="16.5" x2="21" y2="21" />
            </svg>
            <input
              v-model="fileSearch"
              type="search"
              class="tm-search-input"
              :placeholder="t('cm.tags.searchFiles')"
            >
          </div>

          <button
            type="button"
            class="tm-tool-btn"
            :title="t('cm.tags.sort')"
            @click="changeSort"
          >
            {{ sortLabel }}
          </button>

          <button
            type="button"
            class="tm-tool-btn tm-tool-btn--narrow"
            title="S / M / L"
            @click="changeThumbSize"
          >
            {{ thumbWidth }}px
          </button>

          <button
            type="button"
            class="tm-tool-btn tm-tool-btn--narrow"
            :title="t('cm.tags.all')"
            @click="changePageSize"
          >
            {{ pageSizeLabel }}
          </button>

          <label class="tm-toggle">
            <input v-model="noTagsOnly" type="checkbox" class="tm-toggle-box">
            <span class="tm-toggle-label">{{ t('cm.tags.filesWithoutTags') }}</span>
            <span class="tm-count">{{ noTagsCount }}</span>
          </label>

          <button
            type="button"
            class="tm-tool-btn"
            :title="t('cm.tags.findOriginals')"
            @click="openFindOriginals"
          >
            {{ t('cm.tags.findOriginals') }}
          </button>
        </div>

        <!-- Grid states -->
        <div v-if="loadError" class="tm-state tm-state--error">{{ loadError }}</div>
        <div v-else-if="loading" class="tm-state">{{ t('cm.common.loading') }}</div>
        <div v-else-if="filteredFiles.length === 0" class="tm-state">{{ t('cm.tags.mediaDirEmpty') }}</div>

        <!-- Masonry grid -->
        <div v-else class="tm-wall-wrap">
          <MasonryWall :items="paginatedFiles" :column-width="thumbWidth" :gap="12">
            <template #default="{ item }">
              <article
                class="tm-card"
                @click="openLightbox(item)"
                @dragover.prevent="onDragOver"
                @drop="onDrop($event, item.path)"
              >
                <div class="tm-thumb">
                  <div v-show="!isThumbLoaded(item.path)" class="tm-thumb-skeleton"></div>
                  <img
                    :src="thumbUrl(item)"
                    :alt="item.name"
                    class="tm-thumb-img"
                    :class="{ 'tm-thumb-img--loaded': isThumbLoaded(item.path) }"
                    loading="lazy"
                    draggable="false"
                    @load="markThumbLoaded(item.path)"
                    @error="markThumbLoaded(item.path)"
                  >
                  <span v-if="isVideo(item)" class="tm-video-badge">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5,3 19,12 5,21" />
                    </svg>
                  </span>
                </div>

                <div class="tm-card-info">
                  <div class="tm-card-name" :title="item.name">{{ item.name }}</div>

                  <div v-if="fileTagChips(item).length > 0" class="tm-card-chips">
                    <span
                      v-for="tag in fileTagChips(item)"
                      :key="tag"
                      class="tm-chip tm-chip--static"
                      :style="chipStyle(tagColor(tag))"
                    >
                      {{ tag }}
                    </span>
                  </div>
                  <div v-else class="tm-card-notags">{{ t('cm.tags.noPageTags') }}</div>
                </div>
              </article>
            </template>
          </MasonryWall>
        </div>

        <!-- Pagination -->
        <nav
          v-if="!loading && !loadError && filteredFiles.length > 0 && pageSize > 0"
          class="tm-pagination"
          :aria-label="t('cm.tags.page')"
        >
          <button
            type="button"
            class="tm-page-btn"
            :disabled="page <= 1"
            @click="goToPage(page - 1)"
          >
            {{ t('cm.tags.prevPage') }}
          </button>

          <template v-for="(p, idx) in pageNumbers" :key="idx">
            <span v-if="p.type === 'ellipsis'" class="tm-page-ellipsis">…</span>
            <button
              v-else
              type="button"
              class="tm-page-btn"
              :class="{ 'tm-page-btn--active': p.value === page }"
              @click="goToPage(p.value)"
            >
              {{ p.value }}
            </button>
          </template>

          <button
            type="button"
            class="tm-page-btn"
            :disabled="page >= totalPages"
            @click="goToPage(page + 1)"
          >
            {{ t('cm.tags.nextPage') }}
          </button>
        </nav>
      </div>
    </div>

    <!-- ═══ COMICS TAB: tags sidebar + masonry grid + page viewer ═══ -->
    <div v-else-if="activeTab === 'comics'" class="tm-comics">
      <!-- ── Switch row (same segmented control as files toolbar) ── -->
      <div class="tm-comics-toolbar">
        <div class="tm-tabs" role="tablist">
          <span
            class="tm-tab-thumb"
            :class="{ 'tm-tab-thumb--comics': isComics }"
            aria-hidden="true"
          ></span>
          <button
            type="button"
            role="tab"
            class="tm-tab"
            :class="{ 'tm-tab--active': isFiles }"
            :aria-selected="isFiles"
            @click="setTab('files')"
          >
            {{ t('cm.tags.files') }}
          </button>
          <button
            type="button"
            role="tab"
            class="tm-tab"
            :class="{ 'tm-tab--active': isComics }"
            :aria-selected="isComics"
            @click="setTab('comics')"
          >
            {{ t('cm.tags.comics') }}
          </button>
        </div>
      </div>

      <div class="tm-comics-body">
        <!-- ── LEFT PANEL: draggable tag chips ── -->
        <aside class="tm-tags-panel">
        <div class="tm-search tm-search--panel">
          <svg
            class="tm-search-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
          <input
            v-model="tagSearch"
            type="search"
            class="tm-search-input"
            :placeholder="t('cm.tags.searchTags')"
          >
        </div>

        <div class="tm-tags-scroll">
          <div v-if="displayTags.length === 0" class="tm-panel-empty">
            {{ t('cm.tags.noTags') }}
          </div>

          <section v-for="cat in displayTags" :key="cat.name" class="tm-cat">
            <header class="tm-cat-head">
              <span class="tm-dot" :style="{ background: cat.color }" aria-hidden="true"></span>
              <span class="tm-cat-name">{{ cat.name === 'uncategorized' ? t('cm.tags.uncategorized') : cat.name }}</span>
              <span class="tm-cat-count">{{ cat.members.length }}</span>
            </header>

            <div class="tm-chip-wrap">
              <button
                v-for="tag in cat.members"
                :key="tag"
                type="button"
                class="tm-chip"
                :style="chipStyle(cat.color)"
                draggable="true"
                :title="tag"
                @dragstart="onComicsDragStart($event, tag, cat.name)"
              >
                {{ tag }}
              </button>
            </div>
          </section>
        </div>
      </aside>

      <!-- ── RIGHT PANEL: comics masonry grid (drop target) ── -->
      <div class="tm-comics-panel">
        <div v-if="comicsError" class="tm-state tm-state--error">{{ comicsError }}</div>
        <div v-else-if="comicsLoading" class="tm-state">{{ t('cm.common.loading') }}</div>
        <div v-else-if="comics.length === 0" class="tm-state">{{ t('cm.tags.comicsEmpty') }}</div>

        <div v-else class="tm-wall-wrap">
          <MasonryWall :items="comics" :column-width="230" :gap="12" :key-mapper="(item) => item.id">
            <template #default="{ item: comic }">
              <div
                class="tm-comic-card"
                role="button"
                tabindex="0"
                :aria-label="comic.title"
                @click="loadComicPages(comic)"
                @keydown.enter.prevent="loadComicPages(comic)"
                @dragover.prevent="onComicsDragOver"
                @drop="onComicsDrop($event, comic)"
              >
                <div class="tm-comic-cover">
                  <img
                    v-if="comicThumb(comic.cover)"
                    :src="comicThumb(comic.cover)"
                    :alt="comic.title"
                    class="tm-comic-cover-img"
                    loading="lazy"
                    draggable="false"
                  >
                  <div v-else class="tm-comic-cover-fallback"></div>
                  <span
                    v-if="comic.source && comicSourceColor(comic.source)"
                    class="tm-comic-source"
                    :style="{ background: comicSourceColor(comic.source) }"
                  >
                    {{ comic.source }}
                  </span>
                </div>

                <div class="tm-comic-info">
                  <div class="tm-comic-title" :title="comic.title">{{ comic.title }}</div>
                  <div class="tm-comic-meta">
                    <span>{{ comic.page_count }} {{ t('cm.tags.page') }}</span>
                  </div>
                </div>
              </div>
            </template>
          </MasonryWall>
        </div>
      </div>
      </div><!-- /.tm-comics-body -->

      <!-- ── Page viewer overlay: page image + tag panel ── -->
      <Teleport to="body">
        <div
          v-if="comicPageViewerShow && selectedComic"
          class="tm-page-viewer-overlay"
          @click.self="closeComicViewer"
        >
          <div class="tm-page-viewer">
            <div class="tm-page-viewer-main">
              <button
                type="button"
                class="tm-page-nav"
                :disabled="currentPageIndex <= 0"
                :aria-label="t('cm.tags.prevPage')"
                @click="navigatePage(-1)"
              >
                {{ t('cm.tags.prevPage') }}
              </button>
              <img
                v-if="comicPages[currentPageIndex]"
                :src="comicThumb(comicPages[currentPageIndex].path)"
                class="tm-page-image"
                :alt="selectedComic.title"
              >
              <button
                type="button"
                class="tm-page-nav"
                :disabled="currentPageIndex >= comicPages.length - 1"
                :aria-label="t('cm.tags.nextPage')"
                @click="navigatePage(1)"
              >
                {{ t('cm.tags.nextPage') }}
              </button>
            </div>

            <div class="tm-page-tag-panel">
              <div class="tm-page-tag-header">
                <span class="tm-page-tag-title">
                  {{ t('cm.tags.pageTags') }} ({{ currentPageIndex + 1 }}/{{ comicPages.length }})
                </span>
                <span v-if="comicsSaving" class="tm-page-saving">{{ t('cm.common.saving') }}</span>
                <button
                  type="button"
                  class="tm-page-close"
                  :aria-label="t('cm.tags.close')"
                  @click="closeComicViewer"
                >
                  ✕
                </button>
              </div>

              <div class="tm-page-tag-list">
                <span
                  v-for="tag in currentPageTags"
                  :key="tag"
                  class="tm-chip tm-chip--static tm-page-tag-chip"
                  :style="chipStyle(tagColor(tag))"
                >
                  {{ tag }}
                  <button
                    type="button"
                    class="tm-page-tag-remove"
                    :aria-label="t('cm.tags.removeTag')"
                    @click="removePageTag(tag)"
                  >
                    ✕
                  </button>
                </span>
                <span v-if="currentPageTags.length === 0" class="tm-page-notags">
                  {{ t('cm.tags.noPageTags') }}
                </span>
              </div>

              <div class="tm-page-tag-add">
                <input
                  v-model="comicPageTagSearch"
                  type="search"
                  class="tm-page-tag-input"
                  :placeholder="t('cm.tags.searchTags')"
                >
                <div v-if="comicPageTagSearch && filteredComicsTags.length > 0" class="tm-page-tag-suggestions">
                  <button
                    v-for="tag in filteredComicsTags"
                    :key="tag.name"
                    type="button"
                    class="tm-page-tag-suggestion"
                    :style="chipStyle(tagColor(tag.name))"
                    @click="addPageTag(tag.name)"
                  >
                    {{ tag.name }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
/* ═══ Page shell ═══ */
.tm-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
  min-height: 0;
  padding: 16px 20px;
}

/* ═══ Tab switcher (M3 segmented, lives inside .tm-toolbar) ═══ */
.tm-tabs {
  position: relative;
  display: inline-flex;
  width: 250px; /* matches .tm-tags-panel width */
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
  flex-shrink: 0;
}

/* Sliding active-segment thumb: translateX(100%) moves it onto segment 2 */
.tm-tab-thumb {
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 4px;
  width: calc(50% - 4px);
  border-radius: calc(var(--radius) - 2px);
  background: var(--accent);
  transform: translateX(0);
  transition: transform var(--transition);
}

.tm-tab-thumb--comics {
  transform: translateX(100%);
}

@media (prefers-reduced-motion: reduce) {
  .tm-tab-thumb {
    transition: none;
  }
}

.tm-tab {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  padding: 6px 12px;
  border: none;
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition);
}

.tm-tab:hover:not(.tm-tab--active) {
  color: var(--text);
}

.tm-tab--active,
.tm-tab--active:hover {
  color: #fff;
}

.tm-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* ═══ Two-panel layout ═══ */
.tm-layout {
  display: flex;
  flex: 1;
  gap: 14px;
  min-height: 0;
}

/* ═══ LEFT PANEL: tags sidebar ═══ */
.tm-tags-panel {
  display: flex;
  flex-direction: column;
  width: 250px;
  min-width: 250px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
}

/* ── Search boxes (shared) ── */
.tm-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.tm-search--file {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  flex: 1;
  min-width: 160px;
}

.tm-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.tm-search-icon {
  width: 15px;
  height: 15px;
  color: var(--text2);
  flex-shrink: 0;
}

.tm-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.tm-search-input::placeholder {
  color: var(--text2);
}

/* ── Scrollable categories list ── */
.tm-tags-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 10px 12px 14px;
}

.tm-panel-empty {
  padding: 20px 4px;
  color: var(--text2);
  font-size: 13px;
}

.tm-cat {
  margin-bottom: 14px;
}

.tm-cat:last-child {
  margin-bottom: 0;
}

.tm-cat-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 7px;
}

.tm-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}

.tm-cat-name {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--text2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-cat-count {
  margin-left: auto;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  line-height: 17px;
  flex-shrink: 0;
}

/* ── Draggable tag chips ── */
.tm-chip-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tm-chip {
  max-width: 100%;
  padding: 2px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: grab;
  transition: filter var(--transition), transform var(--transition);
}

.tm-chip:hover {
  filter: brightness(1.25);
}

.tm-chip:active {
  cursor: grabbing;
  transform: scale(0.96);
}

.tm-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Static (read-only) chips on file cards */
.tm-chip--static {
  cursor: default;
  font-size: 11px;
}

.tm-chip--static:hover {
  filter: none;
}

/* ═══ RIGHT PANEL: files ═══ */
.tm-files-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}

/* ── Toolbar ── */
.tm-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.tm-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.tm-tool-btn:hover {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.tm-tool-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-tool-btn--narrow {
  min-width: 64px;
  justify-content: center;
}

/* ── Untagged-only toggle ── */
.tm-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: pointer;
  user-select: none;
  transition: background var(--transition), border-color var(--transition);
}

.tm-toggle:hover {
  background: var(--surface2);
  border-color: var(--border-light);
}

.tm-toggle:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-toggle-box {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
}

.tm-toggle-label {
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: color var(--transition);
}

.tm-toggle:hover .tm-toggle-label {
  color: var(--text);
}

.tm-count {
  padding: 0 7px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  line-height: 17px;
}

/* ── Grid states ── */
.tm-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text2);
  font-size: 14px;
}

.tm-state--error {
  border-color: var(--danger);
  color: var(--danger);
}

/* ── Masonry wall wrapper ── */
.tm-wall-wrap {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px;
}

/* ── File card ── */
.tm-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--transition), box-shadow var(--transition), transform var(--transition);
}

.tm-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 14px var(--shadow);
  transform: translateY(-1px);
}

.tm-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Photo-first thumb (recipe: ContentSearchCard .cs-card-thumb) — natural aspect,
   masonry absorbs varying card heights. Skeleton pulses underneath until @load. */
.tm-thumb {
  position: relative;
  width: 100%;
  min-height: 120px;
  background: var(--surface2);
  overflow: hidden;
}

.tm-thumb-skeleton {
  position: absolute;
  inset: 0;
  background: var(--surface3);
  animation: tm-thumb-pulse 1.6s ease-in-out infinite;
}

.tm-thumb-img {
  display: block;
  width: 100%;
  height: auto;
  opacity: 0;
  transition: opacity 0.3s ease;
}

.tm-thumb-img--loaded {
  opacity: 1;
}

@keyframes tm-thumb-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tm-thumb-skeleton {
    animation: none;
  }
}

.tm-video-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}

.tm-card-info {
  padding: 8px 10px 10px;
}

.tm-card-name {
  margin-bottom: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-card-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.tm-card-notags {
  color: var(--text2);
  font-size: 11px;
  font-style: italic;
}

/* ═══ Pagination ═══ */
.tm-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 5px;
  flex-shrink: 0;
  padding-top: 2px;
}

.tm-page-btn {
  min-width: 30px;
  padding: 5px 9px;
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.tm-page-btn:hover:not(:disabled):not(.tm-page-btn--active) {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.tm-page-btn--active,
.tm-page-btn--active:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.tm-page-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.tm-page-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-page-ellipsis {
  padding: 0 3px;
  color: var(--text2);
  font-size: 12px;
  user-select: none;
}

/* ═══ COMICS TAB ═══ */
.tm-comics {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
}

/* Switch row above the comics panels (mirrors files-toolbar placement) */
.tm-comics-toolbar {
  display: flex;
  flex-shrink: 0;
}

/* Panels row below the switch */
.tm-comics-body {
  display: flex;
  flex: 1;
  gap: 14px;
  min-height: 0;
}

/* Right panel: grid states + scrollable masonry wall */
.tm-comics-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}

/* ── Comic card ── */
.tm-comic-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--transition), box-shadow var(--transition), transform var(--transition);
}

.tm-comic-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 14px var(--shadow);
  transform: translateY(-1px);
}

.tm-comic-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-comic-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  background: var(--surface2);
  overflow: hidden;
}

.tm-comic-cover-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tm-comic-cover-fallback {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(240px 160px at 50% 30%, var(--accent-glow), transparent 70%),
    var(--surface2);
}

/* Source badge (top-left corner) */
.tm-comic-source {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.tm-comic-info {
  padding: 8px 10px 10px;
}

.tm-comic-title {
  margin-bottom: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-comic-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
}

/* ── Page viewer overlay ── */
.tm-page-viewer-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
  backdrop-filter: blur(4px);
}

.tm-page-viewer {
  display: flex;
  width: min(1200px, 96vw);
  height: min(860px, 92vh);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
}

.tm-page-viewer-main {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 12px;
}

.tm-page-nav {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 48px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text2);
  font-family: inherit;
  font-size: 16px;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.tm-page-nav:hover:not(:disabled) {
  background: var(--surface2);
  color: var(--text);
}

.tm-page-nav:disabled {
  opacity: 0.35;
  cursor: default;
}

.tm-page-nav:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-page-image {
  flex: 1;
  min-width: 0;
  max-height: 100%;
  object-fit: contain;
}

/* ── Page tag panel ── */
.tm-page-tag-panel {
  display: flex;
  flex-direction: column;
  width: 280px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  background: var(--surface);
}

.tm-page-tag-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text);
  font-size: 13px;
  font-weight: 700;
}

.tm-page-tag-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-page-saving {
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.tm-page-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  font-size: 13px;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.tm-page-close:hover {
  background: var(--surface2);
  color: var(--text);
}

.tm-page-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tm-page-tag-list {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 5px;
  padding: 10px 12px;
  overflow-y: auto;
}

.tm-page-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px 2px 9px;
}

.tm-page-tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font-size: 9px;
  line-height: 1;
  cursor: pointer;
  transition: background var(--transition);
}

.tm-page-tag-remove:hover {
  background: rgba(255, 255, 255, 0.25);
}

.tm-page-notags {
  color: var(--text2);
  font-size: 12px;
  font-style: italic;
}

.tm-page-tag-add {
  position: relative;
  padding: 10px 12px;
  border-top: 1px solid var(--border);
}

.tm-page-tag-input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.tm-page-tag-input:focus {
  outline: none;
  border-color: var(--accent);
}

.tm-page-tag-suggestions {
  position: absolute;
  right: 12px;
  bottom: calc(100% + 4px);
  left: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 200px;
  padding: 6px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
}

.tm-page-tag-suggestion {
  padding: 5px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: filter var(--transition);
}

.tm-page-tag-suggestion:hover {
  filter: brightness(1.25);
}

/* ── Comics tab responsive ── */
@media (max-width: 900px) {
  .tm-comics {
    flex-direction: column;
  }

  .tm-page-viewer {
    flex-direction: column;
  }

  .tm-page-tag-panel {
    width: 100%;
    max-height: 40%;
    border-left: none;
    border-top: 1px solid var(--border);
  }
}

/* ═══ Responsive ═══ */

/* Narrow screens: stack panels vertically */
@media (max-width: 900px) {
  .tm-page {
    padding: 12px;
  }

  .tm-layout {
    flex-direction: column;
  }

  .tm-tags-panel {
    width: 100%;
    min-width: 0;
    max-height: 220px;
  }

  .tm-tags-scroll {
    padding: 8px 10px 10px;
  }
}

/* Very narrow: toolbar wraps tighter, file search takes full row */
@media (max-width: 560px) {
  .tm-search--file {
    min-width: 100%;
  }
}
</style>
