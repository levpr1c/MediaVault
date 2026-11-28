<script setup lang="ts">
/**
 * ComicsCatalogView — каталог комиксов (MediaVault, read-only).
 *
 * Сетка карточек из store: fetchComics() → GET /api/comics/list → голый массив
 * [{id, title, cover, created_at, source, page_count}]. Поле `tags` в ответе
 * ОТСУТСТВУЕТ (learnings F3, факт 1) — теги живут только в БД и отдаются через
 * admin-only /api/comics/metadata-export. Поэтому карточка показывает обложку,
 * title, page_count и source — «превью тегов» из плана невозможно без нового
 * бэкенд-поля (запрещено: MUST NOT трогать бэкенд).
 *
 * Обложка: `/api/thumbnail?path=${encodeURIComponent(cover)}` — живой эндпоинт
 * бэкенда (routes/media.py), SSRF-защищён, генерирует AVIF-миниатюры on demand и
 * работает всегда. Статический mount /thumbs регистрируется только при
 * существовании {media_dir}/thumbs (в проде его нет) — поэтому НЕ использовать.
 * cover = cover_path или первая страница.
 *
 * ── THE WALL'S LANGUAGE, NOT A SECOND PRODUCT (2026-11-25) ──────────────────
 * Owner: «возьми дизайн галереи на роуте mediavault за основу и примени идеи к
 * странице комиксов». Everything below is TRANSCRIBED from `views/gallery/ui/`
 * rather than invented, and the gallery itself is only READ (no file under
 * `views/gallery/` is edited):
 *
 *   ground      `GalleryBackground` is mounted as the catalogue's sibling — the same
 *               static vignette over `--v2c-bg`, inside the same `isolation:
 *               isolate` stacking wrapper, which is the mechanism that makes it
 *               visible at all (`.gv-stack`).
 *   chrome      the header is `GalleryChrome`'s card: 88% `--v2c-surface`, an 8%
 *               accent hairline, the two-layer `--v2c-shadow`, radius 13, the 8px
 *               rest drop under the header, and the win «away on the way down, back
 *               on the first upward pixel» from the SAME hook the gallery uses
 *               (`useGalleryChromeAutohide`).
 *   card        `GalleryTile`'s geometry: radius 8, `var(--border)` hairline, 88%
 *               surface, no resting shadow, hover = `scale: 1.02` + accent hairline
 *               + `0 2px 8px var(--v2c-shadow)`, focus ring 2px. The caption follows
 *               the SAME three `cardStyle` modes the wall uses — `simple` reveals on
 *               hover/focus, `card` keeps the strip, `below` drops it to a solid plate
 *               under the cover — read through the gallery's own reader
 *               (`useGalleryCardStyle`), so the settings switch keeps ONE reader.
 *   pager       `GalleryPagination`'s numbers: 30px targets, radius 12, the current
 *               page on `--v2c-primary-container`, the compact `⟨ 3 / 4 ⟩` form below
 *               860px, one centred pill — mounted ABOVE and BELOW the grid from one
 *               component over one `page` ref (`ComicsCatalogPager.vue`), plus the
 *               numeric jump field and the ten-page double chevrons the wall's pager
 *               grew on the same day.
 *   filters     one row in the chrome: a real search field over `title` (16px type so
 *               iOS never zooms), a period `<select>` and a four-state ordering
 *               `<select>`. Client-side over the array the endpoint already returns —
 *               no API change — and the pager counts the FILTERED set, never the raw
 *               one (`comicsCatalogFilter.ts` holds the arithmetic).
 *   empty       `GalleryEmptyState`'s language: display face on the heading, 12px
 *               variant prose, no card and no border around either. An empty FILTER
 *               result is its own state: it says which filter produced nothing and
 *               offers the way back, rather than rendering an empty grid.
 *   mobile      the gallery's own breakpoint (599.98px), safe-area insets, 44px
 *               targets and an opaque bar — `MobileChrome.css`'s rules, not a second
 *               set.
 *
 * NOT touched: `views/gallery/**`, `components/Lightbox*`, admin, settings, routers.
 * No new dependency; no Tailwind (this is not a Tailwind build).
 */
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsDownUp,
  PhArrowClockwise,
  PhBookBookmark,
  PhBooks,
  PhCalendarBlank,
  PhCaretDown,
  PhFunnelX,
  PhImageSquare,
  PhMagnifyingGlass,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import { useMediaVaultStore } from '../stores/useMediaVaultStore'
import { readShellAuth } from '../utils/shellAuth'
import { hasPerm } from '@/shared/perms'
import { isSfwMasked, revealFile } from '../../shared/sfw'
import SfwVeil from '../../shared/sfw/SfwVeil.vue'
import ComicViewerModal from '../components/ComicViewerModal.vue'
import GalleryBackground from '../views/gallery/ui/GalleryBackground.vue'
import { useGalleryCardStyle } from '../views/gallery/ui/use-gallery-card-style'
import { useGalleryChromeAutohide } from '../views/gallery/ui/use-gallery-chrome-autohide'
import { scrollParentOf } from '../views/gallery/ui/scroll-container'
import ComicsCatalogPager from './ComicsCatalogPager.vue'
import {
  filterComics,
  isCatalogRange,
  isCatalogSort,
  readCatalogPrefs,
  sortComics,
  writeCatalogPrefs,
} from './comicsCatalogFilter'
import type { CatalogRange, CatalogSort } from './comicsCatalogFilter'
import type { Comic } from '../stores/useMediaVaultStore'

