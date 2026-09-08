import { computed, reactive, ref, watch } from 'vue'
import { buildSpreadLayout } from '../shared/viewer/spreadLayout'
import type { ComicPage } from '../shared/viewer/types'

export type ReaderMode = 'lightbox' | 'spread' | 'scroll'

// ─── Видео-страницы (F1) ───
// В ответе /api/comics/get НЕТ type/mime — только [{page_number, path}],
// поэтому видео определяется по расширению path (config.py _VIDEO_EXTS).
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.avi', '.mkv'])

function isVideoPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && VIDEO_EXTS.has(path.slice(dot).toLowerCase())
}

function isVideoPage(page: ComicPage | null | undefined): boolean {
  return page != null && isVideoPath(page.file_path)
}

function pageUrl(page: ComicPage): string {
  return `/api/media?path=${encodeURIComponent(page.file_path)}`
}

/**
 * Режим чтения + навигация + предзагрузка для ComicViewer.
 * Extracted from shared/viewer/ComicViewer.vue verbatim.
 */
export function useReaderMode(deps: {
  pages: () => ComicPage[]
  initialPage?: number
  onPageChange: (n: number) => void
}) {
  const { onPageChange } = deps
  const getPages = deps.pages
  const initialPage = deps.initialPage ?? 1

  // ─── Состояние ───
  const mode = ref<ReaderMode>('lightbox')
  const currentPage = ref(1)
  const pageLoading = ref(false)

  const totalPages = computed(() => getPages().length)
  const currentPageData = computed(() => getPages()[currentPage.value - 1] ?? null)

  // ─── Spread: раскладка разворотов + текущая группа ───
  // Видео-страницы передаются предикатом isSingle → никогда не в паре (F1).
  const spreadGroups = computed(() =>
    buildSpreadLayout(totalPages.value, (i) => isVideoPage(getPages()[i])),
  )

  /** Индекс группы, в которой лежит текущая страница (0-based). */
  const spreadIndex = computed(() => {
    const idx = currentPage.value - 1
    const found = spreadGroups.value.findIndex((g) => g.includes(idx))
    return found === -1 ? 0 : found
  })

  /** Текущий разворот (0-based индексы страниц). */
  const currentSpread = computed(() => spreadGroups.value[spreadIndex.value] ?? [])

  const canGoPrev = computed(() =>
    mode.value === 'spread' ? spreadIndex.value > 0 : currentPage.value > 1,
  )
  const canGoNext = computed(() =>
    mode.value === 'spread' ? spreadIndex.value < spreadGroups.value.length - 1 : currentPage.value < totalPages.value,
  )

  function clampPage(n: number): number {
    const total = Math.max(1, getPages().length)
    if (n < 1) return 1
    if (n > total) return total
    return n
  }

  // ─── Preload соседей (паттерн Б1 LightboxManga) ───
  // settledUrls: url'ы, чей onload/onerror уже отработал. Навигация к готовой
  // странице мгновенная; шиммер показывается только для ещё не готовой.
  // Видео-страницы считаются settled сразу (F1): их загрузку ведёт нативный
  // <video preload="metadata">, а предзагрузка соседних видео через new Image()
  // тянула бы целые файлы.
  const settledUrls = new Set<string>()

  function isSettled(page: ComicPage | null | undefined): boolean {
    return page == null || isVideoPage(page) || settledUrls.has(pageUrl(page))
  }

  function preloadUrl(url: string): void {
    if (settledUrls.has(url)) return
    const img = new Image()
    img.onload = () => settledUrls.add(url)
    img.onerror = () => settledUrls.add(url)
    img.src = url
  }

  function preloadNeighbours(): void {
    if (mode.value === 'scroll') return
    if (mode.value === 'spread') {
      // Предзагрузка соседних разворотов (текущий ± 1) целиком.
      const from = Math.max(0, spreadIndex.value - 1)
      const to = Math.min(spreadGroups.value.length - 1, spreadIndex.value + 1)
      for (let g = from; g <= to; g++) {
        for (const pageIdx of spreadGroups.value[g]) {
          const page = getPages()[pageIdx]
          if (page && !isVideoPage(page)) preloadUrl(pageUrl(page))
        }
      }
      return
    }
    for (let n = currentPage.value - 1; n <= currentPage.value + 2; n++) {
      const page = getPages()[n - 1]
      if (page && !isVideoPage(page)) preloadUrl(pageUrl(page))
    }
  }

  watch(
    () => getPages(),
    (list) => {
      currentPage.value = clampPage(initialPage)
      const page = list[currentPage.value - 1]
      pageLoading.value = page ? !isSettled(page) : false
      onPageChange(currentPage.value)
      preloadNeighbours()
    },
    { immediate: true },
  )

  watch([currentPage, () => getPages()], preloadNeighbours)

  // ─── Навигация (lightbox + spread) ───
  function goToPage(n: number): void {
    const target = clampPage(n)
    if (target === currentPage.value) return
    currentPage.value = target
    onPageChange(target)
    const page = getPages()[target - 1]
    pageLoading.value = page ? !isSettled(page) : false
  }

  function nextPage(): void {
    if (currentPage.value >= totalPages.value) return
    goToPage(currentPage.value + 1)
  }

  function prevPage(): void {
    if (currentPage.value <= 1) return
    goToPage(currentPage.value - 1)
  }

  // ─── Навигация по разворотам (spread): page-change = первая страница разворота ───
  function syncSpreadLoading(): void {
    pageLoading.value = currentSpread.value.some((i) => {
      const page = getPages()[i]
      return page ? !isSettled(page) : false
    })
  }

  function goToSpread(spreadIdx: number): void {
    const groups = spreadGroups.value
    if (groups.length === 0) return
    const target = groups[Math.max(0, Math.min(spreadIdx, groups.length - 1))][0] + 1
    if (target === currentPage.value) return
    currentPage.value = target
    onPageChange(target)
    syncSpreadLoading()
  }

  function nextSpread(): void {
    if (spreadIndex.value >= spreadGroups.value.length - 1) return
    goToSpread(spreadIndex.value + 1)
  }

  function prevSpread(): void {
    if (spreadIndex.value <= 0) return
    goToSpread(spreadIndex.value - 1)
  }

  function onPageImgLoad(): void {
    const page = currentPageData.value
    if (page) settledUrls.add(pageUrl(page))
    pageLoading.value = false
  }

  /** Загрузка страницы разворота: шиммер уходит, когда все страницы группы готовы. */
  function onSpreadPageLoad(page: ComicPage): void {
    settledUrls.add(pageUrl(page))
    pageLoading.value = currentSpread.value.some((i) => {
      const p = getPages()[i]
      return p ? !settledUrls.has(pageUrl(p)) : false
    })
  }

  // ─── Скорролл (webtoon): счётчик = самая видимая страница ───
  const loadedScroll = reactive(new Set<string>())

  function onScrollImgLoad(path: string): void {
    loadedScroll.add(path)
  }

  function onStageScroll(e: Event): void {
    if (mode.value !== 'scroll') return
    const el = e.currentTarget as HTMLElement
    const items = el.querySelectorAll<HTMLElement>('.cv-scroll-item')
    const center = el.scrollTop + el.clientHeight / 2
    let n = 1
    items.forEach((item, i) => {
      if (item.offsetTop <= center) n = i + 1
    })
    if (n !== currentPage.value) {
      currentPage.value = n
      onPageChange(n)
    }
  }

  function setMode(m: ReaderMode): void {
    if (mode.value === m) return
    mode.value = m
    if (m === 'scroll') {
      pageLoading.value = false
    } else if (m === 'spread') {
      // currentPage сбрасываем на первую страницу текущего разворота, чтобы
      // счётчик и page-change всегда указывали на начало разворота.
      const group = spreadGroups.value[spreadIndex.value]
      if (group && group[0] + 1 !== currentPage.value) {
        currentPage.value = group[0] + 1
        onPageChange(currentPage.value)
      }
      syncSpreadLoading()
    } else {
      // lightbox: одна страница на экран
      const page = getPages()[currentPage.value - 1]
      pageLoading.value = page ? !isSettled(page) : false
    }
  }

  return {
    mode, currentPage, pageLoading, totalPages, currentPageData,
    spreadGroups, spreadIndex, currentSpread, canGoPrev, canGoNext,
    clampPage, pageUrl, isVideoPage, isSettled, preloadNeighbours,
    goToPage, nextPage, prevPage, syncSpreadLoading,
    goToSpread, nextSpread, prevSpread,
    onPageImgLoad, onSpreadPageLoad,
    loadedScroll, onScrollImgLoad, onStageScroll, setMode,
  }
}
