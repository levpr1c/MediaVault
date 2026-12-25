/**
 * GALLERY FILTER TAGS vs LIGHTBOX MARKS (owner, 2026-12-26).
 *
 * Selecting a tag in the gallery's search field filters the wall, but opening
 * the Lightbox from a tile must NOT show those active filter tags as selected
 * chips in the viewer panel: «когда у меня в поиске галереи выделен тег, он не
 * должен в Lightbox выделяться». Closing the viewer restores the shared
 * selection from the wall's own filter so the gallery UI stays truthful.
 */

import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { useGalleryTagSelection } from '../mediavault/views/gallery/ui/use-gallery-tag-selection'
import { useLightboxBridge } from '../mediavault/views/gallery/core/lightbox/bridge'
import { clearSelection, setSelection, tagSelection } from '@/shared/tagSelect'

function row(name: string, tags: string): GalleryFile {
  return {
    path: `gallery/${name}`,
    name,
    tags,
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
  }
}

const Host = defineComponent({
  setup() {
    useGalleryTagSelection()
    return () => h('div')
  },
})

function bridgeFromSetup(): ReturnType<typeof useLightboxBridge> {
  const holder: { current: ReturnType<typeof useLightboxBridge> | null } = { current: null }
  const Probe = defineComponent({
    setup() {
      holder.current = useLightboxBridge()
      return () => h('div')
    },
  })
  mount(Probe)
  if (holder.current === null) throw new Error('bridge was not resolved')
  return holder.current
}

beforeEach(() => {
  window.localStorage?.clear()
  setActivePinia(createPinia())
  clearSelection()
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})

afterEach(() => {
  delete (window as unknown as { __lbState?: unknown }).__lbState
  delete (window as unknown as { Lb?: unknown }).Lb
  vi.unstubAllGlobals()
  clearSelection()
})

describe('gallery filter tags do not pre-select chips in the Lightbox', () => {
  it('opens the viewer with an empty shared selection and restores it on close', async () => {
    const store = useGalleryStore()
    store.$patch({
      items: [row('a.jpg', 'big_breasts'), row('b.jpg', 'big_ass')],
      selectedTags: ['big_breasts'],
    })
    mount(Host)
    await nextTick()
    await nextTick()
    expect(tagSelection.value).toEqual(['big_breasts'])

    let opts: Record<string, unknown> | undefined
    const open = vi.fn((_idx: number, _data: unknown, o: Record<string, unknown>) => {
      opts = o
      ;(window as unknown as { __lbState: { isOpen: boolean } }).__lbState = { isOpen: true }
    })
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }

    const bridge = bridgeFromSetup()
    bridge.open([...store.paged], 0)
    await nextTick()

    expect(open).toHaveBeenCalledTimes(1)
    // The active gallery filter stays on the wall, but no tag arrives marked in
    // the viewer's tag panel.
    expect(store.selectedTags).toEqual(['big_breasts'])
    expect(tagSelection.value).toEqual([])
    expect(typeof opts?.['onClose']).toBe('function')

    // Closing the viewer restores the active filter as the wall's marks.
    ;(window as unknown as { __lbState: { isOpen: boolean } }).__lbState = { isOpen: false }
    ;(opts?.['onClose'] as () => void)()
    await nextTick()
    expect(tagSelection.value).toEqual(['big_breasts'])
    expect(store.selectedTags).toEqual(['big_breasts'])
  })

  it('does not let the clear-on-open touch the wall filter through the mirror', async () => {
    const store = useGalleryStore()
    store.$patch({ items: [row('a.jpg', 'big_breasts')], selectedTags: ['big_breasts'] })
    setSelection(['big_breasts'])
    mount(Host)
    await nextTick()

    const open = vi.fn(() => {
      ;(window as unknown as { __lbState: { isOpen: boolean } }).__lbState = { isOpen: true }
    })
    ;(window as unknown as { Lb: unknown }).Lb = { open, close: vi.fn() }
    bridgeFromSetup().open([...store.paged], 0)
    await nextTick()
    await nextTick()

    expect(store.selectedTags).toEqual(['big_breasts'])
    expect(store.filtered.map((f) => f.name)).toEqual(['a.jpg'])
  })
})
