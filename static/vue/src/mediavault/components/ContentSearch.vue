<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useMediaQuery } from '../../composables/useMediaQuery'
import { useSearch, type CsResultWithSource, type CsLightboxItem, type CsTaskStatus } from '../hooks/useSearch'
import { useDownload, downloadSummary } from '../hooks/useDownload'
import { SITE_LABELS, SOURCE_LABELS } from '../hooks/sourceLabels'
import { canServerDownload, deviceDownloadEnabled, readShellAuth, useDownloadGates } from '../utils/shellAuth'
import type { LightboxFile } from '../../components/Lightbox.vue'
import { PhWarning } from '@phosphor-icons/vue'
import { useNotify, NotifyHost } from '../../shared/notify'

import {
  STATIC_SOURCES,
  CARD_WIDTHS,
  type CardSize,
  type JrDownloadMode,
} from '../views/search/ContentSearchShared'
import { FALLBACK_CAT_COLORS } from '../../shared/color'
// Tag panels share ONE category order (artist → … → meta); the search payload
// builds `tags_by_category` in whatever order the source's tags arrived, which
// is why this lightbox used to show GENERAL above ARTIST. See shared/tagOrder.
import { sortCategoryNames } from '../../shared/tagOrder'
import { proxiedCdnUrl } from '../../shared/cdnProxy'
import ContentSearchSearchBar from './ContentSearchSearchBar.vue'
import ContentSearchSourceBar from './ContentSearchSourceBar.vue'
import ContentSearchResults from './ContentSearchResults.vue'
import ContentSearchPagination from './ContentSearchPagination.vue'
import ContentSearchJrDialog from './ContentSearchJrDialog.vue'
import SearchSamplesOverlay from '../views/search/SearchSamplesOverlay.vue'
import i18n from '@/i18n'

/** The shared i18n instance, read without `useI18n()` — see the overlay's header. */
function t(key: string, params?: Record<string, string>): string {
  // `params` must be forwarded: a one-argument wrapper silently drops named
  // interpolation, and a `{sites}` message then renders as an empty gap.
  return params ? i18n.global.t(key, params) : i18n.global.t(key)
}

/**
 * Machine reason → a sentence the reader can act on.
 *
 * The tokens are the site clients' own `reason` attributes (`unreachable` /
 * `timeout` / `not_found` / `blocked_url` — `backends/hentaichan/errors.py` and
 * the booru clients), so the vocabulary is small and stable. Anything unknown is
 * printed RAW on purpose: a blank reason is exactly the defect this line fixes,
 * and inventing a prettier word for a token nobody mapped would hide it again.
 */
const SOURCE_REASON_KEYS: Record<string, string> = {
  unreachable: 'mv.search.reason.unreachable',
  timeout: 'mv.search.reason.timeout',
  not_found: 'mv.search.reason.notFound',
  blocked_url: 'mv.search.reason.blockedUrl',
}

function sourceReasonCopy(reason: string): string {
  const key = SOURCE_REASON_KEYS[reason]
  return key ? t(key) : reason
}

const { notify } = useNotify()

interface CsCatItem {
  name: string
  color: string
}

/** Lightbox instance API (subset used by content-search) */
interface LbInstance {
  _el: (suffix: string) => HTMLElement | null
  _getCatListFn?: () => Array<{ name: string; color: string }>
  _getTagCategoryNameFn?: (tag: string) => string
}

// ── Hooks ───────────────────────────────────────────────────────

const {
  query, allResults, currentPage, pageSize, loading,
  catColors, nhentaiWarning, error,
  sourceErrors,
  totalPages, pageItems,
  search, goToPage, setPageSize, setSelectedSites,
} = useSearch()

const { downloadR34Dan, downloadNhentai } = useDownload()

// ── Card Size ──────────────────────────────────────────────────

const cardSize = ref<CardSize>('m')

/**
 * The wall's column width, and the phone halving.
 *
 * `CARD_WIDTHS` is tuned for a desktop gutter: at 180px a phone column is the
 * whole screen, so every result is one enormous card and the wall becomes a
 * list of single photographs. 0.8 of each preset keeps the three sizes
 * distinguishable (3 columns at S, 2 at M, 1 at L) with no dead space, and the
 * breakpoint is the same literal the filters panel and the pager use — read
 * through `matchMedia`, never `window.innerWidth`.
 */
const phone = useMediaQuery('(max-width: 599.98px)', false)
const cardColumnWidth = computed<number>(() =>
  phone.value ? Math.round(CARD_WIDTHS[cardSize.value] * 0.8) : CARD_WIDTHS[cardSize.value],
)

// ── Local State ─────────────────────────────────────────────────

const searchInput = ref(query.value)
const aiFilter = ref(false)
const loadedImages = ref(new Set<string>())

// ── Page-transition animation state ─────────────────────────────
// Keep painting the previous page while the next one loads, so the grid
// never collapses to empty and the leave→enter animation has something
// to act on.
const shownItems = ref<CsResultWithSource[]>([])
const shownPage = ref(1)
/**
 * The page flight, the SAME phase model the gallery wall uses
 * (`views/gallery/core/transition/`):
 *
 *   out     — the photo shrinks, THEN blurs and dims
 *   reshape — at peak blur the items swap AND the cards slide to their new places
 *   in      — the photo grows back and unblurs
 *
 * A phase ref rather than the three booleans this used to carry: the blur has to
 * start *after* the shrink has been running for a beat, and three independent
 * booleans can express neither the order nor the delay between them.
 */
