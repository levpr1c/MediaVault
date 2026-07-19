/**
 * Vue Lightbox Bridge — backward-compatible wrapper around Lightbox.vue
 *
 * Provides the same `new Lightbox({...}).open(index, data)` API as the
 * original static/shared/lightbox.js but renders a Vue 3 component.
 *
 * Usage:
 *   var lb = new Lightbox({ prefix: 'cs', tagPanel: false });
 *   lb.open(0, [{ path: '/foo.jpg', name: 'foo' }]);
 *   lb.close();
 *   lb.destroy();
 */
import { createApp, h, reactive } from 'vue'
import LightboxComponent from '../components/Lightbox.vue'
import PrimeVue from 'primevue/config'

/* ── Static popstate registry (bug fix #4) ── */
const instances: VueLightboxBridge[] = []
window.addEventListener('popstate', () => {
  const open = instances.find(i => i._state.isOpen)
  if (open) open.close()
})

interface BridgeOptions {
  prefix?: string
  tagPanel?: boolean
  arrowNav?: boolean
  readonly?: boolean
  mediaUrlFn?: (path: string) => string
  nameFn?: (f: any) => string
  onSaveTags?: (path: string, tags: string) => Promise<{ ok?: boolean }>
  onSearchByTag?: (tag: string) => void
  onRefreshItem?: (path: string, tags: string) => void
  onNavigate?: (dir: number, file: any) => void
  onClose?: () => void
  onDownload?: (file: any) => void
  downloadLabelFn?: (file: any) => string
  hexToRgba?: (hex: string, a: number) => string
  getVisualOrderFn?: () => string[]
  getFilteredDataFn?: () => any[]
  getCatListFn?: () => any[]
  getTagCategoryNameFn?: (tag: string) => string
  galleryRefreshFn?: (path: string, tags: string) => void
  gallerySetSearchFn?: (tag: string) => void
  galleryApplyFilterFn?: () => void
  onRenderMedia?: (file: any, el: HTMLElement, instance: any) => boolean | void
  onOpenSource?: (file: any) => string | null
}

interface LightboxState {
  isOpen: boolean
  currentIndex: number
  data: unknown[]
  prefix: string
  tagPanel: boolean
  arrowNav: boolean
  readonly: boolean
  mediaUrlFn: ((path: string) => string) | null
  nameFn: ((f: any) => string) | null
  onSaveTags: ((path: string, tags: string) => Promise<{ ok?: boolean }>) | null
  onSearchByTag: ((tag: string) => void) | null
  onRefreshItem: ((path: string, tags: string) => void) | null
  onNavigate: ((dir: number, file: any) => void) | null
  onClose: (() => void) | null
  onDownload: ((file: any) => void) | null
  downloadLabelFn: ((file: any) => string) | null
  hexToRgba: ((hex: string, a: number) => string) | null
  getVisualOrderFn: (() => string[]) | null
  getFilteredDataFn: (() => any[]) | null
  getCatListFn: (() => any[]) | null
  getTagCategoryNameFn: ((tag: string) => string) | null
  galleryRefreshFn: ((path: string, tags: string) => void) | null
  gallerySetSearchFn: ((tag: string) => void) | null
  galleryApplyFilterFn: (() => void) | null
  onRenderMedia: ((file: any, el: HTMLElement, instance: any) => boolean | void) | null
  onOpenSource: ((file: any) => string | null) | null
}

/* ── Bridge class ── */
class VueLightboxBridge {
  _state: LightboxState
  _app: ReturnType<typeof createApp> | null = null
  _container: HTMLDivElement
  _mounted = false

  constructor(opts: BridgeOptions = {}) {
    this._state = reactive({
      isOpen: false,
      currentIndex: -1,
      data: [] as unknown[],
      prefix: opts.prefix || 'lb',
      tagPanel: opts.tagPanel === true,
      arrowNav: opts.arrowNav !== false,
      readonly: opts.readonly || false,
      mediaUrlFn: opts.mediaUrlFn || null,
      nameFn: opts.nameFn || null,
      onSaveTags: opts.onSaveTags || null,
      onSearchByTag: opts.onSearchByTag || null,
      onRefreshItem: opts.onRefreshItem || null,
      onNavigate: opts.onNavigate || null,
      onClose: opts.onClose || null,
      onDownload: opts.onDownload || null,
      downloadLabelFn: opts.downloadLabelFn || null,
      hexToRgba: opts.hexToRgba || null,
      getVisualOrderFn: opts.getVisualOrderFn || null,
      getFilteredDataFn: opts.getFilteredDataFn || null,
      getCatListFn: opts.getCatListFn || null,
      getTagCategoryNameFn: opts.getTagCategoryNameFn || null,
      galleryRefreshFn: opts.galleryRefreshFn || null,
      gallerySetSearchFn: opts.gallerySetSearchFn || null,
      galleryApplyFilterFn: opts.galleryApplyFilterFn || null,
      onRenderMedia: opts.onRenderMedia || null,
      onOpenSource: opts.onOpenSource || null,
    })

    this._container = document.createElement('div')
    this._container.setAttribute('data-v-lightbox', 'true')
    document.body.appendChild(this._container)

    this._mount()
    instances.push(this)
  }

  _mount() {
    if (this._mounted) return
    const state = this._state
    const self = this

    this._app = createApp({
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
          downloadLabelFn: state.downloadLabelFn ?? undefined,
          hexToRgba: state.hexToRgba ?? undefined,
          getVisualOrderFn: state.getVisualOrderFn ?? undefined,
          getFilteredDataFn: state.getFilteredDataFn ?? undefined,
          getCatListFn: state.getCatListFn ?? undefined,
          getTagCategoryNameFn: state.getTagCategoryNameFn ?? undefined,
          galleryRefreshFn: state.galleryRefreshFn ?? undefined,
          gallerySetSearchFn: state.gallerySetSearchFn ?? undefined,
          galleryApplyFilterFn: state.galleryApplyFilterFn ?? undefined,
          onRenderMedia: state.onRenderMedia ?? undefined,
          onOpenSource: state.onOpenSource ?? undefined,
          isOpen: state.isOpen,
          'onUpdate:isOpen': (v: boolean) => { self._state.isOpen = v },
          currentIndex: state.currentIndex,
          'onUpdate:currentIndex': (v: number) => { self._state.currentIndex = v },
          data: state.data as any,
        })
      },
    })

    this._app.use(PrimeVue, { unstyled: true })
    this._app.mount(this._container)
    this._mounted = true
  }

  /** Open lightbox at index with optional data array */
  open(index: number, data?: unknown[]) {
    if (data) this._state.data = data
    this._state.currentIndex = index
    this._state.isOpen = true
  }

  /** Close lightbox */
  close() {
    this._state.isOpen = false
  }

  /** Destroy instance and remove DOM */
  destroy() {
    if (this._app) {
      this._app.unmount()
      this._app = null
    }
    this._container.remove()
    this._mounted = false
    const idx = instances.indexOf(this)
    if (idx !== -1) instances.splice(idx, 1)
  }
}

/* ── Expose as global window.Lightbox ── */
;(window as any)['Lightbox'] = VueLightboxBridge

export default VueLightboxBridge
