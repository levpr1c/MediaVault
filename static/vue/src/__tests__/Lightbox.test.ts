import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import Lightbox from '../components/Lightbox.vue'

/* ───── Minimal mock data ───── */
const mockFiles = [
  { id: '1', path: '/test/img1.png', name: 'img1.png', type: 'image', tags: 'tag1,tag2' },
  { id: '2', path: '/test/img2.png', name: 'img2.png', type: 'image', tags: 'tag3' },
  { id: '3', path: '/test/img3.png', name: 'img3.png', type: 'video', tags: '' },
]

/* ───── Phosphor icon stubs (exact names from template) ───── */
const iconStubs = {
  PhX: true,
  PhCaretLeft: true,
  PhCaretRight: true,
  PhDownloadSimple: true,
  PhMagnifyingGlassPlus: true,
  PhMinus: true,
  PhPlus: true,
  PhRectangle: true,
  PhArrowSquareOut: true,
  PhSpeakerSimpleHigh: true,
  PhCornersIn: true,
  PhCornersOut: true,
  PhPause: true,
  PhPlay: true,
}

function mountLb(props: Record<string, unknown> = {}): VueWrapper {
  return mount(Lightbox, {
    props: {
      isOpen: true,
      currentIndex: 0,
      data: mockFiles,
      ...props,
    },
    global: {
      stubs: {
        // Stub Teleport so its children render inline (findable via wrapper.find)
        Teleport: { template: '<slot />', props: ['to'] },
        ...iconStubs,
      },
    },
  })
}

/* ───── Globals needed for happy-dom ───── */
beforeEach(() => {
  ;(window as any).CONFIG = { isAdmin: false, cacheBuster: '' }
  Object.defineProperty(window, 'innerWidth', { value: 1280, writable: true, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 800, writable: true, configurable: true })

  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as any).ResizeObserver = ResizeObserverMock

  vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

/* ═══════════════════════════════════════════════ */
describe('Lightbox.vue', () => {
  /* ─── Mounting ─── */
  describe('mounting', () => {
    it('renders overlay when isOpen is true', () => {
      const wrapper = mountLb({ isOpen: true })
      expect(wrapper.find('.shared-lightbox').exists()).toBe(true)
      wrapper.unmount()
    })

    it('does not render overlay when isOpen is false', () => {
      const wrapper = mountLb({ isOpen: false })
      expect(wrapper.find('.shared-lightbox').exists()).toBe(false)
      wrapper.unmount()
    })

    it('shows current file name in header when tagPanel is true', () => {
      const wrapper = mountLb({ tagPanel: true })
      const metadata = wrapper.find('.lb-metadata')
      expect(metadata.exists()).toBe(true)
      expect(metadata.text()).toContain('img1.png')
      wrapper.unmount()
    })

    it('renders position text showing 1-based index', () => {
      const wrapper = mountLb()
      const pos = wrapper.find('.lb-pos')
      expect(pos.exists()).toBe(true)
      expect(pos.text()).toBe('1 / 3')
      wrapper.unmount()
    })
  })

  /* ─── Navigation ─── */
  describe('navigation', () => {
    it('emits update:currentIndex on next via arrow click', async () => {
      const wrapper = mountLb({ arrowNav: true })
      const nextBtn = wrapper.find('.lb-arrow.right')
      await nextBtn.trigger('click')
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(1)
      wrapper.unmount()
    })

    it('emits update:currentIndex on prev via arrow click', async () => {
      const wrapper = mountLb({ arrowNav: true, currentIndex: 1 })
      const prevBtn = wrapper.find('.lb-arrow.left')
      await prevBtn.trigger('click')
      const emitted = wrapper.emitted('update:currentIndex')
      expect(emitted).toBeTruthy()
      expect(emitted![0][0]).toBe(0)
      wrapper.unmount()
    })

    it('does not go below index 0 on prev', async () => {
      const wrapper = mountLb({ currentIndex: 0, arrowNav: true })
      const prevBtn = wrapper.find('.lb-arrow.left')
      await prevBtn.trigger('click')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })

    it('does not go above data.length - 1 on next', async () => {
      const wrapper = mountLb({ currentIndex: 2, arrowNav: true })
      const nextBtn = wrapper.find('.lb-arrow.right')
      await nextBtn.trigger('click')
      expect(wrapper.emitted('update:currentIndex')).toBeFalsy()
      wrapper.unmount()
    })
  })

  /* ─── Zoom via LightboxViewer ─── */
  describe('zoom', () => {
    it('LightboxViewer zoomIn/zoomOut/resetZoom via toolbar buttons', async () => {
      // Mount LightboxViewer directly to test zoom internal state
      const { default: LightboxViewer } = await import('../components/LightboxViewer.vue')
      const wrapper = mount(LightboxViewer, {
        props: {
          file: mockFiles[0],
          isVideo: false,
          onDownload: () => {},
          onOpenSource: () => {},
        },
        global: {
          stubs: { Teleport: { template: '<slot />', props: ['to'] } },
        },
      })
      // Initial zoom label is 100%
      const label = wrapper.find('.lbv-zoom-label')
      expect(label.exists()).toBe(true)
      expect(label.text()).toBe('100%')

      // Zoom in
      const zoomInBtn = wrapper.find('.lbv-btn[title="Zoom in"]')
      await zoomInBtn.trigger('click')
      expect(label.text()).toBe('140%')

      // Zoom in again
      await zoomInBtn.trigger('click')
      expect(label.text()).toBe('196%')

      // Reset zoom
      const resetBtn = wrapper.find('.lbv-btn[title="Reset zoom"]')
      await resetBtn.trigger('click')
      expect(label.text()).toBe('100%')

      // Zoom out
      const zoomOutBtn = wrapper.find('.lbv-btn[title="Zoom out"]')
      await zoomOutBtn.trigger('click')
      expect(label.text()).toBe('71%')

      wrapper.unmount()
    })
  })

  /* ─── Tags ─── */
  describe('tags', () => {
    it('renders tag chips from current file', () => {
      const wrapper = mountLb({ tagPanel: true, currentIndex: 0 })
      const chips = wrapper.findAll('.tag-chip')
      const tagTexts = chips.map(c => c.text())
      expect(tagTexts).toContain('tag1')
      expect(tagTexts).toContain('tag2')
      wrapper.unmount()
    })

    it('shows "No tags" when file has empty tags', () => {
      const wrapper = mountLb({ tagPanel: true, currentIndex: 2 })
      expect(wrapper.find('.lb-meta-text').text()).toBe('No tags')
      wrapper.unmount()
    })
  })

  /* ─── Close behavior ─── */
  describe('close', () => {
    it('close button triggers doClose', async () => {
      const wrapper = mountLb()
      const closeBtn = wrapper.find('.lightbox-close')
      expect(closeBtn.exists()).toBe(true)
      await closeBtn.trigger('click')
      await new Promise(r => setTimeout(r, 250))
      expect(wrapper.emitted('close')).toBeTruthy()
      wrapper.unmount()
    })
  })
})