const phase = ref<'idle' | 'out' | 'reshape' | 'in'>('idle')
const animVariant = ref<'left' | 'right'>(Math.random() < 0.5 ? 'left' : 'right')

/** The three legs, in ms. Kept in step with `ContentSearchCard.vue`'s CSS. */
const SEARCH_FLIGHT = { out: 300, reshape: 420, in: 320 } as const

let flight = false
/** Interruption policy: let the current flight land, remember only the LAST ask. */
let pendingPage: number | null = null

// ── Source Checkboxes ───────────────────────────────────────────

const allSourceIds = computed(() => STATIC_SOURCES.map(s => s.id))

const sourceState = ref<Record<string, boolean>>({})
const allChecked = computed(() => allSourceIds.value.every(id => sourceState.value[id]))

function initSourceState(): void {
  const state: Record<string, boolean> = {}
  for (const s of STATIC_SOURCES) {
    state[s.id] = s.checked
  }
  sourceState.value = state
  syncSelectedSites()
}

function toggleSource(id: string): void {
  sourceState.value[id] = !sourceState.value[id]
  syncSelectedSites()
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function toggleAllSources(): void {
  const newVal = !allChecked.value
  const state: Record<string, boolean> = {}
  for (const id of allSourceIds.value) {
    state[id] = newVal
  }
  sourceState.value = state
  syncSelectedSites()
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function syncSelectedSites(): void {
  const active = allSourceIds.value.filter(id => sourceState.value[id])
  setSelectedSites(active)
}

// ── Per-source failures (the "nothing happens" fix) ─────────────
//
// The server answers one bucket per selected site and puts the typed reason in
// that bucket's `error`. Two consequences are load-bearing here:
//   * a failed source is NOT an empty result — it gets a readable line even when
//     other sites filled the wall, because that is the case the owner hit
//     (Rule34 + HentaiChan selected, results existed, so the plain empty state
//     never fired and the failure stayed invisible);
//   * when EVERY selected source failed, "No results found" is a lie and the
//     empty state has to say so instead.

/** Sources that are selected right now, in pill order. */
const activeSourceIds = computed(() => allSourceIds.value.filter(id => sourceState.value[id]))

/** Failed sources that are STILL selected — one line each, in pill order. */
const failedSources = computed(() =>
  activeSourceIds.value
    .filter(id => sourceErrors.value[id])
    .map(id => ({
      id,
      label: SITE_LABELS[id] || id,
      reason: sourceReasonCopy(sourceErrors.value[id]!),
    })),
)

/** True when no selected source answered — the empty state must admit it. */
const allSourcesFailed = computed(() =>
  activeSourceIds.value.length > 0 && failedSources.value.length >= activeSourceIds.value.length,
)

/** The sites the current run is waiting on, named so a 10 s wait is legible. */
const activeSourceNames = computed(() =>
  activeSourceIds.value.map(id => SITE_LABELS[id] || id).join(', '),
)

// ── Search ──────────────────────────────────────────────────────

function doSearch(q: string): void {
  search(q, aiFilter.value)
}

function onAiFilter(v: boolean): void {
  aiFilter.value = v
  const q = searchInput.value.trim()
  if (q) doSearch(q)
}

function onCardSize(s: CardSize): void {
  cardSize.value = s
}

function onPageSizeChange(size: number): void {
  // Page size only changes how the SAME cached API blocks are sliced, so this
  // is instant and costs no request unless the new page reaches past what we
  // have. The hypothetical page count follows the server total, which is why
  // 30 → 90 no longer collapses it.
  setPageSize(size)
  if (query.value.trim()) void goToPage(currentPage.value)
}

function onImgLoad(id: string | number): void {
  loadedImages.value.add(String(id))
}

// ── Build Lightbox Items ────────────────────────────────────────

function isVideoUrl(url: string): boolean {
  if (!url) return false
  return /\.(mp4|webm|mov|avi|mkv)(\?|$)/i.test(url)
}

function buildSourceUrl(r: CsResultWithSource): string {
  const id = r.id
  switch (r._source) {
    case 'nhentai': return 'https://nhentai.net/g/' + id + '/'
    case 'dan': return 'https://danbooru.donmai.us/posts/' + id
    case 'r34': return 'https://rule34.xxx/index.php?page=post&s=view&id=' + id
    case 'eh': return 'https://e-hentai.org/g/' + id + '/' + (r.token || '') + '/'
    case 'realbooru': return 'https://realbooru.com/index.php?page=post&s=view&id=' + id
    case 'gelbooru': return 'https://gelbooru.com/index.php?page=post&s=view&id=' + id
    case 'e621': return 'https://e621.net/posts/' + id
    default: return r.url || ''
  }
}

function buildLightboxPath(r: CsResultWithSource): string {
  let path = ''
  if (r._source === 'nhentai') {
    path = r.file_url || r.thumbnail || (r.mid ? 'https://t.nhentai.net/galleries/' + r.mid + '/thumb.jpg' : '')
  } else if (r._source === 'eh') {
    path = r.thumbnail || r.preview_url || ''
  } else if (r._source === 'jr') {
    // Волна B: file_url из поиска (даже битый /pics/post/full/*.webm) — лайтбокс
    // пробует проиграть его; ошибка видео эмитит 'jr-video-error' (Lightbox.vue),
    // ContentSearch сбрасывает _galleryFetched и перезапрашивает
    // joyreactor-gallery (настоящий /pics/post/webm/ URL → manga-режим).
    // Постер видео-поста сохраняем в item._poster (resultToLightboxItem).
    path = r.file_url || r.preview_url || r.thumbnail || ''
  } else {
    path = r.file_url || r.sample_url || r.preview_url || r.thumbnail || ''
  }
  return proxiedCdnUrl(path)
}

function resultToLightboxItem(r: CsResultWithSource): LightboxFile {
  const path = buildLightboxPath(r)
  const srcSite = SITE_LABELS[r._source] || r._source
  const srcUrl = buildSourceUrl(r)

  const item: LightboxFile & Record<string, unknown> = {
    path,
    _source: r._source,
    name: r.title || (r._source.toUpperCase() + ' #' + r.id),
    _displayName: r.title || (r._source.toUpperCase() + ' #' + r.id),
    _sourceSite: srcSite,
    _sourceUrl: srcUrl,
    _tagsByCategory: r.tags_by_category || {},
    width: r.width || undefined,
    height: r.height || undefined,
    tags: Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || ''),
  }

  if (r._source === 'nhentai') {
    item._gid = r.id
    item._mid = r.mid
    item._numPages = r.pages || 1
    item._galleryTitle = r.title || ''
    item._pageUrls = r.page_urls || []
  } else if (r._source === 'eh') {
    item._gid = r.id
    item._token = r.token || ''
    item._numPages = r.pages || 1
    item._galleryTitle = r.title || ''
  } else if (r._source === 'jr') {
    item._gid = r.id
    item._numPages = r.file_count || 1
    item._galleryTitle = r.title || ''
    // Волна B: постер видео-поста (file_url битый — постер показываем в
    // default-режиме до фолбэка joyreactor-gallery). Фото/гифы без _poster.
    if (isVideoUrl(r.file_url || '')) {
      item._poster = r.preview_url || r.thumbnail || ''
    }
  }

  if (r.author) item._author = r.author
  if (r.avatar_url) item._avatarUrl = r.avatar_url
  if (r.created_at) item._createdAt = r.created_at

  return item
}

// ── Build Tag Category Maps ─────────────────────────────────────

function buildCategoryMaps(): { catList: CsCatItem[]; tagToCat: Record<string, string> } {
  const tagToCat: Record<string, string> = {}
  const catNames: Record<string, boolean> = {}
  for (const r of allResults.value) {
    const tbc = r.tags_by_category || {}
    for (const cat in tbc) {
      catNames[cat] = true
      tbc[cat].forEach((t: string) => { tagToCat[t] = cat })
    }
  }
  const mergedColors: Record<string, string> = {}
  for (const c in catColors.value) mergedColors[c] = catColors.value[c]
  const catList = sortCategoryNames(Object.keys(catNames)).map(n => ({
    name: n,
    color: mergedColors[n] || FALLBACK_CAT_COLORS[n] || '#888',
  }))
  return { catList, tagToCat }
}

// ── W5-7 download matrix (search row + lightbox item) ─────────────
// Role: #app dataset (sole source, shellAuth idiom). Preset + serverRoles:
// one cached GET /api/settings (defaults = preset ON all, server
// moderator/admin/god). Backend stays the real gate for server-fetch;
// /api/media stays require_auth (D1: device anchor is UX-only gating).
const shell = readShellAuth()
const gates = useDownloadGates()

/** Server-fetch one item (the former onDownload switch, now reusable). */
function serverDownloadItem(item: LightboxFile): void {
  const f = item as unknown as CsLightboxItem
  // yande.re is a plain single-file source, so it rides the generic R34/Dan
  // downloader: same POST, same `source` token, `Downloads/Yandere/` on the
  // server (`content_search_download._SOURCE_FOLDER`).
  if (f._source === 'r34' || f._source === 'dan' || f._source === 'yandere') {
    downloadR34Dan(f)
  } else if (f._source === 'nhentai') {
    downloadNhentai(f)
  } else if (f._source === 'jr') {
    downloadJoyreactor(f)
  }
}

/** The local library is already ON this machine: there is nothing to fetch. */
function isLocalSource(file: LightboxFile): boolean {
  return (file as unknown as CsLightboxItem)._source === 'library'
}

/** Device download one item: direct anchor to the file URL (no backend fetch). */
function deviceDownloadItem(item: LightboxFile): void {
  const url = item.path
  if (!url) return
  // Guard against relative/empty URLs that would trigger
  // "Request URL is missing an http/https protocol".
  const href = /^https?:\/\//i.test(url) || url.startsWith('/') ? url : '/' + url
  const a = document.createElement('a')
  a.href = href
  a.download = (item.name || 'download').split('/').pop() || 'download'
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// ── Lightbox Integration ────────────────────────────────────────

function showLightbox(index: number): void {
  const { catList, tagToCat } = buildCategoryMaps()
  // Only the current page is downloaded, so the lightbox navigates within it.
  // (Previously this indexed into the flat allResults array, which no longer
  // corresponds to a page — pages are now fetched sparsely.)
  const items = (shownItems.value.length ? shownItems.value : pageItems.value).map(r => resultToLightboxItem(r))
  const lbIndex = Math.max(0, Math.min(index, items.length - 1))

  // W5-7: permitted roles get the server onDownload; everyone else gets a
  // device onDownload (direct anchor) iff the preset shows it. LightboxPanel
  // renders from onDownload presence alone — no lightbox changes (D-G2-LEAVE).
  const serverAllowed = canServerDownload(shell.role, shell.permissions, gates.value.serverRoles)
  const deviceAllowed = deviceDownloadEnabled(shell.role, gates.value.devicePreset)

  const lbOpts: NonNullable<Parameters<typeof window.Lb.open>[2]> = {
    prefix: 'cs',
    tagPanel: true,
    readonly: true,
    ...(serverAllowed
      ? {
          onDownload: (file) => {
            // A library item is a file on this machine: the server has nothing
            // to fetch, so it takes the device path (the anchor to `/api/media`)
            // rather than dying silently in a switch with no branch for it.
            if (isLocalSource(file)) {
              deviceDownloadItem(file)
              return
            }
            serverDownloadItem(file)
          },
          downloadLabelFn: (file) => {
            const f = file as unknown as CsLightboxItem
            if (f._source === 'library') return 'Save to this device'
            const site = f._sourceSite || 'unknown'
            return 'Download from ' + site
          },
        }
      : deviceAllowed
        ? {
            onDownload: (file) => {
              deviceDownloadItem(file)
            },
            downloadLabelFn: () => 'Download to this device',
          }
        : {}),
    onOpenSource: (file) => {
      const f = file as unknown as CsLightboxItem
      return f._sourceUrl || null
    },
    getCatListFn: () => catList,
    getTagCategoryNameFn: (tag: string) => tagToCat[tag] || '',
  }

  window.Lb?.open(lbIndex, items, lbOpts)
}

// ── NHentai Gallery Fetch ───────────────────────────────────────

function fetchNhentaiGallery(file: CsLightboxItem): void {
  fetch('/api/content-mgmt/search/nhentai-gallery?gid=' + file._gid)
    .then(r => r.json())
    .then(meta => {
      if (!meta || meta.error) return
      file._galleryTitle = meta.title || file._galleryTitle
      file._displayName = meta.title || file._displayName
      if (meta.page_urls && meta.page_urls.length) {
        file._pageUrls = meta.page_urls
        // Page sizes for aspect pre-size (T5): meta.pages carry width/height,
        // meta.page_sizes carries {w,h} — prefer the width/height shape.
        const sizeSrc: Array<{ width?: number; height?: number; w?: number; h?: number }> =
          (meta.pages && meta.pages.length) ? meta.pages : (meta.page_sizes || [])
        file._pageSizes = sizeSrc.map(s => ({ width: s.width ?? s.w, height: s.height ?? s.h }))
        file._numPages = meta.num_pages || meta.page_urls.length
        const tbc: Record<string, string[]> = {}
        if (meta.tag_artist && meta.tag_artist.length) tbc.artist = meta.tag_artist
        if (meta.tag_character && meta.tag_character.length) tbc.character = meta.tag_character
        if (meta.tag_copyright && meta.tag_copyright.length) tbc.copyright = meta.tag_copyright
        if (meta.tag_general && meta.tag_general.length) tbc.general = meta.tag_general
        if (meta.tag_language && meta.tag_language.length) tbc.language = meta.tag_language
        if (meta.tag_category && meta.tag_category.length) tbc.category = meta.tag_category
        file._tagsByCategory = tbc
        if (meta.tags && meta.tags.length) {
          file.tags = meta.tags.map((t: string | { name: string }) => typeof t === 'string' ? t : t.name).join(', ')
        }
      }
    })
    .catch(() => { /* noop */ })
}

// ── Gallery tag preserve (JR meta carries flat tags only) ─────────
// The search payload already grouped this file (resultToLightboxItem); a
// gallery fetch that overwrites file.tags must not drop the grouping.
// Known tags keep their category, new tags land in `uncategorized` (the
// panel renders that bucket flat) — mirroring the NH path's rebuild.

function preserveTagsByCategory(file: CsLightboxItem, tags: Array<string | { name: string }>): void {
  const known: Record<string, string> = {}
  const old = file._tagsByCategory || {}
  for (const cat of Object.keys(old)) {
    for (const t of old[cat] || []) known[t] = cat
  }
  const names = tags.map((t) => typeof t === 'string' ? t : t.name)
  file.tags = names.join(', ')
  const tbc: Record<string, string[]> = {}
  for (const t of names) {
    const cat = known[t] ?? 'uncategorized'
    const list = tbc[cat]
    if (list) list.push(t)
    else tbc[cat] = [t]
  }
  file._tagsByCategory = tbc
}

// ── JoyReactor Gallery Fetch ────────────────────────────────────

interface JoyreactorPage {
  image_url: string
  type: string
  preview_url: string
  width?: number
  height?: number
}

interface JoyreactorTag {
  name: string
}

function fetchJoyreactorGallery(file: CsLightboxItem): void {
  fetch('/api/content-mgmt/search/joyreactor-gallery?id=' + file._gid)
    .then(r => r.json())
    .then(meta => {
      if (!meta || meta.error) return
      file._galleryTitle = meta.title || file._galleryTitle
      file._displayName = meta.title || file._displayName
      if (meta.pages && meta.pages.length) {
        const pages = meta.pages as JoyreactorPage[]
        file._pageUrls = pages.map(p => p.image_url)
        file._pageTypes = pages.map(p => p.type)
        file._pagePosters = pages.map(p => p.preview_url)
        file._pageSizes = pages.map(p => ({ width: p.width, height: p.height }))
        file._numPages = meta.total_pages || meta.pages.length
        if (meta.tags && meta.tags.length) {
          const tagItems = meta.tags as Array<string | JoyreactorTag>
          preserveTagsByCategory(file, tagItems)
        }
      }
    })
    .catch(() => { /* noop */ })
}

// ── Watch for async page fetch on file change ──────────────────

const lbCurrentFile = computed(() => {
  const st = window.__lbState
  if (!st) return null
  return st.data?.[st.currentIndex] ?? null
})

watch(lbCurrentFile, (file: LightboxFile | null) => {
  if (!file) return

  // Render metadata panel for every file change
  const lbInstance: LbInstance = { _el: (s: string) => document.getElementById('cs' + s) }
  renderMetadata(lbInstance, file as unknown as CsLightboxItem)

  const csFile = file as unknown as CsLightboxItem

  // NHentai — async fetch pages if not yet loaded
  if (csFile._gid && csFile._mid && (!csFile._pageUrls || csFile._pageUrls.length === 0)) {
    if (csFile._galleryFetched) return
    csFile._galleryFetched = true
    fetchNhentaiGallery(csFile)
    return
  }
  // JoyReactor — async fetch pages
  if (csFile._source === 'jr' && csFile._gid) {
    if (!csFile._pageUrls || csFile._pageUrls.length === 0) {
      if (csFile._galleryFetched) return
      csFile._galleryFetched = true
      fetchJoyreactorGallery(csFile)
      return
    }
  }
})

// ── Wave B: JR video error fallback ─────────────────────────────
// Lightbox эмитит 'jr-video-error' (bubbles) при ошибке битого file_url
// видео-поста → сбрасываем _galleryFetched и перезапрашиваем
// joyreactor-gallery (настоящие /pics/post/webm/ URL → manga-режим).
function onJrVideoError(e: Event): void {
  const detail = (e as CustomEvent).detail as { gid?: string | number; file?: CsLightboxItem } | undefined
  if (!detail) return
  let csFile = detail.file
  if (!csFile) {
    const st = window.__lbState
    csFile = (st?.data ?? []).find((f) => f._source === 'jr' && f._gid === detail.gid) as unknown as CsLightboxItem | undefined
  }
  if (!csFile || csFile._source !== 'jr') return
  csFile._galleryFetched = false
  fetchJoyreactorGallery(csFile)
}

// ── JoyReactor Download (Wave F) ───────────────────────────────
// 1-2 файла → сразу mode='files' (без папки). 3+ файлов → модальный
// диалог «по одному» / «set» (папка + metadata.json). Прогресс через
// notify() + pollTask() (готовый паттерн useDownload.ts).

interface JrDialogState {
  file: CsLightboxItem
  fileCount: number
}

const jrDialog = ref<JrDialogState | null>(null)

function jrFileCount(file: CsLightboxItem): number {
  return file._numPages ?? file._pageUrls?.length ?? 1
}

function downloadJoyreactor(file: CsLightboxItem): void {
  const id = file._gid
  if (!id) return
  const fileCount = jrFileCount(file)
  if (fileCount <= 2) {
    startJrDownload(file, 'files')
    return
  }
  jrDialog.value = { file, fileCount }
}

function closeJrDialog(): void {
  jrDialog.value = null
}

function confirmJrDownload(mode: JrDownloadMode): void {
  const pending = jrDialog.value
  if (!pending) return
  jrDialog.value = null
  startJrDownload(pending.file, mode)
}

function startJrDownload(file: CsLightboxItem, mode: JrDownloadMode): void {
  const id = file._gid
  if (!id) return
  const title = file._galleryTitle || file._displayName || ''
  const tags = file.tags || ''
  fetch('/api/content-mgmt/search/download-joyreactor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title, tags, mode }),
  })
    .then(r => r.json())
    .then((data: { error?: string; task_id?: string }) => {
      if (data.error) {
        notify(data.error, 'error')
        return
      }
      if (data.task_id) {
        notify('Download started', 'info')
        pollTask(data.task_id, (err, result) => {
          if (err) {
            notify(err, 'error')
            return
          }
          const n = result?.count || 0
          notify(downloadSummary(file, n), 'success')
        })
      }
    })
    .catch(() => {
      notify('Download failed', 'error')
    })
}

/** Поллинг статуса таска каждые 2s до завершения/ошибки (копия паттерна useDownload.ts) */
function pollTask(
  taskId: string,
  onDone: (err: string | null, result?: { count: number; comics_id?: number }) => void,
): void {
  const iv = setInterval(async () => {
    try {
      const res = await fetch(`/api/content-mgmt/search/task/${taskId}`)
      if (!res.ok) return
      const status: CsTaskStatus = await res.json()

      if (status.status === 'completed') {
        clearInterval(iv)
        onDone(null, status.result)
      } else if (status.status === 'failed') {
        clearInterval(iv)
        onDone(status.message || 'Download failed')
      } else if (status.status === 'running' && status.total && status.total > 0) {
        notify(`Download: ${status.progress || 0}/${status.total}`, 'info')
      }
    } catch {
      // Keep polling on network errors
    }
  }, 2000)
}

// ── Render Metadata ─────────────────────────────────────────────

function renderMetadata(lb: LbInstance, file: CsLightboxItem): void {
  setTimeout(() => {
    const panel = lb._el('Panel')
    const header = panel && panel.querySelector('.lb-header')
    if (!header) return

    const existing = header.querySelector('.lb-meta-card')
    if (existing) existing.remove()

    const author = file._author
    const avatarUrl = file._avatarUrl
    const date = file._createdAt
    if (!author && !date) return

    const div = document.createElement('div')
    div.className = 'lb-meta-card'
    if (avatarUrl) {
      const img = document.createElement('img')
      img.className = 'lb-meta-avatar'
      img.src = avatarUrl
      img.alt = ''
      img.loading = 'lazy'
      div.appendChild(img)
    }
    if (author) {
      const authorDiv = document.createElement('div')
      const authorEl = document.createElement('div')
      authorEl.className = 'lb-meta-author'
      authorEl.textContent = author
      authorDiv.appendChild(authorEl)
      if (date) {
        const d = new Date(date)
        const dateEl = document.createElement('div')
        dateEl.className = 'lb-meta-date'
        dateEl.textContent = !isNaN(d.getTime())
          ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
          : date
        authorDiv.appendChild(dateEl)
      }
      div.appendChild(authorDiv)
    } else if (date) {
      const d2 = new Date(date)
      const dateEl = document.createElement('div')
      dateEl.className = 'lb-meta-date'
      dateEl.textContent = !isNaN(d2.getTime())
        ? d2.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
        : date
      div.appendChild(dateEl)
    }

    const title = header.querySelector('h3')
    if (title) {
      title.insertAdjacentElement('afterend', div)
    } else {
      header.appendChild(div)
    }
  }, 0)
}

// ── Pagination Computed ─────────────────────────────────────────

const showPagination = computed(() => totalPages.value > 1 || pageItems.value.length > 0)

// ── Sample browser ─────────────────────────────────────────────
// The owner's replacement for the removed manual-URL field: a look at the piles
// the library already holds, opened OVER the results rather than as a page of its
// own, so the search stays where it was. This component owns only the flag; the
// permission read, both fetches and the two segments live in the overlay, which
// is why that file can be mounted and tested on its own.
const samplesOpen = ref(false)

function toggleSamples(): void {
  samplesOpen.value = !samplesOpen.value
}

function closeSamples(): void {
  samplesOpen.value = false
}

// ── Init: Read URL params ──────────────────────────────────────

onMounted(async () => {
  initSourceState()

  const params = new URLSearchParams(window.location.search)
  const siteParam = params.get('site')
  const qParam = params.get('q')

  if (siteParam) {
    const state: Record<string, boolean> = {}
    for (const id of allSourceIds.value) state[id] = false
    if (siteParam === 'all') {
      for (const id of allSourceIds.value) state[id] = true
    } else if (siteParam === 'r34,dan') {
      state.r34 = true
      state.dan = true
    } else if (allSourceIds.value.includes(siteParam)) {
      state[siteParam] = true
    }
    sourceState.value = state
    syncSelectedSites()
  }

  if (qParam) {
    searchInput.value = qParam
    doSearch(qParam)
  }
})

onMounted(() => {
  document.addEventListener('jr-video-error', onJrVideoError)
})

onUnmounted(() => {
  document.removeEventListener('jr-video-error', onJrVideoError)
})

// NOTE: We DO NOT reset loadedImages on page change anymore.
// This was causing skeleton to flash for images that were already loaded.
// The loadedImages Set now persists across pagination to preserve loaded state.
// watch(pageItems, () => {
//   loadedImages.value = new Set()
// })

// ── Page-transition orchestration ──────────────────────────────
//
// WHY THE CARDS SURVIVE. The wall is no longer keyed on `currentPage` (see
// `ContentSearchResults.vue`), so a page change patches the EXISTING card nodes
// instead of destroying the grid and building a new one. That is the whole
// precondition for animating anything: a re-mounted card has no previous box and
// nothing to animate from, which is exactly the "фотки меняются сразу" defect
// this page has carried for months. It used to be made worse by
// `loadedImages.value = new Set()` here: resetting the set forced every card
// back to its shimmer skeleton on every page change — an empty card, at the exact
// moment the photograph was supposed to be animating.

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => { window.setTimeout(resolve, Math.max(0, ms)) })

