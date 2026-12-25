/**
 * SIDEBAR TAG-CHIP ANIMATION ON PAGE CHANGE (owner, 2026-12-26):
 * «Также добавь анимацию смены тегов в сайдбаре при переключении страниц в галерее.»
 *
 * ── THE CONTRACT ─────────────────────────────────────────────────────────────
 * Chips are real `<button class="gv-chip">` controls (aria-pressed, raw tag
 * click intact) animated by motion-v's `v-motion` directive with opacity +
 * transform (`y`, tiny `scale`) only — no layout animation, no wrapper, so the
 * `.gv-chips` flex geometry and sticky panel are untouched. A pager page switch
 * re-keys the chips (page epoch) and replays a short stagger; a tag-chip click
 * that filters and resets the page in the same tick does NOT re-key existing
 * chips, preserving the DOM/focus. Disappearing chips unmount immediately (no
 * exit overlay) so they cannot swallow clicks meant for the new chips.
 *
 * Reduced motion uses `useReducedMotion()` (motion-v): `initial: false`,
 * transition duration 0, and `data-motion="reduce"` on the root. No `@media`
 * gate is added to the SFC (the stylesheet gate count stays pinned).
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import GallerySidebar from '../mediavault/views/gallery/ui/GallerySidebar.vue'
import {
  resetCategoryMap,
  sidebarChipMotion,
} from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { setSelection } from '@/shared/tagSelect'
import { readUi, stripSfcComments } from './galleryCss'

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

function pad(index: number): string {
  return String(index).padStart(2, '0')
}

const PAGE_1 = Array.from({ length: 30 }, (_, i) =>
  row(`a-${pad(i)}.jpg`, 'shared_tag,page_one_tag'),
)
const PAGE_2 = Array.from({ length: 5 }, (_, i) =>
  row(`b-${pad(i)}.jpg`, 'shared_tag,page_two_tag'),
)

let wrapper: VueWrapper | null = null

function mockMotion(reduce: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: reduce && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  )
}

async function mountSidebar(reduce = false): Promise<ReturnType<typeof useGalleryStore>> {
  mockMotion(reduce)
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: [...PAGE_1, ...PAGE_2], page: 1, perPage: 30, selectedTags: [], query: '' })
  wrapper = mount(GallerySidebar, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  await wrapper.vm.$nextTick()
  return store
}

function chip(tag: string) {
  return wrapper?.find(`[data-testid="sidebar-chip"][data-tag="${tag}"]`)
}

beforeEach(() => {
  window.localStorage?.clear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  resetCategoryMap()
  setSelection([])
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  setSelection([])
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetCategoryMap()
})

describe('sidebar chip motion options · pure', () => {
  it('animates opacity and transform only, and the last chip ends with the file flight', () => {
    const totalMs = 640
    const first = sidebarChipMotion(false, 0, totalMs, 10)
    const later = sidebarChipMotion(false, 5, totalMs, 10)
    const last = sidebarChipMotion(false, 10, totalMs, 10)
    const clamped = sidebarChipMotion(false, 100, totalMs, 10)

    expect(first.initial).toEqual({ opacity: 0, y: 4, scale: 0.96 })
    expect(first.animate).toEqual({ opacity: 1, y: 0, scale: 1 })
    // Transform/opacity only — no width/height/layout keys.
    for (const state of [first.initial, first.animate]) {
      if (state === false) continue
      expect(Object.keys(state).sort()).toEqual(['opacity', 'scale', 'y'])
    }
    expect(first.transition.duration).toBeGreaterThan(0)
    expect(first.transition.ease).toEqual([0.22, 1, 0.36, 1])
    expect(first.transition.delay).toBe(0)
    expect(later.transition.delay ?? 0).toBeGreaterThan(first.transition.delay ?? 0)
    // The tail is exact: last delay + duration == the wall's page flight length.
    expect((last.transition.delay ?? 0) + last.transition.duration).toBeCloseTo(totalMs / 1000, 5)
    expect(clamped.transition.delay).toBeLessThanOrEqual(
      Math.max(0, totalMs / 1000 - first.transition.duration) + 1e-9,
    )
  })

  it('collapses completely under reduced motion', () => {
    const reduced = sidebarChipMotion(true, 10)
    expect(reduced.initial).toBe(false)
    expect(reduced.animate).toEqual({ opacity: 1, y: 0, scale: 1 })
    expect(reduced.transition.duration).toBe(0)
    expect(reduced.transition.delay).toBeUndefined()
  })
})

describe('sidebar motion wiring · source', () => {
  const source = readUi('GallerySidebar.vue')
  const template = source
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  it('synchronises the chip tail with the wall page-flight duration', () => {
    expect(source).toContain("import { galleryPageFlightMs } from '../core/transition/use-grid-transition'")
    expect(source).toContain('galleryPageFlightMs.value')
  })

  it('uses reduced-motion gate + keyed CSS animation (no directive update restart)', () => {
    expect(source).toContain("from 'motion-v'")
    expect(source).toContain('useReducedMotion')
    // The v-motion directive used to re-run animateChanges on updates and played
    // the entrance twice; the keyed CSS animation cannot be restarted by a render.
    expect(template).not.toContain('v-motion=')
    expect(template).toContain('data-enter="true"')
    expect(template).toContain(':data-motion="reduceMotion ? \'reduce\' : undefined"')
    const css = readUi('GallerySidebar.css')
    expect(css).toContain('@keyframes gv-chip-enter')
    expect(css).toContain('animation: gv-chip-enter')
    // No local reduced-motion media block is added to this SFC.
    expect(stripSfcComments(source)).not.toMatch(/@media\s*\(prefers-reduced-motion/)
  })

  it('keeps the chip a real button with its click and aria-pressed intact', () => {
    expect(template).toMatch(/<button[\s\S]{0,240}class="gv-chip"/)
    expect(template).toContain('type="button"')
    expect(template).toContain(':aria-pressed="isSelected(chip.tag)"')
    expect(template).toContain('@click="onChipClick(chip.tag)"')
  })
})

describe('sidebar motion · mounted page-change behavior', () => {
  it('re-keys chips on a pager page switch, keeping buttons clickable and aria-pressed real', async () => {
    const store = await mountSidebar(false)
    expect(wrapper?.get('[data-slot="sidebar"]').attributes('data-motion')).toBeUndefined()

    const before = chip('shared_tag')
    expect(before?.element.tagName).toBe('BUTTON')
    expect(before?.attributes('aria-pressed')).toBe('false')
    expect(chip('page_one_tag')?.exists()).toBe(true)

    store.setPage(2)
    await wrapper?.vm.$nextTick()

    // Page switch re-keyed the chip list (new button node), old page-only tag gone.
    const after = chip('shared_tag')
    expect(after?.exists()).toBe(true)
    expect(after?.element).not.toBe(before?.element)
    expect(chip('page_one_tag')?.exists()).toBe(false)
    expect(after?.attributes('aria-pressed')).toBe('false')

    // A tag chip click on page 2 filters and resets page to 1: existing chips are
    // NOT re-keyed (no focus/DOM loss), and the button is still the same control.
    await after?.trigger('click')
    await wrapper?.vm.$nextTick()

    const afterClick = chip('shared_tag')
    expect(afterClick?.element).toBe(after?.element)
    expect(afterClick?.attributes('aria-pressed')).toBe('true')
    expect(store.selectedTags).toEqual(['shared_tag'])
    expect(store.page).toBe(1)
  })

  it('publishes data-motion="reduce" when the reader prefers reduced motion', async () => {
    await mountSidebar(true)
    expect(wrapper?.get('[data-slot="sidebar"]').attributes('data-motion')).toBe('reduce')

    const control = chip('shared_tag')
    expect(control?.element.tagName).toBe('BUTTON')
    expect(control?.attributes('aria-pressed')).toBe('false')
    await control?.trigger('click')
    await wrapper?.vm.$nextTick()
    expect(useGalleryStore().selectedTags).toEqual(['shared_tag'])
  })
})