const { t } = useI18n()
const store = useMediaVaultStore()
const retrying = ref(false)
/** Комикс, открытый в модальном ридере (null = модалка закрыта). */
const activeComic = ref<Comic | null>(null)

/* ── The wall's card-style setting, read by the wall's own reader ──────────────
 * `simple` is the default BEFORE the request lands, so the first paint is already
 * the mode a reader with no network would get — the same rule
 * `use-gallery-card-style.ts` states for the wall. */
const { cardStyle, ensureCardStyle } = useGalleryCardStyle()

/* ── The chrome's autohide, from the gallery's own hook ────────────────────────
 * The scroller is found by walking up from the bar, never by naming `.mv-main`
 * and never by reading the viewport, so this is one behaviour at every width. */
const chromeRoot = useTemplateRef<HTMLElement>('chromeRoot')
const { hidden: chromeHidden, reduceMotion } = useGalleryChromeAutohide(chromeRoot)

// ── Scan (admin-only): POST /api/comics/auto-fetch + polling /api/admin/scan-progress ──
// Роль читается из data-role на #app (templates/mediavault.html, pages.py `_mv_shell_auth`).
// `admin` здесь — ПРАВО, а не литерал роли: god это надмножество (`auth.py`), поэтому
// `role === 'admin'` прятал кнопку от владельца. Нет пейлоада шелла → скрыто (fail-closed).
// Контракт auto-fetch: {ok, async:true} | {ok, async:true, skipped:'scan_in_progress'}.
// Контракт scan-progress: {status,type,total_folders,folders_done,current_folder,error},
//   status ∈ 'idle' | 'scanning' | 'full_scan' | 'done' | 'error' (src/app/tasks/scan.py:50).
// computed, а не снимок на импорте модуля: шелл пере-рендерит data-атрибуты на
// каждый запрос, а ленивый чанк импортируется один раз на страницу.
const isAdmin = computed(() => {
  const shell = readShellAuth()
  return hasPerm(shell.role, shell.permissions, 'admin')
})
const scanBusy = ref(false)
/** current_folder во время скана (прогресс-строка). */
const scanInfo = ref('')
const scanDone = ref(false)
const scanError = ref<string | null>(null)
let pollTimer: ReturnType<typeof setInterval> | null = null
let doneTimer: ReturnType<typeof setTimeout> | null = null

interface ScanProgress {
  status: string
  current_folder?: string
  error?: string
}

async function readFetchError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

async function startScan(): Promise<void> {
  if (scanBusy.value) return
  scanBusy.value = true
  scanInfo.value = ''
  scanDone.value = false
  scanError.value = null
  try {
    const resp = await fetch('/api/comics/auto-fetch', { method: 'POST' })
    if (!resp.ok) throw new Error(await readFetchError(resp))
    const data = (await resp.json()) as { ok?: boolean; skipped?: string }
    if (data.skipped === 'scan_in_progress') {
      // Скан уже идёт (например, из Content Management) — сразу показываем его прогресс.
      startPoll()
      return
    }
    if (!data.ok) throw new Error(t('mv.catalog.scanFailed', 'Scan failed'))
    startPoll()
  } catch (err) {
    scanBusy.value = false
    scanError.value = err instanceof Error ? err.message : String(err)
  }
}