/**
 * Resolve when the requested page's rows have arrived. Never hangs: the grid is
 * a network surface, and a dead fetch must not leave the wall mid-flight, so the
 * caller's ceiling wins either way.
 */
function waitForPage(page: number): Promise<void> {
  return new Promise((resolve) => {
    const stop = watch(
      [pageItems, currentPage],
      ([items, current]) => {
        if (current !== page || items.length === 0) return
        stop()
        resolve()
      },
      { immediate: true },
    )
    window.setTimeout(() => { stop(); resolve() }, 1500)
  })
}

/** Under a reduced-motion preference the whole flight is one 200ms crossfade. */
function crossfade(): Promise<void> {
  phase.value = 'out'
  return sleep(120).then(() => {
    shownItems.value = [...pageItems.value]
    shownPage.value = currentPage.value
    phase.value = 'in'
    return sleep(120).then(() => { phase.value = 'idle' })
  })
}

async function flyToPage(page: number): Promise<void> {
  flight = true

  if (reducedMotion()) {
    await crossfade()
    flight = false
    if (pendingPage !== null) {
      const queued = pendingPage
      pendingPage = null
      void flyToPage(queued)
    }
    return
  }

  // The boxes the cards are painting RIGHT NOW, before anything moves. Held as
  // element → rect so the FLIP below does not depend on DOM order, which column
  // masonry does not preserve.
  const root = document.querySelector<HTMLElement>('.cs-results')
  const cards = root === null ? [] : Array.from(root.querySelectorAll<HTMLElement>('.cs-card'))
  const before = new Map<HTMLElement, DOMRect>()
  for (const card of cards) before.set(card, card.getBoundingClientRect())

  // Phase 1 — shrink, then blur. The items are NOT touched here.
  phase.value = 'out'
  await sleep(SEARCH_FLIGHT.out)
  await waitForPage(page)

  // Peak blur → the swap and the card movement land in the same frame.
  shownItems.value = [...pageItems.value]
  shownPage.value = page
  phase.value = 'reshape'
  await nextTick()

  // Translate-only FLIP. Column masonry is flow layout, so a card's position is
  // not a transitionable property; `translate` is. Scale is deliberately NOT
  // animated — that would stretch the photograph and pull the radius out of
  // round, which is the defect the gallery's `width`/`height` morph exists to
  // avoid.
  for (const [card, from] of before) {
    if (!card.isConnected) continue
    const to = card.getBoundingClientRect()
    const dx = from.left - to.left
    const dy = from.top - to.top
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
    card.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration: SEARCH_FLIGHT.reshape, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' },
    )
  }
  await sleep(SEARCH_FLIGHT.reshape)

  // Phase 3 — grow back and unblur.
  phase.value = 'in'
  await sleep(SEARCH_FLIGHT.in)

  phase.value = 'idle'
  flight = false
  if (pendingPage !== null) {
    const queued = pendingPage
    pendingPage = null
    void flyToPage(queued)
  }
}

