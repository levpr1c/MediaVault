import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GALLERY_SORT_CYCLE, useGallery } from '../../stores/useGallery'
import type { GalleryLayout, GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { V2PaletteState } from './v2PaletteState'

/* Список команд палитры: что вообще можно выбрать. Разрешённые только
 * (W3-1): поиск-применение (герой-строка), переход на страницу, сброс
 * запроса, плотность S/M/L, perPage, сортировка, раскладка. Правящие строки
 * из v1 (теги, снятие меток, перечитывание папки) отсутствуют намеренно.
 *
 * Плотность принадлежит обёртке вида, поэтому выбор отдаётся наружу как
 * density-change (идиома v1), а все прочие строки пишут в общий стор галереи
 * и перезапрашивают страницу. */

export interface V2PaletteRow {
  id: string
  title: string
  keywords: string
  hint: string
  disabled: boolean
}

const DENSITIES: Density[] = ['S', 'M', 'L']
const PER_PAGES = [30, 60, 90, 200] as const

type GalleryStore = ReturnType<typeof useGallery>

export function useV2PaletteRows(gallery: GalleryStore, state: V2PaletteState) {
  const { t } = useI18n()

  const DENSITY_TITLES = computed<Record<Density, string>>(() => ({
    S: t('mv.gallery.paletteDensityS'),
    M: t('mv.gallery.paletteDensityM'),
    L: t('mv.gallery.paletteDensityL'),
  }))

  const SORT_LABELS = computed<Record<GallerySort, string>>(() => ({
    name: t('mv.galleryV2.sortName'),
    newest: t('mv.galleryV2.sortNewest'),
    oldest: t('mv.galleryV2.sortOldest'),
  }))

  const LAYOUT_LABELS = computed<Record<GalleryLayout, string>>(() => ({
    masonry: t('mv.galleryV2.layoutMasonry'),
    bento: t('mv.galleryV2.layoutBento'),
  }))

  function perPageLabel(value: number): string {
    return value === 200 ? t('mv.galleryV2.pageSizeAll') : String(value)
  }

  function hintCurrent(isCurrent: boolean): string {
    return isCurrent ? t('mv.gallery.paletteHintCurrent') : t('mv.gallery.paletteHintSet')
  }

  /* Density letters come from the wrapper prop chain (view owns the ref),
   * so "current" here mirrors localStorage, the same value the wrapper
   * read on mount. */
  function currentDensityLetter(): Density | null {
    try {
      const raw = localStorage.getItem('mediavault_thumb_size')
      if (raw === 'S' || raw === 'M' || raw === 'L') return raw
      if (raw === '160') return 'S'
      if (raw === '220') return 'M'
      if (raw === '300') return 'L'
      return 'M'
    } catch {
      return 'M'
    }
  }

  const commands = computed<V2PaletteRow[]>(() => [
    {
      id: 'v2-goto-page',
      title: t('mv.gallery.paletteV2GoToPage'),
      keywords: 'go page jump number paginate',
      hint: t('mv.gallery.paletteV2PageHint', { n: Math.max(1, gallery.pages) }),
      disabled: false,
    },
    {
      id: 'v2-clear-query',
      title: t('mv.gallery.paletteV2ClearQuery'),
      keywords: 'clear query reset empty q',
      hint: gallery.query ? gallery.query : t('mv.gallery.paletteHintSet'),
      disabled: gallery.query === '',
    },
    ...DENSITIES.map(
      (d): V2PaletteRow => ({
        id: `v2-density-${d.toLowerCase()}`,
        title: DENSITY_TITLES.value[d],
        keywords: `density size thumb thumbnails ${d} ${d === 'S' ? 'small' : d === 'M' ? 'medium' : 'large'}`,
        hint: hintCurrent(d === currentDensityLetter()),
        disabled: false,
      }),
    ),
    ...PER_PAGES.map(
      (n): V2PaletteRow => ({
        id: `v2-perpage-${n === 200 ? 'all' : n}`,
        title: t('mv.gallery.paletteV2PerPage', { label: perPageLabel(n) }),
        keywords: `per page size pics count ${n} ${n === 200 ? 'all' : ''}`,
        hint: hintCurrent(gallery.perPage === n),
        disabled: false,
      }),
    ),
    ...GALLERY_SORT_CYCLE.map(
      (s): V2PaletteRow => ({
        id: `v2-sort-${s}`,
        title: t('mv.gallery.paletteV2Sort', { label: SORT_LABELS.value[s] }),
        keywords: `sort order ${s} date name`,
        hint: hintCurrent(gallery.sort === s),
        disabled: false,
      }),
    ),
    ...(['masonry', 'bento'] as GalleryLayout[]).map(
      (l): V2PaletteRow => ({
        id: `v2-layout-${l}`,
        title: t('mv.gallery.paletteV2Layout', { label: LAYOUT_LABELS.value[l] }),
        keywords: `layout view grid ${l}`,
        hint: hintCurrent(gallery.layout === l),
        disabled: false,
      }),
    ),
  ])

  /* Fuzzy filter (v1 logic verbatim): subsequence, case-insensitive,
   * substring hits rank first. */
  function fuzzyScore(hay: string, needle: string): number {
    if (!needle) return 1
    const h = hay.toLowerCase()
    const n = needle.toLowerCase().trim()
    if (!n) return 1
    if (h.includes(n)) return 2
    let hi = 0
    for (let ni = 0; ni < n.length; ni++) {
      hi = h.indexOf(n[ni], hi)
      if (hi === -1) return 0
      hi++
    }
    return 1
  }

  const visible = computed<V2PaletteRow[]>(() =>
    commands.value.filter((c) => fuzzyScore(`${c.title} ${c.keywords}`, state.filter.value) > 0),
  )

  /* Hero row: always first, applies the typed text as the gallery query. */
  const hero = computed<V2PaletteRow>(() => ({
    id: 'v2-search',
    title: t('mv.gallery.paletteV2SearchTitle', { q: state.filter.value || gallery.query || '' }),
    keywords: '',
    hint: t('mv.gallery.paletteV2SearchHint'),
    disabled: false,
  }))

  const rows = computed<V2PaletteRow[]>(() => [hero.value, ...visible.value])

  function move(delta: number): void {
    const n = rows.value.length
    if (n === 0) return
    state.activeIndex.value = (state.activeIndex.value + delta + n) % n
  }

  watch([state.filter, visible], () => {
    state.activeIndex.value = 0
  })

  return { visible, rows, move }
}