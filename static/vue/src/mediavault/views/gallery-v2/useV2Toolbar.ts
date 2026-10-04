import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGallery } from '../../stores/useGallery'
import type { GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'

/* Списки выбора и действия тулбара (D-STORE: общий useGallery.ts только на
 * чтение). Плоский инструментарий стенда — ни вью, ни этот файл ничего не
 * пишут в DOM: сами сегменты остались в V2Toolbar.vue.
 *
 * Отделено от V2Toolbar.vue по гребню 250 строк: списки опций и действия
 * переехали дословно вместе с комментариями, а контракт компонента
 * (props/emit) остался в .vue. */

/* Плотность принадлежит виду (useV2Gallery), поэтому приходит пропом, а
 * тулбар только показывает и эмитит (идиома update:density). */
export interface ToolbarProps {
  density: Density
  tagsVisible: boolean
}

/* Колбэки вместо emit: типы остаются явными, и .vue не тащит типы эмитов. */
export interface ToolbarEmits {
  onDensity: (density: Density) => void
  onTagsVisible: (tagsVisible: boolean) => void
}

export interface ToolbarBoardPill {
  id: string
  label: string
  count: number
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

  /* Layout flip: same shape as the v1 flow-variant switch (mode guard +
   * setLayout, which writes layout= in the URL), plus a refetch so the
   * grid slot re-renders from the server on every toolbar action. */
  function setFlowVariant(l: string): void {
    if (gallery.mode !== 'flow') gallery.setMode('flow')
    if (gallery.layout !== l) gallery.setLayout(l)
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
    TOOLBAR_PAGE_SIZES,
    TOOLBAR_DENSITIES,
    TOOLBAR_FOLDERS,
    TOOLBAR_SORTS,
    tagModes,
    boardPills,
    isToolbarFolderActive,
    setFlowVariant,
    toggleToolbarFetched,
    setToolbarPageSize,
    selectToolbarDensity,
    setToolbarSort,
    selectTagMode,
    selectToolbarFolder,
    selectToolbarBoard,
  }
}