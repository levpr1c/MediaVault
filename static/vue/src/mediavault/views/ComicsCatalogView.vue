<script setup lang="ts">
/**
 * ComicsCatalogView — каталог комиксов (MediaVault, read-only).
 *
 * Сетка карточек из store: fetchComics() → GET /api/comics/list →
 * [{id, title, cover, created_at, source, page_count, language}]. Поле `language`
 * бэкенд выводит из существующих `comics.tags` + `comics.source`
 * (`services/comic_language.py`): `russian` | `english` | `other`. Обложка идёт
 * через `/api/thumbnail?path=...` (SSRF-защищённый эндпоинт, AVIF on demand).
 *
 * ── OBSIDIAN ON THE COMICS ROUTE ─────────────────────────────────────────────
 * The owner asked for the gallery's current Obsidian look on this page too. The
 * route therefore stamps `data-gv-theme="obsidian"` on <html> for its lifetime
 * (the same attribute `views/gallery/GalleryView.vue` writes), which activates
 * the additive palette in `mediavault/style.css` for the shell, header and
 * ground. The `.cc-stack` wrapper also gets the same `--v2c-*`/`--ob-*` token
 * cascade the gallery's `.gv-stack` gets, so `ComicsCatalogPager.vue` (which
 * still reads the `--v2c-*` contract) turns monochrome without being rewritten.
 * No gallery layout rule is inherited: `.gv-*` selectors never match here.
 *
 * ── FILTERS: TITLE + LANGUAGE + ORDERING ────────────────────────────────────
 * The date-period filter is gone (owner: «непонятно/не нужно»). In its place is
 * a LANGUAGE filter with four states (all / Russian / English / Other), next to
 * the four-state ordering selector. Both are custom on-page dropdowns
 * (`CatalogDropdown.vue` — ARIA combobox/listbox, keyboard, click-outside,
 * motion-v spring gated by useReducedMotion) instead of native `<select>`s.
 * Filtering and ordering are client-side over the whole array the endpoint
 * already returns; the pager counts the FILTERED set (`comicsCatalogFilter.ts`).
 *
 * ── ROWS × COLUMNS + ASPECT-AWARE FIXED COLUMNS ─────────────────────────────
 * The owner reported that 24 covers per page was wrong on a wide monitor and
 * fixed the page rule: every page before the last must be completely packed
 * with full rows; only the last page may end with a short row (never stretched).
 * A page is therefore 10 rows × the viewport's FIXED columns
 * (`catalogPageSize`). Columns grow monotonically with BOTH width and aspect:
 *   2 (phone) → 3 (600) → 4 (768, portrait tablet) → 5 (1100, 4:3) →
 *   6 (1100 & 16:10) → 7 (1280 & 16:9) → 8 (1400 & 18:9, or 1600 wide) →
 *   10 (1800 & 21:9, including 32:9), mirrored in `CATALOG_COLUMN_QUERIES`.
 * Each aspect step is width-gated so a short ultrawide window never squeezes
 * microscopic covers, and `.cc-root` is capped + centred (1760px) so past that
 * width the gutters grow while the card measure does not. No JS viewport-width
 * (`innerWidth`) read anywhere.
 *
 * ── THE WALL'S LANGUAGE, NOT A SECOND PRODUCT ──────────────────────────────
 * Chrome, cards, pager and empty states follow the gallery's Obsidian branch:
 * ground from `GalleryBackground` inside an isolated `.cc-stack`, the same
 * chrome autohide hook, the same `cardStyle` reader, monochrome 1px hairlines,
 * radius 8 cards / 4 chips, 2px focus rings, and a single reduced-motion gate.
 *
 * NOT touched: `views/gallery/**`, `components/Lightbox*`, admin, settings, routers.
 */
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowsDownUp,
  PhArrowClockwise,
  PhBookBookmark,
  PhBooks,
  PhFunnelX,
  PhImageSquare,
  PhMagnifyingGlass,
  PhTranslate,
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
import { scrollSourceOf } from '../views/gallery/ui/scroll-container'
import ComicsCatalogPager from './ComicsCatalogPager.vue'
import CatalogDropdown from './CatalogDropdown.vue'
import {
  CATALOG_COLUMN_QUERIES,
  catalogPageSize,
  columnsForMedia,
  comicLanguage,
  filterComics,
  isCatalogLanguage,
  isCatalogSort,
  readCatalogPrefs,
  sortComics,
  writeCatalogPrefs,
} from './comicsCatalogFilter'
import type { CatalogLanguage, CatalogSort } from './comicsCatalogFilter'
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
 * `/api/comics/list` returns the whole catalogue in one array, already
 * `created_at DESC`. Pipeline: `filtered → ordered → paged`. The arithmetic lives
 * in `comicsCatalogFilter.ts` (pure, DOM-free, asserted directly); this block is
 * the wiring.
 *
 * LANGUAGE AND ORDERING PERSIST; THE QUERY AND THE PAGE DO NOT. A reader who reloads
 * wants their catalogue, not the half-typed search that narrowed it to nothing.
 * Storage is the gallery's envelope at this page's own scale —
 * `{v: 1, sort, language}` — version guard wholesale, field guard per field —
 * and it lives in the pure module, never in the gallery's store.
 */
