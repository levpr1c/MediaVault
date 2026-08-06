import { createApp, h, reactive } from 'vue'
import type { LightboxFile, CatItem } from './components/Lightbox.vue'
import LightboxComponent from './components/Lightbox.vue'
import './style.css'

// ── Legacy-импорты (bridge) ──
// Импортируем legacy vanilla-JS модули намеренно: шаблоны (templates/*.html)
// всё ещё подключают их напрямую через <script>, а эти модули полагаются на
// глобальные объекты (window.Lb, window.Shared, _i18nData) и порядок загрузки.
// Оставляем до полной миграции шаблонов на Vue — это решение пользователя.
import '../../legacy/shared/gallery/lightbox'
import '../../legacy/shared/find-originals'
import '../../legacy/content/main.js'
import '../../legacy/tagfetch/auto/auto'

/* ── Options type ── */
interface LbOptions {
  prefix?: string
  tagPanel?: boolean
  arrowNav?: boolean
  readonly?: boolean
  mediaUrlFn?: (path: string) => string
  nameFn?: (f: LightboxFile) => string
  onSaveTags?: (path: string, tags: string) => Promise<{ ok?: boolean }>
  onSearchByTag?: (tag: string) => void
  onRefreshItem?: (path: string, tags: string) => void
  onNavigate?: (dir: number, file: LightboxFile) => void
  onClose?: () => void
  onDownload?: (file: LightboxFile) => void
  onTagClick?: (tag: string) => void
  downloadLabelFn?: (file: LightboxFile) => string
  hexToRgba?: (hex: string, a: number) => string
  getVisualOrderFn?: () => string[]
  getFilteredDataFn?: () => LightboxFile[]
  getCatListFn?: () => CatItem[]
  getTagCategoryNameFn?: (tag: string) => string
  galleryRefreshFn?: (path: string, tags: string) => void
  gallerySetSearchFn?: (tag: string) => void
  galleryApplyFilterFn?: () => void
  onMangaZoom?: ((pages: string[], curSpread: number, totalSpreads: number) => void)
  onOpenSource?: (file: LightboxFile) => string | null
  slideshowInterval?: number
  zoomMode?: boolean
}

/* ── State interface ── */
export interface LbState {
  isOpen: boolean
  currentIndex: number
  data: LightboxFile[]
  prefix: string
  tagPanel: boolean
  arrowNav: boolean
  readonly: boolean
  mediaUrlFn: ((path: string) => string) | null
  nameFn: ((f: LightboxFile) => string) | null
  onSaveTags: ((path: string, tags: string) => Promise<{ ok?: boolean }>) | null
  onSearchByTag: ((tag: string) => void) | null
  onRefreshItem: ((path: string, tags: string) => void) | null
  onNavigate: ((dir: number, file: LightboxFile) => void) | null
  onClose: (() => void) | null
  onDownload: ((file: LightboxFile) => void) | null
  onTagClick: ((tag: string) => void) | null
  downloadLabelFn: ((file: LightboxFile) => string) | null
  hexToRgba: ((hex: string, a: number) => string) | null
  getVisualOrderFn: (() => string[]) | null
  getFilteredDataFn: (() => LightboxFile[]) | null
  getCatListFn: (() => CatItem[]) | null
  getTagCategoryNameFn: ((tag: string) => string) | null
  galleryRefreshFn: ((path: string, tags: string) => void) | null
  gallerySetSearchFn: ((tag: string) => void) | null
  galleryApplyFilterFn: (() => void) | null
  onMangaZoom: ((pages: string[], curSpread: number, totalSpreads: number) => void) | null
  onOpenSource: ((file: LightboxFile) => string | null) | null
  slideshowInterval: number | null
  zoomMode: boolean | null
}