watch(currentPage, (next, previous) => {
  if (next === previous) return
  if (flight) {
    pendingPage = next
    return
  }
  void flyToPage(next)
})

// The non-flight path: a first search, a filter change, a page-size change —
// anything that replaces the rows without a page transition.
watch(pageItems, (next) => {
  if (flight) return
  if (!next || next.length === 0) return
  shownItems.value = [...next]
  shownPage.value = currentPage.value
})

// MasonryWall has :key="pageSize" to force full re-render on page size change
</script>

<template>
  <div class="cs-container">
    <!-- NHentai Warning -->
    <div v-if="nhentaiWarning" class="cs-nh-warning">
      <PhWarning :size="16" weight="fill" />
      <span>Searching NHentai may be slow. Results are fetched page by page.</span>
    </div>

    <!-- Error -->
    <div v-if="error" class="cs-error">
      <span class="text-red-400">Error: {{ error }}</span>
    </div>

    <!-- SearchBar -->
    <ContentSearchSearchBar
      v-model:search-input="searchInput"
      @search="doSearch"
    />

    <!-- SourceBar -->
    <ContentSearchSourceBar
      :static-sources="STATIC_SOURCES"
      :source-state="sourceState"
      :all-checked="allChecked"
      :ai-filter="aiFilter"
      :card-size="cardSize"
      :page-size="pageSize"
      :samples-open="samplesOpen"
      :samples-label="t('mv.samples.open')"
      :samples-hint="t('mv.samples.openHint')"
      @toggle-all="toggleAllSources"
      @toggle-source="toggleSource"
      @ai-filter="onAiFilter"
      @card-size="onCardSize"
      @page-size="onPageSizeChange"
      @toggle-samples="toggleSamples"
    />

    <!-- Work in progress.
         The server fans out to every selected site in parallel and answers only
         when the LAST one settles, so a slow or dead site holds the whole
         response. Until now nothing on screen said so: the results component
         renders no status at all, so 10-30 s of waiting looked like a dead
         button. Names the sites rather than saying "Loading", because WHICH one
         is slow is the useful part. -->
    <div v-if="loading" class="cs-search-status" role="status" aria-live="polite">
      <span class="cs-search-status-dot" aria-hidden="true"></span>
      <span>{{ t('mv.search.working', { sites: activeSourceNames }) }}</span>
    </div>

    <!-- Per-source failures.
         A quiet line, NOT a toast: a toast is gone in 4 s and the owner has to
         be able to read this after the fact. Rendered even when other sources
         returned results, which is the case that used to be completely silent. -->
    <div v-if="failedSources.length" class="cs-source-errors" role="status" aria-live="polite">
      <PhWarning :size="14" weight="fill" class="cs-source-errors-icon" />
      <ul class="cs-source-errors-list">
        <li
          v-for="s in failedSources"
          :key="s.id"
          class="cs-source-error"
          :data-source="s.id"
        >
          <span class="cs-source-error-site">{{ s.label }}</span>
          <span class="cs-source-error-sep" aria-hidden="true">—</span>
          <span class="cs-source-error-reason">{{ s.reason }}</span>
        </li>
      </ul>
    </div>

    <!-- Pagination Top -->
    <ContentSearchPagination
      position="top"
      :show="showPagination"
      :current-page="currentPage"
      :total-pages="totalPages"
      @page="goToPage"
    />

    <!-- Empty state. When every selected source failed, the honest sentence is
         the other one: "no matches" describes a query nobody answered, which is
         not what happened. -->
    <div v-if="!loading && pageItems.length === 0 && query" class="cs-empty">
      <template v-if="allSourcesFailed">{{ t('mv.search.allFailed') }}</template>
      <template v-else>{{ t('mv.search.empty', { query }) }}</template>
    </div>

    <!-- Idle. The results area is where the eye lands after the field, so it
         cannot be blank: a blank square reads as "broken", not as "not asked
         yet". Two words and one example is all it takes, and it is the only
         place on the page that says the library is searchable too — which is
         how the owner found out `video` and `photo` are answers here. -->
    <div v-else-if="!loading && !query" class="cs-idle" data-testid="cs-idle">
      <p class="cs-idle-title">{{ t('mv.search.idleTitle') }}</p>
      <p class="cs-idle-body">{{ t('mv.search.idleBody') }}</p>
    </div>

    <!-- Results (each card manages its own skeleton; navigation is paginated) -->
    <ContentSearchResults
      :loading="loading"
      :column-width="cardColumnWidth"
      :gap="10"
      :row-major="true"
      :page-items="shownItems"
      :page-size="pageSize"
      :current-page="shownPage"
      :phase="phase"
      :anim-variant="animVariant"
      :cat-colors="catColors"
      :source-labels="SOURCE_LABELS"
      :loaded-images="loadedImages"
      @select-card="showLightbox"
      @img-load="onImgLoad"
    />

    <!-- Pagination Bottom -->
    <ContentSearchPagination
      position="bottom"
      :show="showPagination"
      :current-page="currentPage"
      :total-pages="totalPages"
      @page="goToPage"
    />

    <!-- Sample browser (replaces the admin modal's manual-URL flow).
         Mounted BEFORE the JR dialog so that, if both are up, the smaller
         confirm dialog wins the shared 10010 layer in DOM order. -->
    <SearchSamplesOverlay
      v-if="samplesOpen"
      @close="closeSamples"
    />

    <!-- JR Download Mode Dialog (Wave F): 3+ файлов → «по одному» / «set» -->
    <ContentSearchJrDialog
      v-if="jrDialog"
      :file="jrDialog.file"
      :file-count="jrDialog.fileCount"
      @close="closeJrDialog"
      @confirm="confirmJrDownload"
    />
    <NotifyHost />
  </div>
</template>

<style scoped>
/* ── Container ── */
.cs-container {
  max-width: 1200px;
  margin: 0 auto;
  padding: 16px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* ── NHentai Warning ── */
.cs-nh-warning {
  background: #f59e0b;
  color: #fff;
  padding: 8px 14px;
  border-radius: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ── Error ── */
.cs-error {
  padding: 8px 14px;
  border-radius: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  background: rgba(239, 68, 68, 0.1);
}

/* ── Work in progress ──
   One line under the source bar: a pulsing dot plus the sites being waited on.
   Naming them is the point — the answer arrives only when the slowest source
   settles, so «which one» is the only actionable fact during the wait. */
.cs-search-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 0 4px;
  color: var(--text2, #999);
  font-size: 13px;
}

.cs-search-status-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--accent, #64b5f6);
  animation: cs-status-pulse 1.4s ease-in-out infinite;
}

@keyframes cs-status-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.35;
  }
}

