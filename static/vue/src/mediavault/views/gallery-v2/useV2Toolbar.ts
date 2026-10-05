import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGallery } from '../../stores/useGallery'
import type { GalleryLayout, GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { WallSizing } from './v2WallSizing'

/* Списки выбора и действия тулбара (D-STORE: общий useGallery.ts только на
 * чтение). Плоский инструментарий стенда — ни вью, ни этот файл ничего не
 * пишут в DOM: сами сегменты остались в V2Toolbar.vue.
 *
 * Отделено от V2Toolbar.vue по гребню 250 строк: списки опций и действия
 * переехали дословно вместе с комментариями, а контракт компонента
 * (props/emit) остался в .vue. */

/* Плотность принадлежит виду (useV2Gallery), поэтому приходит пропом, а
 * тулбар только показывает и эмитит (идиома update:density). Модель размера
 * стены — такой же преф вида, поэтому едет тем же маршрутом (update:sizing). */
export interface ToolbarProps {
  density: Density
  tagsVisible: boolean
  /** 'fixed' = одинаковая клетка, 'rows' = выровненные ряды. */
  sizing: WallSizing
}

/* Колбэки вместо emit: типы остаются явными, и .vue не тащит типы эмитов. */
export interface ToolbarEmits {
  onDensity: (density: Density) => void
  onTagsVisible: (tagsVisible: boolean) => void
  onSizing: (sizing: WallSizing) => void
}

export interface ToolbarBoardPill {
  id: string
  label: string
  count: number
}

/** Строка seg-группы LAYOUT: кнопка = выбор модели раскладки. */
export interface LayoutModeRow {
  id: 'masonry' | 'rows' | 'bento'
  testid: string
  label: string
  /** Что получит стена при выборе; null = bento не стена и размера не имеет. */
  sizing: WallSizing | null
  on: boolean
}

export type ToolbarFolderId = 'all' | 'gallery' | 'comics' | 'downloads'

/* Page sizes mirror the v1 toolbar (D2: All = 200, the paged-API max). */
const TOOLBAR_PAGE_SIZES = [
  { id: '30', value: 30 },
  { id: '60', value: 60 },
  { id: '90', value: 90 },
  { id: 'all', value: 200 },
] as const

const TOOLBAR_DENSITIES: Density[] = ['S', 'M', 'L']

export function useV2Toolbar(props: ToolbarProps, emit: ToolbarEmits) {
  const gallery = useGallery()
  const { t } = useI18n()

  /* Preview letter: owned by the v2-local wrapper (useV2Gallery), this
   * seg renders props.density and emits update:density only. */
  const density = computed<Density>(() => props.density)

  /* Folder-only seg: four folder ids. Boards live in their own seg below
   * (W2-2 overrides the old folder-only rule per Q1=B). */
  const TOOLBAR_FOLDERS = computed(
    () =>
      [
        { id: 'all', label: t('mv.galleryV2.folderAll') },
        { id: 'gallery', label: t('mv.galleryV2.folderGallery') },
        { id: 'comics', label: t('mv.galleryV2.folderComics') },
        { id: 'downloads', label: t('mv.galleryV2.folderDownloadsShort') },
      ] as const,
  )

  const TOOLBAR_SORTS = computed<Record<GallerySort, string>>(() => ({
    name: t('mv.galleryV2.sortName'),
    newest: t('mv.galleryV2.sortNewest'),
    oldest: t('mv.galleryV2.sortOldest'),
  }))

  /* Режим тегов выбирается ЗДЕСЬ, а не в настройках (пользовательское
   * решение): та же форма, что у папок и досок, — одна активная кнопка из
   * двух, без refetch (сетка не меняется, меняется только её чип-слой). */
  const tagModes = computed(() => [
    { id: 'tile', value: true, label: t('mv.galleryV2.tagModeTile') },
    { id: 'hover', value: false, label: t('mv.galleryV2.tagModeHover') },
  ] as const)

  /* Board pills mirror the v1 derivation verbatim: All+total first, then live
   * sites alphabetical; zero-count sites never render. The counts object is
   * defensive ({} until the backend serves site_counts). */
  const boardPills = computed<ToolbarBoardPill[]>(() => {
    const counts = gallery.siteCounts ?? {}
    const live: ToolbarBoardPill[] = Object.keys(counts)
      .filter((site) => (counts[site] ?? 0) > 0)
      .sort((a, b) => a.localeCompare(b))
      .map((site) => ({ id: site, label: site, count: counts[site] ?? 0 }))
    return [{ id: 'all', label: t('mv.gallery.boardsAll'), count: gallery.total }, ...live]
  })

  /* LAYOUT seg: три модели. Первые две — стена (одинаковая клетка против
   * выровненных рядов переменной ширины), третья — bento, у которой модели
   * размера нет. Активна ровно одна: bento владеет веткой стора сам, а внутри
   * masonry ветки выбор размера принадлежит префу вида (props.sizing) — и
   * поэтому РАЗНЫЕ режимы могут прийти одновременно (например layout=bento в
   * URL поверх сохранённого sizing=rows): тогда активен bento, а не ряды. */
  const layoutModes = computed<LayoutModeRow[]>(() => {
    const bento = gallery.layout === 'bento'
    const rows = props.sizing === 'rows'
    return [
      {
        id: 'masonry',
        testid: 'gv2-mode-masonry',
        label: t('mv.galleryV2.layoutMasonry'),
        sizing: 'fixed',
        on: !bento && !rows,
      },
      {
        id: 'rows',
        testid: 'gv2-mode-rows',
        label: t('mv.galleryV2.layoutRows'),
        sizing: 'rows',
        on: !bento && rows,
      },
      {
        id: 'bento',
        testid: 'gv2-mode-bento',
        label: t('mv.galleryV2.layoutBento'),
        sizing: null,
        on: bento,
      },
    ]
  })

  /* Клик по LAYOUT: две вещи с разными последствиями.
   *
   *  1. Модель размера — ПРЕФ ВИДА: emit, без записи в стор и без перезапроса,
   *     потому что набор плиток не меняется, меняется только их раскладка.
   *  2. Раскладка — СТОР: setLayout пишет layout= в URL, а перезапрос страницы
   *     нужен, чтобы сцена перерисовала сетку из сервера (идиома в1 переключателя
   *     потока: mode-guard + setLayout + fetchPage). Повтор по активной строке
   *     молчит, как и во всех остальных сегментах. */
  function selectLayoutMode(row: LayoutModeRow): void {
    if (row.sizing !== null && props.sizing !== row.sizing) emit.onSizing(row.sizing)
    const want: GalleryLayout = row.id === 'bento' ? 'bento' : 'masonry'
    if (gallery.layout === want) return
    if (gallery.mode !== 'flow') gallery.setMode('flow')
    gallery.setLayout(want)
    void gallery.fetchPage()
  }

  function toggleToolbarFetched(): void {
    gallery.setFetched(!gallery.fetchedOnly)
    void gallery.fetchPage()
  }

  function setToolbarPageSize(value: number): void {
    if (gallery.perPage === value) return
    gallery.setPerPage(value)
    void gallery.fetchPage()
  }

  /* Preview is an owner-held pref: emit only, the wrapper persists. */
  function selectToolbarDensity(d: Density): void {
    if (props.density === d) return
    emit.onDensity(d)
  }

  function setToolbarSort(s: GallerySort): void {
    if (gallery.sort === s) return
    gallery.setSort(s)
    void gallery.fetchPage()
  }

  function selectTagMode(visible: boolean): void {
    if (props.tagsVisible === visible) return
    emit.onTagsVisible(visible)
  }

  const isToolbarFolderActive = (id: ToolbarFolderId): boolean => gallery.folders.includes(id)

  /* Single-select seg: exactly one folder id in the store. */
  function selectToolbarFolder(id: ToolbarFolderId): void {
    if (gallery.folders.length === 1 && gallery.folders[0] === id) return
    gallery.setFolders([id])
    void gallery.fetchPage()
  }

  /* Click: setBoard (resets page, writes board= in the URL, omitted when all)
   * + fetchPage (sends site=<board>, 'all' = no key). Store already does both. */
  function selectToolbarBoard(id: string): void {
    if (id === gallery.board) return
    gallery.setBoard(id)
    void gallery.fetchPage()
  }

  return {
    t,
    gallery,
    density,
    layoutModes,
    TOOLBAR_PAGE_SIZES,
    TOOLBAR_DENSITIES,
    TOOLBAR_FOLDERS,
    TOOLBAR_SORTS,
    tagModes,
    boardPills,
    isToolbarFolderActive,
    selectLayoutMode,
    toggleToolbarFetched,
    setToolbarPageSize,
    selectToolbarDensity,
    setToolbarSort,
    selectTagMode,
    selectToolbarFolder,
    selectToolbarBoard,
  }
}