/* ── Reactive state ── */
const state: LbState = reactive({
  isOpen: false,
  currentIndex: -1,
  data: [],
  prefix: 'lb',
  tagPanel: false,
  arrowNav: true,
  readonly: false,
  mediaUrlFn: null,
  nameFn: null,
  onSaveTags: null,
  onSearchByTag: null,
  onRefreshItem: null,
  onNavigate: null,
  onClose: null,
  onDownload: null,
  onTagClick: null,
  downloadLabelFn: null,
  hexToRgba: null,
  getVisualOrderFn: null,
  getFilteredDataFn: null,
  getCatListFn: null,
  getTagCategoryNameFn: null,
  galleryRefreshFn: null,
  gallerySetSearchFn: null,
  galleryApplyFilterFn: null,
  onMangaZoom: null,
  onOpenSource: null,
  slideshowInterval: null,
  zoomMode: null,
})

/* ── Expose state for ContentSearch watch ── */
window.__lbState = state

/* ── Global API ── */
window.Lb = {
  open(index: number, data?: LightboxFile[], opts?: LbOptions) {
    if (data) state.data = data
    if (opts) {
      const { onRenderMedia, ...rest } = opts as LbOptions & { onRenderMedia?: unknown }
      for (const [key, val] of Object.entries(rest)) {
        if (val !== undefined) {
          ;(state as unknown as Record<string, unknown>)[key] = val
        }
      }
    }
    state.currentIndex = index
    state.isOpen = true
  },
  close() {
    state.isOpen = false
  },
}

/* ── Singleton Vue app ── */
const container = document.createElement('div')
container.setAttribute('data-v-lightbox', 'true')
document.body.appendChild(container)

const app = createApp({
  render() {
    return h(LightboxComponent, {
      prefix: state.prefix,
      tagPanel: state.tagPanel,
      arrowNav: state.arrowNav,
      readonly: state.readonly,
      mediaUrlFn: state.mediaUrlFn ?? undefined,
      nameFn: state.nameFn ?? undefined,
      onSaveTags: state.onSaveTags ?? undefined,
      onSearchByTag: state.onSearchByTag ?? undefined,
      onRefreshItem: state.onRefreshItem ?? undefined,
      onNavigate: state.onNavigate ?? undefined,
      onClose: state.onClose ?? undefined,
      onDownload: state.onDownload ?? undefined,
      onTagClick: state.onTagClick ?? undefined,
      downloadLabelFn: state.downloadLabelFn ?? undefined,
      hexToRgba: state.hexToRgba ?? undefined,
      getVisualOrderFn: state.getVisualOrderFn ?? undefined,
      getFilteredDataFn: state.getFilteredDataFn ?? undefined,
      getCatListFn: state.getCatListFn ?? undefined,
      getTagCategoryNameFn: state.getTagCategoryNameFn ?? undefined,
      galleryRefreshFn: state.galleryRefreshFn ?? undefined,
      gallerySetSearchFn: state.gallerySetSearchFn ?? undefined,
      galleryApplyFilterFn: state.galleryApplyFilterFn ?? undefined,
      onMangaZoom: state.onMangaZoom ?? undefined,
      onOpenSource: state.onOpenSource ?? undefined,
      slideshowInterval: state.slideshowInterval ?? undefined,
      zoomMode: state.zoomMode ?? undefined,
      isOpen: state.isOpen,
      'onUpdate:isOpen': (v: boolean) => { state.isOpen = v },
      currentIndex: state.currentIndex,
      'onUpdate:currentIndex': (v: number) => { state.currentIndex = v },
      data: state.data,
    })
  },
})

app.mount(container)

/* ── Content Search widget (conditional mount) ── */
const csMount = document.getElementById('mv-content-search')
if (csMount) {
  import('./components/ContentSearch.vue').then(({ default: ContentSearch }) => {
    const csApp = createApp(ContentSearch)
    csApp.mount(csMount)
  })
}

/* ── Settings page (conditional mount, T9) ── */
if (document.getElementById('mv-settings')) {
  import('./settings/mount').then(({ mountSettingsApp }) => {
    const el = document.getElementById('mv-settings')
    if (el) mountSettingsApp(el)
  })
}

/* ── popstate: close on back/forward ── */
window.addEventListener('popstate', () => {
  if (state.isOpen) state.isOpen = false
})

/* ── Global type declaration ── */
declare global {
  interface Window {
    Lb: {
      open: (index: number, data?: LightboxFile[], opts?: LbOptions) => void
      close: () => void
    }
    __lbState: LbState
  }
}