/* ── Per-source failures ──
   Quiet by construction: a tinted plate with a 2px warning edge, not a red
   alert box, because one unreachable site among five is not an error state —
   it is a footnote on an answer that DID arrive. Body text stays in
   --text/--text2; the warning colour is an edge and an icon only, never small
   text. */
.cs-source-errors {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border-left: 2px solid var(--warning, #ffc107);
  border-radius: var(--radius-sm, 8px);
  background: color-mix(in srgb, var(--warning, #ffc107) 10%, transparent);
  font-size: 13px;
}

.cs-source-errors-icon {
  flex: 0 0 auto;
  color: var(--warning, #ffc107);
}

.cs-source-errors-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.cs-source-error {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
}

.cs-source-error-site {
  color: var(--text, #e0e0e0);
  font-weight: 600;
}

/* A dash rather than a colon: it separates the site from an incomplete
   sentence ("the site did not respond"), which a colon would grammatically
   promise and then fail to deliver. `aria-hidden` keeps the reading order the
   same two phrases a screen reader would expect without the punctuation. */
.cs-source-error-sep {
  color: var(--text2, #999);
}

.cs-source-error-reason {
  color: var(--text2, #999);
}

/* ── Empty ── */
.cs-empty {
  width: 100%;
  text-align: center;
  padding: 40px 16px;
  color: var(--text2, #888);
  font-size: 14px;
}

/* ── Idle ──
   The state before the first search. A quiet plate, not a filler: it occupies
   exactly the place the results will, so the page does not jump when the first
   answer lands, and it names the two meta tags that are otherwise invisible. */
.cs-idle {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 28px 20px;
  border: 1px dashed var(--border, #333);
  border-radius: var(--radius-md, 12px);
  background: color-mix(in srgb, var(--surface, #1a1a1a) 60%, transparent);
}

.cs-idle-title {
  margin: 0;
  font-family: var(--font-display, inherit);
  font-size: 15px;
  font-weight: 600;
  color: var(--text, #e0e0e0);
}

.cs-idle-body {
  margin: 0;
  max-width: 52ch;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text2, #999);
}

/* ── Phone ──
   The page gutter tightens and the inner scroll goes away: two scroll containers
   nested one inside the other is the classic phone trap — the swipe scrolls the
   results, stops at the end, and never reaches the paginator under them. One
   scroller (`.mv-main`) owns the gesture. */
@media (max-width: 599.98px) {
  .cs-container {
    padding: 10px 12px 24px;
    overflow-y: visible;
  }

  .cs-empty {
    padding: 24px 8px;
  }

  .cs-idle {
    padding: 20px 14px;
  }

  .cs-idle-title {
    font-size: 14px;
  }
}

/* ── Ultrawide (21:9) ── */
@media (min-width: 1400px) {
  .cs-container {
    max-width: 1400px;
  }
}

@media (min-width: 1800px) {
  .cs-container {
    max-width: 1700px;
  }
}

@media (min-width: 2400px) {
  .cs-container {
    max-width: 2200px;
  }
}

/* The pulse is the only animation this file adds, and it is decoration — the
   same fact is in the sentence beside it, so removing the motion removes
   nothing a reader needs. */
@media (prefers-reduced-motion: reduce) {
  .cs-search-status-dot {
    animation: none;
  }
}
</style>