/* Target columns mirror the CSS media queries so the page slice is rows × cols:
   every non-final page is fully packed with complete rows. Columns themselves
   stay FIXED per breakpoint; the last page may end with a short row and its
   cards keep the same width (no stretching). */
const targetColumns = ref<number>(
  columnsForMedia((q) =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(q).matches
      : false,
  ),
)
const pageSize = computed(() => catalogPageSize(targetColumns.value))
const page = ref(1)

const storedPrefs = readCatalogPrefs()
const titleQuery = ref('')
const languageFilter = ref<CatalogLanguage>(storedPrefs.language)
const sortMode = ref<CatalogSort>(storedPrefs.sort)

/**
 * The dropdowns' vocabularies, in render order. Labels are i18n keys, not copies:
 * the new keys fall back to English until the locale JSON is updated.
 */
const languageOptions = computed<readonly { value: CatalogLanguage; label: string }[]>(() => [
  { value: 'all', label: t('mv.catalog.languageAll', 'All languages') },
  { value: 'russian', label: t('mv.catalog.languageRussian', 'Russian') },
  { value: 'english', label: t('mv.catalog.languageEnglish', 'English') },
  { value: 'other', label: t('mv.catalog.languageOther', 'Other') },
])

const sortOptions = computed<readonly { value: CatalogSort; label: string }[]>(() => [
  { value: 'newest', label: t('mv.catalog.sortNewest', 'Newest first') },
  { value: 'oldest', label: t('mv.catalog.sortOldest', 'Oldest first') },
  { value: 'title-asc', label: t('mv.catalog.sortTitleAsc', 'Title A–Z') },
  { value: 'title-desc', label: t('mv.catalog.sortTitleDesc', 'Title Z–A') },
])

const hasFilters = computed(
  () => titleQuery.value.trim() !== '' || languageFilter.value !== 'all',
)

const filteredComics = computed(() =>
  filterComics(store.comics, titleQuery.value, languageFilter.value),
)
const orderedComics = computed(() => sortComics(filteredComics.value, sortMode.value))
const pageCount = computed(() =>
  Math.max(1, Math.ceil(orderedComics.value.length / pageSize.value)),
)
const pagedComics = computed(() =>
  orderedComics.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value),
)
const gridColumns = computed(() => targetColumns.value)
const skeletonColumns = computed(() => targetColumns.value)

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

/** An empty result names the filter that produced it and offers the way back. */
const noMatchHint = computed(() => {
  const query = titleQuery.value.trim()
  if (query && languageFilter.value !== 'all') {
    return t(
      'mv.catalog.noMatchQueryLanguage',
      'No comic title contains “{query}” in the selected language.',
      { named: { query } },
    )
  }
  if (query) {
    return t('mv.catalog.noMatchQuery', 'No comic title contains “{query}”.', { named: { query } })
  }
  return t('mv.catalog.noMatchLanguage', 'No comics in the selected language.')
})

