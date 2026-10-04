import { computed, ref, watch } from 'vue'
import { useGallery } from '../../stores/useGallery'
import type { GalleryItem } from '../../stores/useGallery'

/* W4-2 двойная пагинация (D-R2Q2/D-PAGER/D-PERPAGE/D-ALL): 30/60/90 — обычная
 * постраничная выборка (параметр page, список заменяется); All — это
 * per_page=200 (потолок сервера) плюс явная кнопка Load-more, которая
 * шагает page++ и дописывает в конец с дедупликацией по path на уровне вида.
 *
 * Общий файл стора READ-ONLY (D-STORE), поэтому дефолт v2 (60), персист в
 * localStorage и цикл до-догрузки живут здесь, а не в useGallery.ts: только
 * именованные выборки из стора, никогда правки стора. */

export const V2_PER_PAGE_KEY = 'mediavault_v2_per_page'
export const V2_DEFAULT_PER_PAGE = 60
/** Потолок сервера (media_gallery.py `per_page` clamp 200). */
export const V2_ALL_PER_PAGE = 200
export const V2_PAGE_SIZES: readonly number[] = [30, 60, 90, 200]

type GalleryStore = ReturnType<typeof useGallery>

function persistPerPage(v: number): void {
  try {
    localStorage.setItem(V2_PER_PAGE_KEY, String(v))
  } catch {
    // Private mode — выбор всё равно несёт URL.
  }
}

/** D-PERPAGE: дефолт 60, только localStorage (никогда settings.json/бэкенд).
 *  URL ?pics= бьёт хранилище; хранилище бьёт дефолт. */
function resolvePerPage(gallery: GalleryStore): void {
  let fromUrl = false
  try {
    fromUrl = new URLSearchParams(window.location.search).has('pics')
  } catch {
    fromUrl = false
  }
  if (fromUrl) {
    persistPerPage(gallery.perPage)
    return
  }
  let stored: number | null = null
  try {
    const raw = localStorage.getItem(V2_PER_PAGE_KEY)
    stored = raw === null ? null : Number.parseInt(raw, 10)
  } catch {
    stored = null
  }
  const want =
    stored !== null && V2_PAGE_SIZES.includes(stored) ? stored : V2_DEFAULT_PER_PAGE
  if (gallery.perPage !== want) gallery.setPerPage(want)
  else persistPerPage(gallery.perPage)
}

/** Пагинация вида: pager для постраничных режимов + All-догрузка. */
export function useV2Paging(gallery: GalleryStore) {
  const isAllMode = computed<boolean>(() => gallery.perPage === V2_ALL_PER_PAGE)
  const loadingMore = ref(false)

  /* Постраничный pager: ставим страницу и перезапрашиваем (замена, не append). */
  function onPagerPage(p: number): void {
    if (isAllMode.value) return
    gallery.setPage(p)
    void gallery.fetchPage()
  }

  /* D-ALL дедуп: канонический путь, на уровне ВИДА (сетки остаются чистыми).
   * Возвращает число реально дописанных записей. */
  function appendPage(files: GalleryItem[]): number {
    const seen = new Set<string>()
    for (const it of gallery.items) seen.add(it.path)
    let added = 0
    for (const f of files) {
      if (seen.has(f.path)) continue
      seen.add(f.path)
      gallery.items.push(f)
      added += 1
    }
    return added
  }

  /* All-режим: явный цикл page++, пока список не накроет total или страница
   * не вернётся пустой (никакого авто-сентинела — Oracle поймал бы двойной
   * fetch). Присваивание только ростом удерживает кламп focusIdx при append. */
  async function loadMore(): Promise<void> {
    if (loadingMore.value || !isAllMode.value) return
    loadingMore.value = true
    try {
      const seen = new Set<string>(gallery.items.map((it) => it.path))
      const acc: GalleryItem[] = [...gallery.items]
      for (;;) {
        if (acc.length >= gallery.total) break
        gallery.setPage(gallery.page + 1)
        await gallery.fetchPage()
        const fresh = gallery.items
        if (fresh.length === 0) {
          gallery.items = acc
          break
        }
        let grew = false
        for (const f of fresh) {
          if (seen.has(f.path)) continue
          seen.add(f.path)
          acc.push(f)
          grew = true
        }
        gallery.items = acc
        if (!grew) break
      }
      gallery.items = acc
    } finally {
      loadingMore.value = false
    }
  }

  function onLoadMore(): void {
    void loadMore()
  }

  watch(
    () => gallery.perPage,
    (v) => persistPerPage(v),
  )

  return {
    isAllMode,
    loadingMore,
    resolvePerPage: () => resolvePerPage(gallery),
    onPagerPage,
    appendPage,
    loadMore,
    onLoadMore,
  }
}