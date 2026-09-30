import { defineStore } from 'pinia'
import { ref } from 'vue'
import i18n from '@/i18n'

// ─── useGallery — Pinia-стор Vue-галереи (W2-T7) ─────────────────────────────
// Ground truth:
// - Сервер: src/app/services/media_gallery.py query_gallery — GET /api/gallery
//   с ?page &per_page &q &folders, ответ {files, total, pages} (+page/per_page).
//   SELECT отдаёт path/name/tags/type/width/height/mtime (+fetched на лету);
//   size/folder_type/source_site в выборке пока НЕТ — в типе они опциональны
//   (зарезервировано под downstream/mapping todo 8).
// - URL-паритет: static/legacy/shared/gallery/gallery.js _serializeState/_syncURL
//   (:28-49) — имена page&pics&mode&q&folders байт-идентичны; запись через
//   history.replaceState. `board` — новый Vue-параметр (клиентский фильтр,
//   на сервер НЕ уходит). `sm` легаси здесь не используется.
// - Дебаунс записи query в URL — 150мс как legacy mediavault.js:30.
// - Abort-паттерн — из mediavault/hooks/useSearch.ts (AbortController +
//   проверка signal.aborted после каждого await, stale-ответы не пишут стейт).
// - Сортировка (W2-T8): значения зеркалят legacy date-sort цикл
//   gallery.js:247-250 name→newest→oldest (дефолт 'name' как _sortMode);
//   сервер media_gallery.py:37-38 + media_helpers.py:375-379 маппит
//   name→COLLATE NOCASE ASC, newest→mtime DESC, oldest→mtime ASC
//   (неизвестное → fallback 'name'). В отличие от legacy (клиентский
//   Array.sort, в URL НЕ пишется) Vue шлёт sort серверу в fetchPage;
//   в window-URL пишется только при ≠ 'name' (omission-of-defaults).

/** Одна запись files[] сервера — потребитель: FlowGrid/FlowTile (todos 9-10). */
export interface GalleryItem {
  path: string
  name: string
  tags: string
  type: string
  width: number | null
  height: number | null
  mtime: number
  size?: number | null
  folder_type?: string
  source_site?: string | null
  fetched?: boolean
}

/** Ответ GET /api/gallery (см. media_gallery.py:156-166).
 * `site_counts` — контракт todo 17 (W4): `Record<site,number>`, ALWAYS present;
 * пока бэкенд его не отдаёт — фолбэк `{}` (defensive, см. fetchPage). */
export interface GalleryResponse {
  files?: GalleryItem[]
  total?: number
  pages?: number
  site_counts?: Record<string, number>
  error?: string
}

/** Дефолт per_page — паритет с legacy (pics || 30 в _applyURLParams). */
export const GALLERY_DEFAULT_PER_PAGE = 30

/** Дебаунс записи query в URL, мс (legacy mediavault.js:30). */
export const GALLERY_QUERY_DEBOUNCE_MS = 150

/** Значения sort — зеркало legacy date-sort цикла (gallery.js:247-250). */
export type GallerySort = 'name' | 'newest' | 'oldest'

/** Flow sub-layout (T1): masonry default, bento opt-in.
 * Sub-state of flow — NOT a fourth `mode` (deck/list zones untouched).
 * URL: `layout=bento` only when bento (omission-of-defaults, как mode). */
export type GalleryLayout = 'masonry' | 'bento'

/** Дефолт sort — паритет с legacy _sortMode = 'name'. */
export const GALLERY_DEFAULT_SORT: GallerySort = 'name'

/** Порядок date-sort цикла — зеркало legacy toggleDateSort (gallery.js:247). */
export const GALLERY_SORT_CYCLE: readonly GallerySort[] = ['name', 'newest', 'oldest']