const searchInput = useTemplateRef<HTMLInputElement>('searchInput')

function clearSearch(): void {
  titleQuery.value = ''
  searchInput.value?.focus()
}

function clearFilters(): void {
  titleQuery.value = ''
  languageFilter.value = 'all'
  sortMode.value = 'newest'
  searchInput.value?.focus()
}

/** Dropdowns emit strings; the two unions are narrowed rather than cast. */
function onLanguageChange(value: string): void {
  if (isCatalogLanguage(value)) languageFilter.value = value
}

function onSortChange(value: string): void {
  if (isCatalogSort(value)) sortMode.value = value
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
  const source = scrollSourceOf(chromeRoot.value)
  if (source !== null) {
    source.reset()
    return
  }
  chromeRoot.value?.scrollIntoView({ block: 'start' })
}

/* A filter or an ordering change invalidates the page number: page 4 of 12 is not
   page 4 of 2. Reset FIRST, then let the clamp below catch a count that shrank. */
watch([titleQuery, languageFilter, sortMode], () => {
  page.value = 1
})

/* A shorter catalogue can leave the reader beyond the last page. */
watch(pageCount, (total) => {
  if (page.value > total) page.value = total
})

/* The viewport's column count can change (resize / monitor switch): the page
   size follows, so start over rather than land halfway through a different
   slice of the catalogue. */
watch(targetColumns, () => {
  page.value = 1
})

let columnMedia: MediaQueryList[] = []

function syncTargetColumns(): void {
  targetColumns.value = columnsForMedia((q) => {
    const list = columnMedia.find((mql) => mql.media === q)
    return list?.matches === true
  })
}

/* The two persisted settings, written through the same guarded envelope they are read
   with — a private-mode browser simply loses them for the session. */
