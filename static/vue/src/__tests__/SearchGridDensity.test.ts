/**
 * Search result grid density on desktop.
 *
 * The owner asked for exact column counts per density preset on desktop:
 * S = 9, M = 7, L = 6. MasonryWall's width-driven auto layout (`CARD_WIDTHS`)
 * stays for phones/tablets; on `>= 1100px` both minColumns and maxColumns are
 * pinned to the preset so the count cannot float with the container width.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'

import ContentSearch from '../mediavault/components/ContentSearch.vue'
import {
  DESKTOP_COLUMNS,
  DESKTOP_QUERY,
  CARD_WIDTHS,
} from '../mediavault/views/search/ContentSearchShared'
import { useMasonry } from '../composables/useMasonry'

const masonryStub = {
  name: 'MasonryWall',
  props: ['items', 'columnWidth', 'minColumns', 'maxColumns', 'gap', 'rowMajor'],
  template: `
    <div class="masonry-stub">
      <div v-for="(item, i) in items" :key="i">
        <slot :item="item" :column="0" :column-count="1" :row="i" :index="i" />
      </div>
    </div>
  `,
}

const SEARCH_PAYLOAD = {
  results: {
    rule34: {
      results: [{ id: 1, preview_url: 'https://example.com/1.jpg', file_count: 1 }],
      total: 1,
    },
  },
  cat_colors: {},
}

function json(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data }
}

function stubMatchMedia(desktop: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === DESKTOP_QUERY ? desktop : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

function installShell(): void {
  const el = document.createElement('div')
  el.id = 'app'
  el.dataset.role = 'admin'
  document.body.appendChild(el)
}

async function mountSearch(desktop: boolean): Promise<VueWrapper> {
  stubMatchMedia(desktop)
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    if (u.includes('/api/settings')) return Promise.resolve(json({}))
    if (u.includes('/api/tags/autocomplete')) return Promise.resolve(json([]))
    if (u.includes('/api/tags/frequencies')) return Promise.resolve(json({}, 404))
    if (u.includes('/api/content-mgmt/search')) return Promise.resolve(json(SEARCH_PAYLOAD))
    return Promise.resolve(json({}, 404))
  })
  vi.stubGlobal('fetch', fn)

  const wrapper = mount(ContentSearch, {
    attachTo: document.body,
    global: { stubs: { MasonryWall: masonryStub, teleport: true } },
  })
  await flushPromises()
  await wrapper.find('.cs-input').setValue('test')
  await wrapper.find('.cs-search-btn').trigger('click')
  await flushPromises()
  return wrapper
}

function wallProps(wrapper: VueWrapper): { min: unknown; max: unknown } {
  const wall = wrapper.findComponent({ name: 'MasonryWall' })
  expect(wall.exists()).toBe(true)
  return { min: wall.props('minColumns'), max: wall.props('maxColumns') }
}

beforeEach(() => {
  document.body.innerHTML = ''
  installShell()
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('desktop column presets', () => {
  it('exports the owner-approved counts: S=9, M=7, L=6', () => {
    expect(DESKTOP_COLUMNS).toEqual({ s: 9, m: 7, l: 6 })
    expect(DESKTOP_QUERY).toBe('(min-width: 1100px)')
    // width presets stay available for the non-desktop auto layout
    expect(CARD_WIDTHS).toEqual({ s: 140, m: 180, l: 280 })
  })

  it('pins exact min/max columns on a desktop and follows the S/M/L selector', async () => {
    const wrapper = await mountSearch(true)

    // default card size is M → 7 columns
    expect(wallProps(wrapper)).toEqual({ min: 7, max: 7 })

    const sizeButtons = wrapper.findAll('.cs-top-card-size .cs-page-size-btn')
    expect(sizeButtons.map(b => b.text())).toEqual(['S', 'M', 'L'])

    await sizeButtons[0]!.trigger('click')
    expect(wallProps(wrapper)).toEqual({ min: 9, max: 9 })

    await sizeButtons[2]!.trigger('click')
    expect(wallProps(wrapper)).toEqual({ min: 6, max: 6 })

    await sizeButtons[1]!.trigger('click')
    expect(wallProps(wrapper)).toEqual({ min: 7, max: 7 })

    wrapper.unmount()
  })

  it('keeps the width-driven auto layout below the desktop breakpoint', async () => {
    const wrapper = await mountSearch(false)
    expect(wallProps(wrapper)).toEqual({ min: undefined, max: undefined })

    const sizeButtons = wrapper.findAll('.cs-top-card-size .cs-page-size-btn')
    await sizeButtons[0]!.trigger('click')
    expect(wallProps(wrapper)).toEqual({ min: undefined, max: undefined })

    wrapper.unmount()
  })
})

describe('useMasonry — min/max column pass-through', () => {
  it('stays undefined by default and tracks reactive min/max refs', () => {
    const min = ref<number | undefined>(undefined)
    const max = ref<number | undefined>(undefined)
    const r = useMasonry({
      columnWidth: ref(180),
      minColumns: min,
      maxColumns: max,
    })

    expect(r.masonryMinColumns.value).toBeUndefined()
    expect(r.masonryMaxColumns.value).toBeUndefined()

    min.value = 7
    max.value = 7
    expect(r.masonryMinColumns.value).toBe(7)
    expect(r.masonryMaxColumns.value).toBe(7)
  })

  it('accepts plain numbers and getters', () => {
    const r = useMasonry({
      columnWidth: ref(180),
      minColumns: 6,
      maxColumns: () => 6,
    })
    expect(r.masonryMinColumns.value).toBe(6)
    expect(r.masonryMaxColumns.value).toBe(6)
  })
})