// ─── W6-T24 (ADDITIVE): fetched-toggle + localStorage-персист ───────────────
// - Предикат зеркалит серверный `_has_non_meta_tags` (database.py:158-163):
//   тег считается значимым, если он не в META_TAGS (config.py:43 —
//   sound/animated/photo/video/gif) и не аспект-автотег `^\d+:\d+$`.
//   Сервер уже присылает готовый `item.fetched` (media_gallery.py:153) —
//   предикат `isItemFetched` предпочитает его, вычисление по tags — фолбэк
//   (legacy gallery.js:232-234 фильтрует по готовому `f.fetched`).
// - Серверного `fetched`-параметра НЕТ — фильтр клиентский, поверх выдачи.
// - URL: `fetched=1` только когда on (omission-of-defaults как у siblings).
// - localStorage (`mediavault_*`, legacy-паритет, try/catch под private mode):
//   `mediavault_fetched_only` ('1'/absent), `mediavault_folder_filter` (csv,
//   тот же ключ что legacy gallery.js:98/835), `mediavault_sort` (value).
//   Приоритет: URL-параметр бьёт localStorage (как legacy для folders).

/** Мета-теги — зеркало src/app/config.py:META_TAGS (не считаются fetched). */
const GALLERY_META_TAGS: ReadonlySet<string> = new Set([
  'sound',
  'animated',
  'photo',
  'video',
  'gif',
])

const GALLERY_ASPECT_RE = /^\d+:\d+$/

export const GALLERY_FETCHED_KEY = 'mediavault_fetched_only'
export const GALLERY_FOLDERS_KEY = 'mediavault_folder_filter'
export const GALLERY_SORT_KEY = 'mediavault_sort'

/** True iff строка тегов содержит хотя бы один немета-тег. */
export function hasNonMetaTags(tagStr: string): boolean {
  return tagStr.split(',').some((raw) => {
    const t = raw.trim()
    return t !== '' && !GALLERY_META_TAGS.has(t) && !GALLERY_ASPECT_RE.test(t)
  })
}

/** Клиентский fetched-предикат: готовый флаг сервера, иначе вычисление. */
export function isItemFetched(item: GalleryItem): boolean {
  if (typeof item.fetched === 'boolean') return item.fetched
  return hasNonMetaTags(item.tags || '')
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Private mode / нет localStorage — молча пропускаем.
  }
}

const GALLERY_SORTS: readonly GallerySort[] = ['name', 'newest', 'oldest']

function normSort(s: string | null): GallerySort {
  return s !== null && (GALLERY_SORTS as readonly string[]).includes(s)
    ? (s as GallerySort)
    : GALLERY_DEFAULT_SORT
}

const GALLERY_LAYOUTS: readonly GalleryLayout[] = ['masonry', 'bento']

function normLayout(s: string | null): GalleryLayout {
  return s !== null && (GALLERY_LAYOUTS as readonly string[]).includes(s)
    ? (s as GalleryLayout)
    : 'masonry'
}

