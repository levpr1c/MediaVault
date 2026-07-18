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

/* ── Bridge class ── */
class VueLightboxBridge {
  _state: Record<string, unknown>
  _app: ReturnType<typeof createApp> | null = null
  _container: HTMLDivElement
  _mounted = false

  constructor(opts: Record<string, unknown> = {}) {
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
    }) as Record<string, unknown>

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
          mediaUrlFn: state.mediaUrlFn,
          nameFn: state.nameFn,
          onSaveTags: state.onSaveTags,
          onSearchByTag: state.onSearchByTag,
          onRefreshItem: state.onRefreshItem,
          onNavigate: state.onNavigate,
          onClose: state.onClose,
          onDownload: state.onDownload,
          downloadLabelFn: state.downloadLabelFn,
          hexToRgba: state.hexToRgba,
          getVisualOrderFn: state.getVisualOrderFn,
          getFilteredDataFn: state.getFilteredDataFn,
          getCatListFn: state.getCatListFn,
          getTagCategoryNameFn: state.getTagCategoryNameFn,
          galleryRefreshFn: state.galleryRefreshFn,
          gallerySetSearchFn: state.gallerySetSearchFn,
          galleryApplyFilterFn: state.galleryApplyFilterFn,
          onRenderMedia: state.onRenderMedia,
          onOpenSource: state.onOpenSource,
          isOpen: state.isOpen,
          'onUpdate:isOpen': (v: boolean) => { self._state.isOpen = v },
          currentIndex: state.currentIndex,
          'onUpdate:currentIndex': (v: number) => { self._state.currentIndex = v },
          data: state.data,
        })
      },
    })

    this._app.use(PrimeVue, { unstyled: true })
    this._app.mount(this._container)
    this._mounted = true
  }

  /** Open lightbox at index with optional data array */
  open(index: number, data?: unknown[]) {
    if (data) (this._state as { data: unknown[] }).data = data
    ;(this._state as { currentIndex: number }).currentIndex = index
    ;(this._state as { isOpen: boolean }).isOpen = true
  }

  /** Close lightbox */
  close() {
    ;(this._state as { isOpen: boolean }).isOpen = false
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
;(window as Record<string, unknown>)['Lightbox'] = VueLightboxBridge

export default VueLightboxBridge