watch([languageFilter, sortMode], () => {
  writeCatalogPrefs({ sort: sortMode.value, language: languageFilter.value })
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

function languageLabel(comic: Comic): string {
  const language = comicLanguage(comic)
  if (language === 'russian') return t('mv.catalog.languageRussian', 'Russian')
  if (language === 'english') return t('mv.catalog.languageEnglish', 'English')
  return t('mv.catalog.languageOther', 'Other')
}

async function load(): Promise<void> {
  retrying.value = true
  await store.fetchComics()
  retrying.value = false
}

/* Obsidian restyle scoped to the comics route, mirroring
   `views/gallery/GalleryView.vue`: the attribute on <html> turns the shell,
   header and `GalleryBackground` ground monochrome, and the `.cc-stack` token
   cascade in `mediavault/style.css` repaints the pager too. */
onMounted(() => {
  document.documentElement.dataset.gvTheme = 'obsidian'
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    columnMedia = CATALOG_COLUMN_QUERIES.map((entry) => window.matchMedia(entry.query))
    for (const list of columnMedia) list.addEventListener?.('change', syncTargetColumns)
    syncTargetColumns()
  }
  void ensureCardStyle()
  if (store.comics.length === 0 && !store.loading && !store.error) {
    void load()
  }
})

onBeforeUnmount(() => {
  for (const list of columnMedia) list.removeEventListener?.('change', syncTargetColumns)
  columnMedia = []
  delete document.documentElement.dataset.gvTheme
})
</script>

<template>
  <!-- The gallery's stacking wrapper: `isolation` makes THIS box the stacking
       context the background's `z-index: -1` resolves against, exactly as
       `.gv-stack` does for the wall. -->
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

        <!-- ── Filters: title, language, ordering — one row over the same grammar ──
             A real search field (16px type so iOS never zooms), then two custom
             on-page dropdowns (`CatalogDropdown`), never native pickers. -->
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

          <CatalogDropdown
            class="cc-filter-select"
            test-id="catalog-language-filter"
            :model-value="languageFilter"
            :options="languageOptions"
            :label="t('mv.catalog.filterLanguage', 'Language')"
            :icon="PhTranslate"
            @update:model-value="onLanguageChange"
          />

          <CatalogDropdown
            class="cc-filter-select"
            test-id="catalog-sort-filter"
            align="end"
            :model-value="sortMode"
            :options="sortOptions"
            :label="t('mv.catalog.sort', 'Order')"
            :icon="PhArrowsDownUp"
            @update:model-value="onSortChange"
          />
        </div>
      </div>

      <!-- ── Загрузка: a skeleton on the cards' own geometry ── -->
      <div v-if="store.loading && store.comics.length === 0" class="cc-state" aria-busy="true">
        <div class="cc-grid cc-grid--skeleton" :style="{ '--cc-cols': skeletonColumns }">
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

      <!-- ── Ничего не найдено: a result, not an empty grid ── -->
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
        <div v-if="pageCount > 1" class="cc-pager-slot cc-pager-slot--above">
          <ComicsCatalogPager
            :page="page"
            :page-count="pageCount"
            placement="above"
            @go="(next) => goToPage(next, false)"
          />
        </div>

        <div class="cc-grid" :style="{ '--cc-cols': gridColumns }">
          <article
            v-for="comic in pagedComics"
            :key="comic.id"
            class="cc-card"
            :data-card-style="cardStyle"
            :data-language="comicLanguage(comic)"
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
              <SfwVeil v-if="sfwMasked(comic)" />
              <span class="cc-lang">{{ languageLabel(comic) }}</span>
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
/* ─── The ground, and the stacking context that lets it show ─────────────────── */
.cc-stack {
  position: relative;
  isolation: isolate;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
}

/* ─── The column ───
   One capped, centred measure for chrome, wall and pagers: 1760px is
   10 × 162px of cover + 9 × 12px gaps + 2 × 16px gutters, so 10 columns never
   stretch into 380px covers on a 32:9 display. Above 1760px the gutters grow
   symmetrically while every card keeps its width — chrome and pagers stay
   aligned with the grid. `.gv-main`'s 16px gutter is kept. */
.cc-root {
  --cc-max: 1760px;
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  width: 100%;
  max-width: var(--cc-max);
  margin-inline: auto;
  padding: 16px;
  color: var(--ob-ink, #d8dbe0);
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* Bound once for the subtree: buttons/inputs take the UA font shorthand otherwise. */
.cc-root :deep(button),
.cc-root :deep(input),
.cc-root :deep(select) {
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* ─── Chrome ───
   Obsidian: opaque `.cc-well` plate (a bar carrying text must not print covers
   through its heading), a crisp 1px `--ob-rule` hairline, radius 13 like the
   gallery chrome, and the shared two-layer shadow. */
.cc-chrome {
  position: sticky;
  top: 8px;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
  padding: 6px 8px 6px 16px;
  background: var(--ob-well, #17191d);
  border: 1px solid var(--ob-rule, #3b3f46);
  border-radius: 13px;
  box-shadow:
    0 1px 2px var(--ob-shadow, rgba(0, 0, 0, 0.65)),
    0 4px 8px var(--ob-shadow, rgba(0, 0, 0, 0.65));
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
  min-width: 0;
  overflow-wrap: break-word;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ob-ink-bright, #f2f4f6);
}

.cc-count {
  color: var(--ob-muted, #8a8f98);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.cc-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* A hairline control: square-ish 8px, monochrome, accent wash on hover. */
.cc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--ob-rule-soft, color-mix(in srgb, #3b3f46 55%, transparent));
  border-radius: 8px;
  background: transparent;
  color: var(--ob-muted, #8a8f98);
  cursor: pointer;
  transition: border-color 0.2s ease, color 0.2s ease, background-color 0.2s ease;
}

@media (hover: hover) {
  .cc-icon-btn:hover:not(:disabled) {
    border-color: var(--ob-muted, #8a8f98);
    background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
    color: var(--ob-ink-bright, #f2f4f6);
  }
}

.cc-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

/* Focus rings appear instantly — no interpolation on the outline itself. */
.cc-icon-btn:focus-visible,
.cc-card:focus-visible,
.cc-search-clear:focus-visible,
.cc-empty__action:focus-visible {
  outline: 2px solid var(--ob-focus, #d8dbe0);
  outline-offset: 2px;
  transition: none;
}

/* ─── Scan: статус ─── */
.cc-scan-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12px;
  color: var(--ob-muted, #8a8f98);
}

.cc-scan-status--done {
  color: var(--ob-ink, #d8dbe0);
}

.cc-scan-status--error {
  color: var(--ob-ink-bright, #f2f4f6);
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
   One row of three controls, wrapping rather than shrinking. */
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
  color: var(--ob-muted, #8a8f98);
  pointer-events: none;
}

.cc-search-input {
  width: 100%;
  min-height: 40px;
  box-sizing: border-box;
  padding: 0 36px 0 32px;
  border: 1px solid var(--ob-rule, #3b3f46);
  border-radius: 8px;
  background: var(--ob-ground, #050506);
  color: var(--ob-ink, #d8dbe0);
  /* max(16px, 1em): below 16px a phone zooms the page on focus. */
  font-family: inherit;
  font-size: max(16px, 1em);
  appearance: none;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.cc-search-input::-webkit-search-cancel-button,
.cc-search-input::-webkit-search-decoration {
  appearance: none;
  display: none;
}

.cc-search-input::placeholder {
  color: var(--ob-muted, #8a8f98);
  opacity: 0.8;
}

.cc-search-input:focus-visible {
  border-color: var(--ob-focus, #d8dbe0);
  box-shadow: 0 0 0 2px var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
  transition: none;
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
  border-radius: 4px;
  background: transparent;
  color: var(--ob-muted, #8a8f98);
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

@media (hover: hover) {
  .cc-search-clear:hover {
    background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
    color: var(--ob-ink-bright, #f2f4f6);
  }
}

/* The dropdowns are CatalogDropdown's own; the view only gives them their
   flex slot in the row. */
.cc-filter-select {
  flex: 0 0 auto;
}

/* ─── The wall ───
   Deterministic FIXED columns from the viewport's WIDTH + ASPECT RATIO, never
   auto-fill and never a JS viewport-width read. Base is the phone (2); the
   queries widen monotonically with both width and aspect: portrait tablets
   get 4, 4:3 gets 5, 16:10 gets 6, 16:9 gets 7–8, 18:9 gets 8, and 21:9 /
   32:9 gets 10 once there is width for it. Above `.cc-root`'s 1760px cap the
   card width stops growing, so ultrawides gain symmetrical gutters instead of
   giant covers or microscopic columns.

   The same queries, in the same order, live in `comicsCatalogFilter.ts`
   (`CATALOG_COLUMN_QUERIES`) only to size a page as rows × columns, so every
   page before the last is completely packed with full rows; the last page
   keeps these same fixed columns and cards (its final row is intentionally
   short, not stretched). */
.cc-grid {
  display: grid;
  --cc-cols: 2;
  grid-template-columns: repeat(var(--cc-cols), minmax(0, 1fr));
  gap: 12px;
}

/* 21:9 and wider (32:9 included): 10 columns, capped at ~162px of cover. */
@media (min-width: 1800px) and (min-aspect-ratio: 21/9) {
  .cc-grid {
    --cc-cols: 10;
  }
}

/* Wide 4:3 / 16:10 / 16:9 / 18:9 desktops: 8 columns. */
@media (min-width: 1600px) {
  .cc-grid {
    --cc-cols: 8;
  }
}

/* 18:9 / 2:1 from 1400px: 8 columns, ~160px of cover. */
@media (min-width: 1400px) and (min-aspect-ratio: 18/9) {
  .cc-grid {
    --cc-cols: 8;
  }
}

/* 16:9 from 1280px: 7 columns, ~168px of cover. */
@media (min-width: 1280px) and (min-aspect-ratio: 16/9) {
  .cc-grid {
    --cc-cols: 7;
  }
}

/* 16:10 from 1100px: 6 columns (short 21:9 windows stay here too, not 10). */
@media (min-width: 1100px) and (min-aspect-ratio: 16/10) {
  .cc-grid {
    --cc-cols: 6;
  }
}

/* 4:3 / portrait desktops: 5 columns from 1100px (1024×768 stays at 4). */
@media (min-width: 1100px) {
  .cc-grid {
    --cc-cols: 5;
  }
}

/* Portrait tablet (768×1024) and small landscape: 4 columns. */
@media (min-width: 768px) {
  .cc-grid {
    --cc-cols: 4;
  }
}

/* Large phone / small tablet: 3 columns. */
@media (min-width: 600px) {
  .cc-grid {
    --cc-cols: 3;
  }
}

/* ─── The card ───
   Obsidian: radius 8, 1px `--ob-rule` hairline as outline (no layout shift),
   `.cc-well` at 88%, no resting shadow, hover = scale 1.02 + silver hairline +
   one shadow. Each card is its own inline-size container, so the caption strip
   adapts to the card's ACTUAL width (not the viewport's) on a 320px phone or a
   short ultrawide window. No backdrop blur (banned on repeating surfaces). */
.cc-card {
  container: comic-card / inline-size;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: none;
  outline: 1px solid var(--ob-rule, #3b3f46);
  outline-offset: -1px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--ob-well, #17191d) 88%, transparent);
  overflow: hidden;
  color: inherit;
  cursor: pointer;
  isolation: isolate;
  transition: scale 120ms ease-out, outline-color 0.2s ease, box-shadow 0.2s ease;
}

@media (hover: hover) {
  .cc-card:hover {
    scale: 1.02;
    outline-color: var(--ob-accent, #d8dbe0);
    box-shadow: 0 2px 8px var(--ob-shadow, rgba(0, 0, 0, 0.65));
  }
}

.cc-card:focus-visible {
  outline-color: var(--ob-focus, #d8dbe0);
  box-shadow:
    0 0 0 3px var(--ob-accent-wash, rgba(216, 219, 224, 0.12)),
    0 2px 8px var(--ob-shadow, rgba(0, 0, 0, 0.65));
  transition: none;
}

.cc-cover {
  position: relative;
  /* Covers are manga-portrait; 3/4 is the catalogue's own proportion and is kept. */
  aspect-ratio: 3 / 4;
  /* Still read through the `--v2c-*` contract (mapped to `--ob-well` by the
     `.cc-stack` Obsidian cascade); kept as a fallback read so the protected-token
     snapshot does not lose its only consumer for this token. */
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

@media (hover: hover) {
  .cc-card:hover .cc-cover-img {
    scale: 1.03;
  }
}

.cc-cover-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ob-muted, #8a8f98);
}

/* Monochrome language tag on the cover — the same 4px chip geometry and
   12% accent wash the gallery's Obsidian chips wear. */
.cc-lang {
  position: absolute;
  left: 6px;
  top: 6px;
  max-width: calc(100% - 60px);
  padding: 2px 6px;
  border: 0.5px solid var(--ob-rule, #3b3f46);
  border-radius: 4px;
  background: var(--ob-scrim-strong, rgba(5, 5, 6, 0.92));
  color: var(--ob-ink, #d8dbe0);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  z-index: 2;
}

.cc-pages {
  position: absolute;
  right: 6px;
  top: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--ob-scrim, rgba(5, 5, 6, 0.72));
  color: var(--ob-ink-bright, #f2f4f6);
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
  background: linear-gradient(
    to top,
    var(--ob-scrim-strong, rgba(5, 5, 6, 0.92)) 0%,
    var(--ob-scrim, rgba(5, 5, 6, 0.72)) 78%,
    var(--ob-preview, rgba(5, 5, 6, 0.55)) 92%,
    transparent 100%
  );
}

.cc-card-title {
  margin: 0;
  min-width: 0;
  overflow-wrap: break-word;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-weight: 600;
  font-size: 13px;
  line-height: 1.3;
  color: var(--ob-ink-bright, #f2f4f6);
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
  min-width: 0;
  padding: 1px 6px;
  border: 0.5px solid var(--ob-rule-soft, color-mix(in srgb, #3b3f46 55%, transparent));
  border-radius: 4px;
  background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
  color: var(--ob-ink, #d8dbe0);
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cc-meta-date {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: color-mix(in srgb, var(--ob-ink, #d8dbe0) 72%, transparent);
  white-space: nowrap;
  flex: none;
}

.cc-card[data-card-style='card'] .cc-card-body {
  opacity: 1;
  transform: none;
}

.cc-card[data-card-style='simple'] .cc-card-body {
  opacity: 0;
  transform: translateY(3px);
  transition:
    opacity 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 360ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

@media (hover: hover) {
  .cc-card[data-card-style='simple']:hover .cc-card-body {
    opacity: 1;
    transform: translateY(0);
  }
}

.cc-card[data-card-style='simple']:focus-within .cc-card-body {
  opacity: 1;
  transform: translateY(0);
}

/* Narrow cell (320px phone, short 21:9 window): tighten the strip and drop
   the date so the title and source chip stay legible, driven by the card's own
   inline size rather than the viewport's. */
@container comic-card (max-width: 165px) {
  .cc-card-body {
    padding: 16px 6px 6px;
  }

  .cc-card-title {
    font-size: 12px;
  }

  .cc-meta-date {
    display: none;
  }
}

.cc-card[data-card-style='below'] .cc-card-body {
  position: static;
  padding: 8px;
  background: var(--ob-well, #17191d);
  opacity: 1;
  transform: none;
}

.cc-card[data-card-style='below'] .cc-card-title {
  color: var(--ob-ink, #d8dbe0);
}

.cc-card[data-card-style='below'] .cc-meta-source {
  color: var(--ob-ink, #d8dbe0);
}

.cc-card[data-card-style='below'] .cc-meta-date {
  color: var(--ob-muted, #8a8f98);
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
  color: var(--ob-muted, #8a8f98);
}

.cc-empty__title {
  margin: 0;
  min-width: 0;
  overflow-wrap: break-word;
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', system-ui, sans-serif);
  font-size: 20px;
  font-weight: 700;
  color: var(--ob-ink-bright, #f2f4f6);
}

.cc-empty__sub {
  margin: 0;
  max-width: 420px;
  font-size: 12px;
  color: var(--ob-muted, #8a8f98);
  overflow-wrap: anywhere;
}

.cc-empty__action {
  margin-top: 8px;
  min-height: 32px;
  padding: 6px 12px;
  border: 1px solid var(--ob-rule, #3b3f46);
  border-radius: 4px;
  background: transparent;
  color: var(--ob-ink, #d8dbe0);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.2s ease, color 0.2s ease, background-color 0.2s ease;
}

@media (hover: hover) {
  .cc-empty__action:hover {
    border-color: var(--ob-focus, #d8dbe0);
    background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
    color: var(--ob-ink-bright, #f2f4f6);
  }
}

/* ─── Skeletons ─── */
.cc-grid--skeleton {
  pointer-events: none;
}

.cc-card--skeleton {
  outline-color: var(--ob-rule, #3b3f46);
  cursor: default;
}

.cc-card--skeleton .cc-card-body {
  position: static;
  padding: 8px;
  background: var(--ob-well, #17191d);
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
   The strip itself lives in `ComicsCatalogPager.vue`; its `--v2c-*` reads are
   mapped to `--ob-*` by the `.cc-stack` cascade in `mediavault/style.css`. */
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
   The gallery's 599.98px breakpoint, 44px targets and opaque bar. */
@media (max-width: 599.98px) {
  .cc-root {
    padding: 8px;
  }

  .cc-chrome {
    top: 0;
    padding: max(6px, env(safe-area-inset-top, 0px)) 8px 6px;
    background: var(--ob-well, #17191d);
  }

  .cc-h1 {
    font-size: 16px;
  }

  .cc-icon-btn {
    width: 44px;
    height: 44px;
  }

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

  /* The two dropdowns split the second line; their trigger is 44px tall. */
  .cc-filter-select {
    flex: 1 1 0;
    min-width: 0;
  }

  .cc-grid {
    gap: 8px;
  }

  .cc-empty__action {
    min-height: 44px;
  }
}

/* ─── reduced motion ───
   One gate for every motion declared here (and the card/chrome transitions). */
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