export const useGallery = defineStore('gallery', () => {
  // ── State ──
  const items = ref<GalleryItem[]>([])
  const total = ref<number>(0)
  const pages = ref<number>(1)
  const page = ref<number>(1)
  const perPage = ref<number>(GALLERY_DEFAULT_PER_PAGE)
  const query = ref<string>('')
  const folders = ref<string[]>(['all'])
  const board = ref<string>('all')
  const mode = ref<string>('flow')
  const layout = ref<GalleryLayout>('masonry')
  const sort = ref<GallerySort>(GALLERY_DEFAULT_SORT)
  // W6-T24 (ADDITIVE): клиентский fetched-фильтр (серверного param нет).
  const fetchedOnly = ref<boolean>(false)
  // W4-T18 (ADDITIVE): живые счётчики бордов из `site_counts` ответа.
  // Ключ отсутствует до лендинга todo 17 → fetchPage ставит `{}`.
  const siteCounts = ref<Record<string, number>>({})
  const loading = ref<boolean>(false)
  const error = ref<string | null>(null)

  // ── Internal ──
  let _ac: AbortController | null = null
  let _reqSeq = 0
  let _urlTimer: ReturnType<typeof setTimeout> | null = null

  // ── URL-sync (имена page&pics&mode&q&folders&board — см. шапку) ──

  function syncURL(): void {
    try {
      const params = new URLSearchParams()
      if (page.value > 1) params.set('page', String(page.value))
      if (perPage.value !== GALLERY_DEFAULT_PER_PAGE)
        params.set('pics', String(perPage.value))
      if (mode.value !== 'flow') params.set('mode', mode.value)
      if (layout.value !== 'masonry') params.set('layout', layout.value)
      if (query.value) params.set('q', query.value)
      if (folders.value.length > 0 && !folders.value.includes('all'))
        params.set('folders', folders.value.join(','))
      if (board.value !== 'all') params.set('board', board.value)
      if (sort.value !== GALLERY_DEFAULT_SORT) params.set('sort', sort.value)
      if (fetchedOnly.value) params.set('fetched', '1')
      const qs = params.toString()
      const url = window.location.pathname + (qs ? `?${qs}` : '')
      history.replaceState(
        {
          page: page.value,
          pics: perPage.value,
          mode: mode.value,
          q: query.value,
          folders: [...folders.value],
          board: board.value,
        },
        '',
        url,
      )
    } catch {
      // Не-браузер / тестовое окружение без history — молча пропускаем.
    }
  }

  function scheduleURLSync(): void {
    if (_urlTimer) clearTimeout(_urlTimer)
    _urlTimer = setTimeout(syncURL, GALLERY_QUERY_DEBOUNCE_MS)
  }

  /** Чтение URL при монтировании (fresh store подхватывает закладку). */
  function readFromURL(): void {
    try {
      const p = new URLSearchParams(window.location.search)
      if (p.has('page')) page.value = parseInt(p.get('page') || '', 10) || 1
      if (p.has('pics'))
        perPage.value = parseInt(p.get('pics') || '', 10) || GALLERY_DEFAULT_PER_PAGE
      if (p.has('mode')) mode.value = p.get('mode') || 'flow'
      if (p.has('layout')) layout.value = normLayout(p.get('layout'))
      if (p.has('q')) query.value = p.get('q') || ''
      if (p.has('folders')) {
        folders.value = (p.get('folders') || '').split(',').filter(Boolean)
        if (folders.value.length === 0) folders.value = ['all']
      } else if (p.has('folder')) {
        // Legacy singular-форма (gallery.js:63-64).
        const single = p.get('folder')
        folders.value = single ? [single] : ['all']
      }
      if (p.has('board')) board.value = p.get('board') || 'all'
      if (p.has('sort')) sort.value = normSort(p.get('sort'))
      if (p.has('fetched')) fetchedOnly.value = p.get('fetched') === '1'
    } catch {
      // Нераспарсилось — остаёмся на дефолтах.
    }
  }

  // W6-T24: localStorage-restore (URL бьёт stored — как legacy для folders).
  // Вызывается ДО readFromURL? Нет — ПОСЛЕ: readFromURL пишет только ключи,
  // присутствующие в URL, stored применяется лишь при отсутствии ключа.
  function readFromStorage(): void {
    try {
      const search = window.location.search
      const urlHas = (k: string): boolean => {
        try {
          return new URLSearchParams(search).has(k)
        } catch {
          return false
        }
      }
      if (!urlHas('fetched')) {
        fetchedOnly.value = readStored(GALLERY_FETCHED_KEY) === '1'
      }
      if (!urlHas('folders') && !urlHas('folder')) {
        const saved = readStored(GALLERY_FOLDERS_KEY)
        if (saved) {
          const parts = saved === 'all' ? ['all'] : saved.split(',').filter(Boolean)
          folders.value = parts.length > 0 ? parts : ['all']
        }
      }
      if (!urlHas('sort')) {
        const savedSort = readStored(GALLERY_SORT_KEY)
        if (savedSort) sort.value = normSort(savedSort)
      }
    } catch {
      // Private mode — остаёмся на дефолтах/URL.
    }
  }

  // ── Actions ──

  function setPage(p: number): void {
    page.value = Math.max(1, Math.floor(p) || 1)
    syncURL()
  }

  function setPerPage(n: number): void {
    const v = Math.floor(n) || GALLERY_DEFAULT_PER_PAGE
    perPage.value = Math.max(1, Math.min(v, 200))
    page.value = 1
    syncURL()
  }

  function setQuery(q: string): void {
    query.value = q
    page.value = 1
    scheduleURLSync()
  }

  function setFolders(f: string[]): void {
    folders.value = f.length > 0 ? [...f] : ['all']
    page.value = 1
    writeStored(
      GALLERY_FOLDERS_KEY,
      folders.value.length === 1 && folders.value[0] === 'all'
        ? 'all'
        : folders.value.join(','),
    )
    syncURL()
  }

  function setBoard(b: string): void {
    board.value = b || 'all'
    page.value = 1
    syncURL()
  }

  function setMode(m: string): void {
    mode.value = m
    syncURL()
  }

  function setLayout(l: string): void {
    layout.value = normLayout(l)
    syncURL()
  }

  function setSort(s: string): void {
    sort.value = normSort(s)
    page.value = 1
    writeStored(GALLERY_SORT_KEY, sort.value)
    syncURL()
  }

  // W6-T24: fetched-toggle (клиентский фильтр, на сервер НЕ уходит).
  function setFetched(v: boolean): void {
    fetchedOnly.value = v
    page.value = 1
    writeStored(GALLERY_FETCHED_KEY, v ? '1' : null)
    syncURL()
  }

  function reset(): void {
    if (_ac) _ac.abort()
    _ac = null
    if (_urlTimer) {
      clearTimeout(_urlTimer)
      _urlTimer = null
    }
    items.value = []
    total.value = 0
    pages.value = 1
    page.value = 1
    perPage.value = GALLERY_DEFAULT_PER_PAGE
    query.value = ''
    folders.value = ['all']
    board.value = 'all'
    mode.value = 'flow'
    layout.value = 'masonry'
    sort.value = GALLERY_DEFAULT_SORT
    fetchedOnly.value = false
    writeStored(GALLERY_FETCHED_KEY, null)
    writeStored(GALLERY_FOLDERS_KEY, null)
    writeStored(GALLERY_SORT_KEY, null)
    siteCounts.value = {}
    loading.value = false
    error.value = null
    syncURL()
  }

  /** Пагинированная выборка — ЕДИНСТВЕННЫЙ путь загрузки (fetch-all запрещён). */
  async function fetchPage(): Promise<void> {
    if (_ac) _ac.abort()
    const ac = new AbortController()
    _ac = ac
    const signal = ac.signal
    const reqId = ++_reqSeq
    loading.value = true
    error.value = null
    try {
      const params = new URLSearchParams()
      params.set('page', String(page.value))
      params.set('per_page', String(perPage.value))
      if (query.value) params.set('q', query.value)
      if (folders.value.length > 0 && !folders.value.includes('all'))
        params.set('folders', folders.value.join(','))
      params.set('sort', sort.value)
      // W4-T18: board — клиентский фильтр, на сервер уходит как `site`
      // (контракт todo 17: GET /api/gallery?site=<board>); 'all' = без ключа.
      if (board.value !== 'all') params.set('site', board.value)
      const res = await fetch(`/api/gallery?${params.toString()}`, {
        signal,
        cache: 'no-store',
      })
      if (signal.aborted || reqId !== _reqSeq) return
      if (!res.ok) {
        let msg = `HTTP ${res.status}`
        try {
          const text = await res.text()
          try {
            msg = (JSON.parse(text) as { error?: string }).error || msg
          } catch {
            msg = text || msg
          }
        } catch {
          // Тело не прочиталось — оставляем HTTP-статус.
        }
        error.value = msg
        return
      }
      const data: GalleryResponse = await res.json()
      if (signal.aborted || reqId !== _reqSeq) return
      if (data.error) {
        error.value = data.error
        return
      }
      items.value = data.files || []
      total.value = data.total ?? 0
      pages.value = data.pages ?? 1
      // W4-T18 (defensive): todo 17 ещё не приземлил `site_counts` —
      // отсутствие ключа даёт `{}` (только пилюля All), не краш.
      siteCounts.value = data.site_counts ?? {}
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      if (!signal.aborted && reqId === _reqSeq)
        error.value = e instanceof Error ? e.message : i18n.global.t('mv.gallery.storeFetchFailed')
    } finally {
      if (!signal.aborted && reqId === _reqSeq) loading.value = false
    }
  }

  // URL read on mount — свежий стор подхватывает закладку/history.
  // Stored read — localStorage лишь при отсутствии ключа в URL.
  readFromURL()
  readFromStorage()

  return {
    items,
    total,
    pages,
    page,
    perPage,
    query,
    folders,
    board,
    mode,
    layout,
    sort,
    fetchedOnly,
    siteCounts,
    loading,
    error,
    setPage,
    setPerPage,
    setQuery,
    setFolders,
    setBoard,
    setMode,
    setLayout,
    setSort,
    setFetched,
    reset,
    fetchPage,
    readFromURL,
  }
})