function startPoll(): void {
  stopPoll()
  pollTimer = setInterval(async () => {
    try {
      const resp = await fetch('/api/admin/scan-progress')
      if (!resp.ok) return
      const data = (await resp.json()) as ScanProgress
      scanInfo.value = data.current_folder ?? ''
      if (data.status === 'done' || data.status === 'idle') {
        stopPoll()
        scanBusy.value = false
        scanInfo.value = ''
        scanDone.value = true
        scheduleDoneClear()
        // Auto-fetch создаёт комиксы — обновляем каталог.
        void load()
      } else if (data.status === 'error') {
        stopPoll()
        scanBusy.value = false
        scanInfo.value = ''
        scanError.value = data.error || t('mv.catalog.scanFailed', 'Scan failed')
      }
    } catch {
      stopPoll()
      scanBusy.value = false
      scanInfo.value = ''
      scanError.value = t('mv.catalog.scanFailed', 'Scan failed')
    }
  }, 2000)
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function scheduleDoneClear(): void {
  if (doneTimer) clearTimeout(doneTimer)
  doneTimer = setTimeout(() => {
    scanDone.value = false
    doneTimer = null
  }, 4000)
}

onUnmounted(() => {
  stopPoll()
  if (doneTimer) {
    clearTimeout(doneTimer)
    doneTimer = null
  }
})

/* ── FILTER, ORDER, PAGE — ALL CLIENT-SIDE, OVER ONE ARRAY ─────────────────────
 * `/api/comics/list` returns the whole catalogue in one array (measured: 88 rows),
 * already `created_at DESC`, so there is nothing to ask the server for and no
 * parameter to add. The pipeline is `filtered → ordered → paged`, in that order,
 * because that is the only order in which the pager can be honest: its `pageCount`
 * divides the array the reader is actually looking at. The arithmetic itself lives
 * in `comicsCatalogFilter.ts` (pure, DOM-free, asserted directly); this block is
 * the wiring. 24 per page keeps one page to a screen or two of covers, the same
 * argument the wall ships a pager for instead of an infinite field.
 *
 * ORDERING AND PERIOD PERSIST; THE QUERY AND THE PAGE DO NOT. A reader who reloads
 * wants their catalogue, not the half-typed search that narrowed it to nothing.
 * Storage is the gallery's envelope (`views/gallery/core/store/prefs.ts`) at this
 * page's own scale — `{v: 1, sort, range}`, version guard wholesale, field guard
 * per field — and it lives in the pure module, never in the gallery's store.
 */
const PER_PAGE = 24
const page = ref(1)

const storedPrefs = readCatalogPrefs()
const titleQuery = ref('')
const rangeFilter = ref<CatalogRange>(storedPrefs.range)
const sortMode = ref<CatalogSort>(storedPrefs.sort)

/** The two selects' vocabularies, in the order they render. Labels are keys, not copies. */
const RANGE_OPTIONS: readonly { value: CatalogRange; key: string; fallback: string }[] = [
  { value: 'all', key: 'mv.catalog.dateAll', fallback: 'All time' },
  { value: 'week', key: 'mv.catalog.dateWeek', fallback: 'Past week' },
  { value: 'month', key: 'mv.catalog.dateMonth', fallback: 'Past month' },
  { value: 'year', key: 'mv.catalog.dateYear', fallback: 'Past year' },
]

const SORT_OPTIONS: readonly { value: CatalogSort; key: string; fallback: string }[] = [
  { value: 'newest', key: 'mv.catalog.sortNewest', fallback: 'Newest first' },
  { value: 'oldest', key: 'mv.catalog.sortOldest', fallback: 'Oldest first' },
  { value: 'title-asc', key: 'mv.catalog.sortTitleAsc', fallback: 'Title A–Z' },
  { value: 'title-desc', key: 'mv.catalog.sortTitleDesc', fallback: 'Title Z–A' },
]

const hasFilters = computed(
  () => titleQuery.value.trim() !== '' || rangeFilter.value !== 'all',
)

const filteredComics = computed(() =>
  filterComics(store.comics, titleQuery.value, rangeFilter.value),
)
const orderedComics = computed(() => sortComics(filteredComics.value, sortMode.value))
const pageCount = computed(() => Math.max(1, Math.ceil(orderedComics.value.length / PER_PAGE)))
const pagedComics = computed(() =>
  orderedComics.value.slice((page.value - 1) * PER_PAGE, page.value * PER_PAGE),
)

/**
 * The heading's readout. Unfiltered it is the collection's own size, because that is
 * what the reader is looking at; with a filter on it names both numbers, so the
 * sentence can never describe an array the grid is not showing.
 */
const countLabel = computed(() =>
  hasFilters.value
    ? t('mv.catalog.filteredCount', '{shown} of {total}', {
        named: { shown: filteredComics.value.length, total: store.comics.length },
      })
    : t('mv.catalog.count', '{n} comics', { named: { n: store.comics.length } }),
)

/**
 * An empty result is a RESULT, not an empty grid: it names the filter that produced
 * it. The period is deliberately NOT interpolated into these sentences — its label is
 * capitalised for the select and would read as a proper noun mid-sentence — and it
 * does not need to be: the select that carries it is still on screen directly above.
 */
const noMatchHint = computed(() => {
  const query = titleQuery.value.trim()
  if (query && rangeFilter.value !== 'all') {
    return t('mv.catalog.noMatchBoth', 'No comic title contains “{query}” in the selected period.', {
      named: { query },
    })
  }
  if (query) {
    return t('mv.catalog.noMatchQuery', 'No comic title contains “{query}”.', { named: { query } })
  }
  return t('mv.catalog.noMatchRange', 'No comics were added in the selected period.')
})

const searchInput = useTemplateRef<HTMLInputElement>('searchInput')

function clearSearch(): void {
  titleQuery.value = ''
  searchInput.value?.focus()
}

function clearFilters(): void {
  titleQuery.value = ''
  rangeFilter.value = 'all'
  sortMode.value = 'newest'
  searchInput.value?.focus()
}

/** `<select>` hands back a string, so the two unions are narrowed rather than cast. */
function onRangeChange(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return
  if (isCatalogRange(target.value)) rangeFilter.value = target.value
}

function onSortChange(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return
  if (isCatalogSort(target.value)) sortMode.value = target.value
}

/**
 * A page change. The current page is clamped here, not in the pager, so both strips
 * and the jump field share one rule. `scroll` is false for the ABOVE strip: a reader
 * can only press it while it is on screen, so moving the column would be the gallery's
 * recorded «хром всё равно съезжает немного» defect in catalogue form.
 */
function goToPage(next: number, scroll = true): void {
  const wanted = Number.isFinite(next) ? Math.round(next) : 1
  const clamped = Math.min(Math.max(wanted, 1), pageCount.value)
  if (clamped === page.value) return
  page.value = clamped
  if (scroll) scrollToTop()
}

/** The container's own top — the one number neither `offsetTop` nor `scrollIntoView`
 *  can taint while the bar is sticky (`scroll-container.ts` records the measurement). */
function scrollToTop(): void {
  const scroller = scrollParentOf(chromeRoot.value)
  if (scroller !== null) {
    scroller.scrollTop = 0
    return
  }
  chromeRoot.value?.scrollIntoView({ block: 'start' })
}

/* A filter or an ordering change invalidates the page number: page 4 of 12 is not
   page 4 of 2. Reset FIRST, then let the clamp below catch a count that shrank. */
watch([titleQuery, rangeFilter, sortMode], () => {
  page.value = 1
})

/* A shorter catalogue can leave the reader beyond the last page. */
watch(pageCount, (total) => {
  if (page.value > total) page.value = total
})

/* The two persisted settings, written through the same guarded envelope they are read
   with — a private-mode browser simply loses them for the session. */
watch([rangeFilter, sortMode], () => {
  writeCatalogPrefs({ sort: sortMode.value, range: rangeFilter.value })
})

function openComic(comic: Comic): void {
  activeComic.value = comic
}

/* ── SFW: THE COVER IS THE MASK, THE CARD IS THE REVEAL ───────────────────────
 * `comic.cover` IS a filesystem path (`cover_path`, else the first page), so the
 * shared reveal set keys on it directly — no synthetic label needed, and a
 * reveal of the same file in another surface answers for it too, because both
 * draw `'tile'`.
 *
 * The card is an `<article role="button">` with no nested control, so the first
 * activation lifts the plate and the second opens the reader — the same rule the
 * tag manager's cards follow. Both the click and the Enter/Space handlers go
 * through this one function, so a keyboard user cannot slip past the mask. The
 * plate is the passive `SfwVeil`; it never takes the pointer.
 */
function sfwMasked(comic: Comic): boolean {
  return isSfwMasked(comic.cover, 'tile')
}

function activateComic(comic: Comic): void {
  if (sfwMasked(comic)) {
    revealFile(comic.cover ?? '', 'tile')
    return
  }
  openComic(comic)
}

function coverUrl(comic: Comic): string | undefined {
  if (!comic.cover) return undefined
  return `/api/thumbnail?path=${encodeURIComponent(comic.cover)}`
}

function formatDate(value: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString()
}

async function load(): Promise<void> {
  retrying.value = true
  await store.fetchComics()
  retrying.value = false
}

onMounted(() => {
  void ensureCardStyle()
  if (store.comics.length === 0 && !store.loading && !store.error) {
    void load()
  }
})
</script>

<template>
  <!-- The gallery's stacking wrapper: `isolation` makes THIS box the stacking
       context the background's `z-index: -1` resolves against, exactly as
       `.gv-stack` does for the wall. Without it the opaque `.mv-shell` background
       paints over the ground and the catalogue looks like it has none. -->
  <div class="cc-stack">
    <GalleryBackground />

    <div class="cc-root">
      <!-- ── Chrome: the same card, the same two-row drop, the same autohide ── -->
      <div
        ref="chromeRoot"
        class="cc-chrome"
        :data-hidden="chromeHidden ? 'true' : 'false'"
        :data-motion="reduceMotion ? 'reduce' : undefined"
      >
        <div class="cc-head">
          <div class="cc-head-text">
            <h1 class="cc-h1">{{ t('mv.catalog.title', 'Comics') }}</h1>
            <span v-if="store.comics.length > 0" class="cc-count" aria-live="polite">
              {{ countLabel }}
            </span>
          </div>
          <div class="cc-head-actions">
            <button
              v-if="isAdmin"
              class="cc-icon-btn cc-scan"
              type="button"
              :disabled="scanBusy || store.loading || retrying"
              :title="t('mv.catalog.scan', 'Scan')"
              :aria-label="t('mv.catalog.scan', 'Scan')"
              @click="startScan"
            >
              <PhMagnifyingGlass :size="16" :class="{ 'cc-spin': scanBusy }" />
            </button>
            <button
              class="cc-icon-btn cc-refresh"
              type="button"
              :disabled="store.loading || retrying"
              :title="t('mv.catalog.refresh', 'Refresh')"
              :aria-label="t('mv.catalog.refresh', 'Refresh')"
              @click="load"
            >
              <PhArrowClockwise :size="16" :class="{ 'cc-spin': store.loading || retrying }" />
            </button>
          </div>
        </div>

        <!-- ── Scan: прогресс / результат ── -->
        <div v-if="scanBusy" class="cc-scan-status" role="status" aria-live="polite">
          <PhMagnifyingGlass :size="14" class="cc-scan-status-icon cc-spin" />
          <span>{{ t('mv.catalog.scanning', 'Scanning…') }}</span>
          <span v-if="scanInfo" class="cc-scan-folder">{{ scanInfo }}</span>
        </div>
        <p v-else-if="scanDone" class="cc-scan-status cc-scan-status--done" role="status" aria-live="polite">
          {{ t('mv.catalog.scanDone', 'Scan complete') }}
        </p>
        <p v-else-if="scanError" class="cc-scan-status cc-scan-status--error" role="status" aria-live="polite">
          {{ scanError }}
        </p>

        <!-- ── Filters: title, period, ordering — one row over the same grammar ──
             The search box is a real search field (`type="search"`, `inputmode="search"`,
             16px type so iOS never zooms the page), and the two `<select>`s are the
             platform's own pickers: at 360px a calendar popover has nowhere to go and a
             native picker has the whole screen, so the DATE filter is presets rather than
             two date inputs, and the ORDERING is one control with four states. -->
        <div class="cc-filters">
          <div class="cc-search">
            <PhMagnifyingGlass :size="15" class="cc-search-icon" aria-hidden="true" />
            <input
              ref="searchInput"
              v-model="titleQuery"
              class="cc-search-input"
              type="search"
              inputmode="search"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="search"
              :placeholder="t('mv.catalog.searchPlaceholder', 'Search by title')"
              :aria-label="t('mv.catalog.searchLabel', 'Search comics by title')"
              @keydown.escape="clearSearch"
            />
            <button
              v-if="titleQuery !== ''"
              class="cc-search-clear"
              type="button"
              :title="t('mv.catalog.clearSearch', 'Clear search')"
              :aria-label="t('mv.catalog.clearSearch', 'Clear search')"
              @click="clearSearch"
            >
              <PhX :size="14" aria-hidden="true" />
            </button>
          </div>

          <label class="cc-select">
            <PhCalendarBlank :size="14" class="cc-select-icon" aria-hidden="true" />
            <select
              class="cc-select-native"
              :value="rangeFilter"
              :aria-label="t('mv.catalog.filterDate', 'Period')"
              @change="onRangeChange"
            >
              <option v-for="option in RANGE_OPTIONS" :key="option.value" :value="option.value">
                {{ t(option.key, option.fallback) }}
              </option>
            </select>
            <PhCaretDown :size="12" class="cc-select-caret" aria-hidden="true" />
          </label>

          <label class="cc-select">
            <PhArrowsDownUp :size="14" class="cc-select-icon" aria-hidden="true" />
            <select
              class="cc-select-native"
              :value="sortMode"
              :aria-label="t('mv.catalog.sort', 'Order')"
              @change="onSortChange"
            >
              <option v-for="option in SORT_OPTIONS" :key="option.value" :value="option.value">
                {{ t(option.key, option.fallback) }}
              </option>
            </select>
            <PhCaretDown :size="12" class="cc-select-caret" aria-hidden="true" />
          </label>
        </div>
      </div>

      <!-- ── Загрузка: a skeleton on the cards' own geometry ── -->
      <div v-if="store.loading && store.comics.length === 0" class="cc-state" aria-busy="true">
        <div class="cc-grid cc-grid--skeleton">
          <div v-for="i in 12" :key="i" class="cc-card cc-card--skeleton">
            <div class="cc-cover cc-cover--skeleton" />
            <div class="cc-card-body">
              <div class="cc-line cc-line--title" />
              <div class="cc-line" />
            </div>
          </div>
        </div>
      </div>

      <!-- ── Ошибка: the empty state's language, with the way out ── -->
      <div v-else-if="store.error" class="cc-empty" role="status">
        <PhWarning :size="36" class="cc-empty-icon" />
        <h2 class="cc-empty__title">{{ t('mv.catalog.loadError', 'Failed to load comics') }}</h2>
        <p class="cc-empty__sub">{{ store.error }}</p>
        <button class="cc-empty__action" type="button" @click="load">
          {{ t('mv.catalog.retry', 'Retry') }}
        </button>
      </div>

      <!-- ── Пусто ── -->
      <div v-else-if="store.comics.length === 0" class="cc-empty" role="status">
        <PhBooks :size="36" class="cc-empty-icon" />
        <h2 class="cc-empty__title">{{ t('mv.catalog.empty', 'No comics yet') }}</h2>
        <p class="cc-empty__sub">
          {{ t('mv.catalog.emptyHint', 'Comics added in Content Management will appear here.') }}
        </p>
      </div>

      <!-- ── Ничего не найдено: a result, not an empty grid ──
           The filters are still on screen above, so this says WHICH ones produced an
           empty set and offers the way back — the same language as the states above. -->
      <div v-else-if="orderedComics.length === 0" class="cc-empty" role="status">
        <PhFunnelX :size="36" class="cc-empty-icon" />
        <h2 class="cc-empty__title">{{ t('mv.catalog.noMatch', 'Nothing matches') }}</h2>
        <p class="cc-empty__sub">{{ noMatchHint }}</p>
        <button class="cc-empty__action" type="button" @click="clearFilters">
          {{ t('mv.catalog.clearFilters', 'Clear filters') }}
        </button>
      </div>

      <!-- ── Сетка ── -->
      <template v-else>
        <!-- One pager ABOVE the grid, one below it. Both are the same component over
             the same `page` ref, so they cannot disagree; only the above one refuses to
             scroll, because a reader can only reach it while it is on screen. -->
        <div v-if="pageCount > 1" class="cc-pager-slot cc-pager-slot--above">
          <ComicsCatalogPager
            :page="page"
            :page-count="pageCount"
            placement="above"
            @go="(next) => goToPage(next, false)"
          />
        </div>

        <div class="cc-grid">
          <article
            v-for="comic in pagedComics"
            :key="comic.id"
            class="cc-card"
            :data-card-style="cardStyle"
            role="button"
            tabindex="0"
            :aria-label="comic.title || t('mv.catalog.untitled', 'Untitled')"
            :data-sfw-mask="sfwMasked(comic) ? 'true' : 'false'"
            @click="activateComic(comic)"
            @keydown.enter.prevent="activateComic(comic)"
            @keydown.space.prevent="activateComic(comic)"
          >
            <div class="cc-cover">
              <img
                v-if="coverUrl(comic)"
                :src="coverUrl(comic)"
                :alt="comic.title"
                loading="lazy"
                class="cc-cover-img"
              />
              <div v-else class="cc-cover-placeholder">
                <PhImageSquare :size="28" />
              </div>
              <!-- The plate. `.cc-cover` is the positioned box; the veil stays out
                   of the pointer's way and the card's own activation is the reveal. -->
              <SfwVeil v-if="sfwMasked(comic)" />
              <span v-if="comic.page_count > 0" class="cc-pages">
                {{ t('mv.catalog.pages', '{n} p.', { named: { n: comic.page_count } }) }}
              </span>
            </div>

            <!-- The strip. `simple` reveals it, `card` keeps it, `below` drops it
                 out of the cover onto a solid plate — the wall's three modes. -->
            <div class="cc-card-body">
              <h2 class="cc-card-title" :title="comic.title">
                {{ comic.title || t('mv.catalog.untitled', 'Untitled') }}
              </h2>
              <div class="cc-card-meta">
                <span v-if="comic.source" class="cc-meta-source">{{ comic.source }}</span>
                <span v-if="formatDate(comic.created_at)" class="cc-meta-date">
                  <PhBookBookmark :size="12" />
                  {{ formatDate(comic.created_at) }}
                </span>
              </div>
            </div>
          </article>
        </div>

        <!-- ── The strip below the grid: same component, scrolling seam ── -->
        <div v-if="pageCount > 1" class="cc-pager-slot cc-pager-slot--below">
          <ComicsCatalogPager
            :page="page"
            :page-count="pageCount"
            placement="below"
            @go="goToPage"
          />
        </div>
      </template>

      <!-- ── Модальный ридер ── -->
      <ComicViewerModal :comic="activeComic" @close="activeComic = null" />
    </div>
  </div>
</template>

<style scoped>
/* ─── The ground, and the stacking context that lets it show ───────────────────
   `GalleryBackground` is `position: fixed; z-index: -1` and the shell's `.mv-shell`
   has an opaque background, so the layer only paints when SOMETHING between it and
   the canvas is a stacking context — the same defect `.gv-stack` exists for. */
.cc-stack {
  position: relative;
  isolation: isolate;
  width: 100%;
  min-height: 100vh;
}

/* ─── The column ───
   Full-bleed, `.gv-main`'s 16px gutter, no max-width. The capped 1200px column is
   the generator of the dead bands the gallery's own rules forbid. */
.cc-root {
  position: relative;
  z-index: 1;
  padding: 16px;
  color: var(--v2c-on-surface, #e2e3ee);
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* The gallery's root-level answer to one real defect: `font-family` is inherited,
   but a `<button>` takes the UA's `font` shorthand, so the chain stops at every
   control. Bound here once for the whole subtree (`GalleryView.vue`'s rule). */
.cc-root :deep(button),
.cc-root :deep(input),
.cc-root :deep(select) {
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* ─── Chrome ───
   `GalleryChrome.css`, transcribed: sticky, an 8px drop from the scroller's top
   (the header's underside), radius 13, 88% surface, 8% accent hairline, the
   two-layer `--v2c-shadow`, `z-index: 1` so the cards cannot paint over it. The
   slide is the gallery's own 200ms + `--ease-out`, with the same `visibility`
   hand-off so the buttons leave the tab order when the bar is away. */
/* The gallery's chrome card carries 88% surface because it is a 41px silhouette that
   is mostly empty glass around controls. THIS bar carries a title and a count across
   the full column, and once it is pinned it lies directly over covers — at 88% they
   print through the heading (seen at 700px). So the fill is OPAQUE, which is the
   same call `MobileChrome.css` made for the phone's bar and for the same reason: a
   bar that carries text is a reading surface, not a frame. */
.cc-chrome {
  position: sticky;
  top: 8px;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
  padding: 6px 8px 6px 16px;
  background: var(--v2c-surface, #1a1c26);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 13px;
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
  transition:
    transform 200ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    visibility 0s linear 0s;
}

.cc-chrome[data-hidden='true'] {
  visibility: hidden;
  transform: translateY(calc(-100% - 16px));
  transition-delay: 0s, 200ms;
}

.cc-chrome[data-motion='reduce'] {
  transition: none;
}

.cc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
}

.cc-head-text {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.cc-h1 {
  margin: 0;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--v2c-on-surface, #e2e3ee);
}

.cc-count {
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.cc-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* A hairline control: the toolbar's `.gv-btn` treatment rather than a filled circle.
   A filled plate on a strip that is itself a plate is a control inside a control. */
.cc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: border-color 0.2s ease, color 0.2s ease;
}

.cc-icon-btn:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-on-surface, #e2e3ee);
}

.cc-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.cc-icon-btn:focus-visible,
.cc-card:focus-visible,
.cc-search-clear:focus-visible,
.cc-empty__action:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ─── Scan: статус ─── */
.cc-scan-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12px;
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cc-scan-status--done {
  color: var(--success, #66bb6a);
}

.cc-scan-status--error {
  color: var(--danger, #ef5350);
}

.cc-scan-folder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 60%;
}

.cc-scan-status-icon {
  flex-shrink: 0;
}

.cc-spin {
  animation: ccSpin 0.8s linear infinite;
}

@keyframes ccSpin {
  to { transform: rotate(360deg); }
}

/* ─── Filters ───
   One row of three controls, wrapping rather than shrinking: the search box is
   `flex: 1 1 200px` and the two selects are `flex: 0 0 auto`, so at 1440 they share
   one line and at 360 the search takes the first line and the two selects split the
   second. Nothing ever shrinks below its text, which is what keeps this row from
   scrolling sideways on a phone. */
.cc-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cc-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 200px;
  min-width: 0;
}

.cc-search-icon {
  position: absolute;
  left: 10px;
  color: var(--v2c-on-surface-variant, #9395a6);
  pointer-events: none;
}

/* `--input-bg` over `--input-border`: the pair this build already spends on its search
   field, declared in BOTH themes, so this is the same object as every other field
   rather than a fourth control style. */
.cc-search-input {
  width: 100%;
  min-height: 40px;
  box-sizing: border-box;
  padding: 0 36px 0 32px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  background: var(--input-bg);
  color: var(--v2c-on-surface, #e2e3ee);
  /* `max(16px, 1em)`: below 16px a phone zooms the whole page on focus, which would
     leave the grid scrolled sideways for the rest of the session. The floor is an
     absolute 16px because this build's root is 15px — a bare `1rem` guards nothing. */
  font-family: inherit;
  font-size: max(16px, 1em);
  appearance: none;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

/* The UA's own cancel button is a second clear affordance in a different style; the
   one in this row is ours, and it is the one that also clears the model. */
.cc-search-input::-webkit-search-cancel-button,
.cc-search-input::-webkit-search-decoration {
  appearance: none;
  display: none;
}

.cc-search-input::placeholder {
  color: var(--v2c-on-surface-variant, #9395a6);
  opacity: 0.75;
}

.cc-search-input:focus-visible {
  border-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
}

.cc-search-clear {
  position: absolute;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.cc-search-clear:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--v2c-on-surface, #e2e3ee);
}

/* ─── The two selects ───
   A native `<select>` dressed as a field: the platform's picker is the only control
   that behaves well at 360px (a calendar popover has nowhere to go, and a wheel is
   free), so the vocabulary is presets and the wrapper carries the frame. The icon in
   front says WHICH axis the field is — a date and an ordering arrow — because a value
   like "All time" does not name its own dimension. */
.cc-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 40px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  background: var(--input-bg);
  color: var(--v2c-on-surface, #e2e3ee);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.cc-select:focus-within {
  border-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
}

.cc-select-icon,
.cc-select-caret {
  flex: none;
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cc-select-native {
  max-width: 150px;
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  appearance: none;
  outline: none;
  cursor: pointer;
}

/* The popup is drawn by the platform, so its two colours are stated rather than
   inherited from a translucent box. */
.cc-select-native option {
  background: var(--v2c-surface, #1a1c26);
  color: var(--v2c-on-surface, #e2e3ee);
}

/* ─── The grid ───
   12px is the wall's own gap; the 180px floor is the `s` density width plus the
   room a two-line title needs. At 1440 that is 7 columns, at 390 it is 2. */
.cc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
}

/* ─── The card ───
   `GalleryTile.vue:1010`: radius 8, `var(--border)` hairline painted as an
   OUTLINE (so the grid's track is the card's outer box and the hover cannot nudge
   a neighbour), 88% surface, no resting shadow, hover = `scale: 1.02` + accent
   hairline + `0 2px 8px var(--v2c-shadow)`. No `backdrop-filter`: it is banned on
   every repeating surface in this build. */
.cc-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: none;
  outline: 1px solid var(--border, #333);
  outline-offset: -1px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  overflow: hidden;
  color: inherit;
  cursor: pointer;
  isolation: isolate;
  transition: scale 120ms ease-out, outline-color 0.2s ease, box-shadow 0.2s ease;
}

.cc-card:hover {
  scale: 1.02;
  outline-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 2px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
}

.cc-card:focus-visible {
  outline-color: var(--v2c-primary, #6366f1);
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--v2c-primary, #6366f1) 45%, transparent),
    0 2px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
}

.cc-cover {
  position: relative;
  /* Covers are manga-portrait; 3/4 is the catalogue's own proportion and is kept. */
  aspect-ratio: 3 / 4;
  background: var(--v2c-surface-container, #1e2030);
  overflow: hidden;
}

.cc-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: scale 0.2s ease;
}

.cc-card:hover .cc-cover-img {
  scale: 1.03;
}

.cc-cover-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cc-pages {
  position: absolute;
  /* TOP-right: the caption strip owns the bottom of the cover in `card`/`simple`,
     and a page count sitting in it collided with the date at every density. */
  right: 6px;
  top: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.68);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  z-index: 2;
}

/* ─── The caption strip — three modes, the wall's three modes ──────────────── */
.cc-card-body {
  position: absolute;
  inset: auto 0 0 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 20px 8px 6px;
  /* The scrim reaches zero at the top, so the strip dissolves into the cover
     instead of drawing a bar with a straight edge (`GalleryTile.vue`'s `.gv-meta`). */
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.78) 0%,
    rgba(0, 0, 0, 0.78) 78%,
    rgba(0, 0, 0, 0.46) 92%,
    rgba(0, 0, 0, 0) 100%
  );
}

.cc-card-title {
  margin: 0;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-weight: 600;
  font-size: 13px;
  line-height: 1.3;
  color: #fff;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cc-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.cc-meta-source {
  font-size: 11px;
  font-weight: 600;
  color: var(--v2c-on-primary-container, #d6d7ff);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cc-meta-date {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
  flex: none;
}

/* `card`: the base strip, stated (so the other two modes are greppable). */
.cc-card[data-card-style='card'] .cc-card-body {
  opacity: 1;
  transform: none;
}

/* `simple`: hidden at rest, revealed on hover AND on keyboard focus — the reveal
   hangs off the card itself, which is focusable, so `:focus-within` is a real
   question and not the recorded defect (non-focusable chips). 360ms / 3px is the
   wall's own timing, owner-set on 2026-10-14. */
.cc-card[data-card-style='simple'] .cc-card-body {
  opacity: 0;
  transform: translateY(3px);
  transition:
    opacity 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

.cc-card[data-card-style='simple']:hover .cc-card-body,
.cc-card[data-card-style='simple']:focus-within .cc-card-body {
  opacity: 1;
  transform: translateY(0);
}

/* `below`: OUT of the cover and onto the card's own solid plate — the `below`
   caption is never legible on a photograph, which is why the wall made it opaque. */
.cc-card[data-card-style='below'] .cc-card-body {
  position: static;
  padding: 8px;
  background: var(--v2c-surface, #1a1c26);
  opacity: 1;
  transform: none;
}

.cc-card[data-card-style='below'] .cc-card-title {
  color: var(--v2c-on-surface, #e2e3ee);
}

.cc-card[data-card-style='below'] .cc-meta-source {
  color: var(--v2c-primary, #6366f1);
}

.cc-card[data-card-style='below'] .cc-meta-date {
  color: var(--v2c-on-surface-variant, #9395a6);
}

/* ─── Empty / error — a heading and a line of prose, no card ─── */
.cc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px 16px;
  text-align: center;
}

.cc-empty-icon {
  color: var(--v2c-on-surface-variant, #9395a6);
}

.cc-empty__title {
  margin: 0;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 20px;
  font-weight: 700;
  color: var(--v2c-on-surface, #e2e3ee);
}

.cc-empty__sub {
  margin: 0;
  max-width: 420px;
  font-size: 12px;
  color: var(--v2c-on-surface-variant, #9395a6);
  overflow-wrap: anywhere;
}

.cc-empty__action {
  margin-top: 8px;
  min-height: 32px;
  padding: 6px 12px;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 4px;
  background: transparent;
  color: var(--v2c-on-surface, #e2e3ee);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.2s ease, color 0.2s ease;
}

.cc-empty__action:hover {
  border-color: var(--v2c-primary, #6366f1);
  color: var(--v2c-primary, #6366f1);
}

/* ─── Skeletons ─── */
.cc-grid--skeleton {
  pointer-events: none;
}

.cc-card--skeleton {
  outline-color: var(--border, #333);
  cursor: default;
}

.cc-card--skeleton .cc-card-body {
  position: static;
  padding: 8px;
  background: var(--v2c-surface, #1a1c26);
  gap: 6px;
}

.cc-cover--skeleton {
  background: linear-gradient(
    100deg,
    var(--v2c-surface-container, #1e2030) 40%,
    var(--v2c-surface-container-high, #262836) 50%,
    var(--v2c-surface-container, #1e2030) 60%
  );
  background-size: 200% 100%;
  animation: ccShimmer 1.2s infinite;
}

.cc-line {
  height: 10px;
  border-radius: 4px;
  background: var(--v2c-surface-container-high, #262836);
}

.cc-line--title {
  width: 70%;
  height: 12px;
}

@keyframes ccShimmer {
  to { background-position: -200% 0; }
}

/* ─── The pager seams ───
   The strip itself lives in `ComicsCatalogPager.vue` (both seams mount the same
   component over the same ref), so this file owns only the space around it: 12px above
   the grid, 16px below it — the wall's own `12px` gap and its pager's `16px` drop,
   transcribed. The pager's paint is not duplicated here: one owner, one stylesheet. */
.cc-pager-slot {
  display: flex;
  justify-content: center;
}

.cc-pager-slot--above {
  margin-bottom: 12px;
}

.cc-pager-slot--below {
  margin-top: 16px;
}

/* ─── Phone ───
   The gallery's own 599.98px breakpoint, its 44px targets and its opaque bar: at
   390 the chrome lies over the covers as soon as the page scrolls, so a
   translucent fill would print photographs through the title (`MobileChrome.css`
   measured exactly this). The pager's buttons grow to 44 as well. */
@media (max-width: 599.98px) {
  .cc-root {
    padding: 8px;
  }

  .cc-chrome {
    top: 0;
    padding: max(6px, env(safe-area-inset-top, 0px)) 8px 6px;
    /* OPAQUE, unlike the desktop 88% mix — see above. */
    background: var(--v2c-surface, #1a1c26);
  }

  .cc-h1 {
    font-size: 16px;
  }

  .cc-icon-btn {
    width: 44px;
    height: 44px;
  }

  /* The filters stack: the search takes the first line alone, the two presets split
     the second. 44px tall for the finger — including the field's clear button, which
     is 44 across rather than the desktop's 32. */
  .cc-search {
    flex: 1 1 100%;
  }

  .cc-search-input {
    min-height: 44px;
  }

  .cc-search-clear {
    width: 44px;
    height: 44px;
  }

  .cc-select {
    flex: 1 1 0;
    min-height: 44px;
    padding: 0 6px 0 8px;
  }

  .cc-select-native {
    max-width: 100%;
    font-size: 12px;
  }

  .cc-grid {
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 8px;
  }

  .cc-empty__action {
    min-height: 44px;
  }
}

/* ─── reduced motion ───
   Five motions live here: the skeleton shimmer (1.2s infinite), the spinner, the
   card's hover scale, the cover's hover zoom, the caption reveal and the chrome
   slide. All are gated, in one block, because one block is what the project asks
   for — and the transform is nulled alongside the transition, otherwise the card
   would still jump to 1.02 with no easing. */
@media (prefers-reduced-motion: reduce) {
  .cc-spin,
  .cc-cover--skeleton {
    animation: none;
  }

  .cc-card,
  .cc-cover-img,
  .cc-chrome,
  .cc-icon-btn,
  .cc-card-body,
  .cc-search-input,
  .cc-search-clear,
  .cc-select,
  .cc-empty__action {
    transition: none;
  }

  .cc-card:hover {
    scale: none;
  }

  .cc-card:hover .cc-cover-img {
    scale: none;
  }

  .cc-card[data-card-style='simple'] .cc-card-body {
    transform: none;
  }
}
</style>
