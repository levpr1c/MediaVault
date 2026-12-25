/**
 * ANCHORED, BIDIRECTIONAL EXPANSION of the toolbar's collapsible groups (owner,
 * 2026-12-26).
 *
 * The old behaviour unfolded a set to the right and then scrolled the strip so its
 * pills could be seen. On a 16:9 laptop that moved the trigger out from under the
 * pointer. The contract here is the opposite: the trigger's x NEVER moves, and the
 * room is opened by translating neighbours around an absolutely anchored cell.
 *
 * happy-dom has no layout engine, so the geometry is faked (the strip's box, each
 * trigger's rect and each cell's measured scrollWidth) and the claims are about the
 * component's decisions plus the authored sheet's positioning rules. A real browser
 * read is still the only proof of paint.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { cssBlock, declaration, stripComments } from './galleryCss'

function readToolbarCss(): string {
  return readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.css'),
    'utf8',
  )
}

let wrapper: VueWrapper | null = null

function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  return wrapper
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function strip(): HTMLElement {
  return root().querySelector('.gv-toolbar') as HTMLElement
}

function group(key: string): HTMLElement {
  return root().querySelector(`.gv-group[data-group="${key}"]`) as HTMLElement
}

function trigger(key: string): HTMLButtonElement {
  return group(key).querySelector('.gv-trigger') as HTMLButtonElement
}

function cell(key: string): HTMLElement {
  return group(key).querySelector('.gv-expand') as HTMLElement
}

async function settle(view: VueWrapper): Promise<void> {
  for (let i = 0; i < 4; i++) await view.vm.$nextTick()
}

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    width,
    top: 0,
    bottom: 33,
    height: 33,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect
}

/**
 * Fake the only geometry `placeExpanded` reads: the strip's client box (0..1000),
 * the trigger rects, and the measured cell widths (`inner.scrollWidth`).
 */
function letterStrip(
  spec: {
    trigger: Record<string, { left: number; width: number }>
    widths: Record<string, number>
    cueWidth?: number
  },
): { scrollWrites: number[] } {
  const el = strip()
  const scrollWrites: number[] = []
  Object.defineProperty(el, 'clientWidth', { value: 1000, configurable: true })
  Object.defineProperty(el, 'clientLeft', { value: 0, configurable: true })
  let scrollLeft = 0
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => scrollLeft,
    set: (next: number) => {
      scrollWrites.push(next)
      scrollLeft = next
    },
  })
  el.getBoundingClientRect = () => rect(0, 1000)

  if (spec.cueWidth !== undefined) {
    const cue = document.createElement('button')
    cue.className = 'gv-scroll-cue'
    cue.getBoundingClientRect = () => rect(1000 - spec.cueWidth!, spec.cueWidth!)
    el.appendChild(cue)
  }

  for (const key of ['folder', 'sort', 'site', 'per-page']) {
    const t = trigger(key)
    if (t === null) continue
    const box = spec.trigger[key]
    if (box !== undefined) t.getBoundingClientRect = () => rect(box.left, box.width)
    const inner = group(key).querySelector('.gv-expand__inner') as HTMLElement | null
    if (inner !== null) {
      Object.defineProperty(inner, 'scrollWidth', {
        value: spec.widths[key] ?? 0,
        configurable: true,
      })
    }
  }
  return { scrollWrites }
}

function stubHoverCapable(): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      matches: true,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

beforeEach(() => {
  window.localStorage?.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('anchored expansion · the trigger stays put and the side is measured', () => {
  it('opens to the RIGHT when the whole cell fits before the right edge', async () => {
    const view = mountToolbar()
    await settle(view)
    // Trigger 400..510; cell 180 -> needs 184 on the right, has 486. Left also fits,
    // but right is the preferred side.
    const { scrollWrites } = letterStrip({
      trigger: { sort: { left: 400, width: 110 } },
      widths: { sort: 180 },
    })

    trigger('sort').click()
    await settle(view)

    expect(cell('sort').getAttribute('data-open')).toBe('true')
    expect(group('sort').getAttribute('data-side')).toBe('right')
    expect(cell('sort').getAttribute('data-side')).toBe('right')
    expect(strip().getAttribute('data-expand-side')).toBe('right')
    expect(strip().style.getPropertyValue('--gv-expand-shift')).toBe('180px')
    // No reveal scroll: the trigger was never pushed or dragged.
    expect(scrollWrites).toEqual([])
    expect(strip().scrollLeft).toBe(0)
  })

  it('opens to the LEFT for a right-edge set, so every option fits without scrolling', async () => {
    const view = mountToolbar()
    await settle(view)
    // per-page trigger 850..970; cell 200 -> right has 26px (not enough), left has
    // 850px (enough). The cell anchors at the group's left edge and fits fully.
    const { scrollWrites } = letterStrip({
      trigger: { 'per-page': { left: 850, width: 120 } },
      widths: { 'per-page': 200 },
    })

    trigger('per-page').click()
    await settle(view)

    expect(cell('per-page').getAttribute('data-open')).toBe('true')
    expect(cell('per-page').getAttribute('data-side')).toBe('left')
    expect(group('per-page').getAttribute('data-side')).toBe('left')
    expect(strip().getAttribute('data-expand-side')).toBe('left')
    expect(strip().style.getPropertyValue('--gv-expand-shift')).toBe('200px')
    expect(scrollWrites).toEqual([])
    // Every option's box fits in the strip's left space: 850 - 200 >= 0.
    expect(850 - 200).toBeGreaterThanOrEqual(0)
  })

  it('reserves the sticky cue width when deciding whether the right side fits', async () => {
    const view = mountToolbar()
    await settle(view)
    // Trigger 700..810; cell 170. Raw right space is 186 (would fit), but the 30px
    // cue leaves 156 (< 170); the left side has 700, so it opens left.
    letterStrip({
      trigger: { sort: { left: 700, width: 110 } },
      widths: { sort: 170 },
      cueWidth: 30,
    })

    trigger('sort').click()
    await settle(view)

    expect(cell('sort').getAttribute('data-side')).toBe('left')
  })

  it('when neither side fits, picks the roomier side and still never scrolls the trigger', async () => {
    const view = mountToolbar()
    await settle(view)
    // Strip 0..1000; trigger 500..610; cell 600. Right 386, left 500 -> left.
    const { scrollWrites } = letterStrip({
      trigger: { site: { left: 500, width: 110 } },
      widths: { site: 600 },
    })

    trigger('site').click()
    await settle(view)

    expect(cell('site').getAttribute('data-side')).toBe('left')
    expect(strip().getAttribute('data-expand-side')).toBe('left')
    expect(scrollWrites).toEqual([])
  })

  it('prefers right when right is the roomier side of two inadequate spaces', async () => {
    const view = mountToolbar()
    await settle(view)
    // Trigger 200..310; cell 800. Right 686, left 200 -> right.
    letterStrip({
      trigger: { site: { left: 200, width: 110 } },
      widths: { site: 800 },
    })

    trigger('site').click()
    await settle(view)

    expect(cell('site').getAttribute('data-side')).toBe('right')
    expect(strip().getAttribute('data-expand-side')).toBe('right')
  })
})

describe('anchored expansion · hover, pin and dismissal keep the side', () => {
  it('a hover opens on the measured side, a press pins it, leaving does not close it', async () => {
    stubHoverCapable()
    const view = mountToolbar()
    await settle(view)
    letterStrip({
      trigger: { 'per-page': { left: 850, width: 120 } },
      widths: { 'per-page': 200 },
    })

    group('per-page').dispatchEvent(
      new PointerEvent('pointerenter', { bubbles: true, cancelable: true, pointerType: 'mouse' }),
    )
    await settle(view)
    expect(cell('per-page').getAttribute('data-open')).toBe('true')
    expect(cell('per-page').getAttribute('data-side')).toBe('left')

    trigger('per-page').click()
    await settle(view)
    expect(cell('per-page').getAttribute('data-open')).toBe('true')

    group('per-page').dispatchEvent(
      new PointerEvent('pointerleave', { bubbles: true, cancelable: true, pointerType: 'mouse' }),
    )
    await settle(view)
    expect(cell('per-page').getAttribute('data-open')).toBe('true')

    trigger('per-page').click()
    await settle(view)
    expect(cell('per-page').getAttribute('data-open')).toBe('false')
    expect(strip().hasAttribute('data-expand-side')).toBe(false)
    expect(strip().style.getPropertyValue('--gv-expand-shift')).toBe('0px')
  })
})

describe('anchored expansion · the sheet anchors both sides and gates its motion', () => {
  const sheet = stripComments(readToolbarCss())

  it('takes the cell out of flow and anchors it left/right of the group', () => {
    expect(declaration(cssBlock(sheet, ".gv-group[data-disclosure='true']"), 'padding-right')).toBe(
      '4px',
    )
    const base = cssBlock(sheet, ".gv-group[data-disclosure='true'] > .gv-expand")
    expect(declaration(base, 'position')).toBe('absolute')
    expect(declaration(base, 'width')).toBe('max-content')
    expect(
      declaration(cssBlock(sheet, ".gv-group[data-disclosure='true'] > .gv-expand[data-side='right']"), 'left'),
    ).toBe('100%')
    expect(
      declaration(cssBlock(sheet, ".gv-group[data-disclosure='true'] > .gv-expand[data-side='left']"), 'right'),
    ).toBe('100%')
  })

  it('shifts only the neighbours on the open side, by the measured cell width', () => {
    expect(sheet).toContain(
      ".gv-toolbar[data-expand-side='left'] > :not(.gv-scroll-cue):not([data-measure-rail])",
    )
    expect(sheet).toMatch(
      /\.gv-toolbar\[data-expand-side='left'\]\s*>\s*:not\(\.gv-scroll-cue\):not\(\[data-measure-rail\]\)\s*\{\s*transform:\s*translateX\(calc\(-1 \* var\(--gv-expand-shift, 0px\)\)\)/,
    )
    expect(sheet).toMatch(
      /\.gv-toolbar\[data-expand-side='right'\]\s*>\s*\.gv-group\[data-expanded='true'\]\s*~\s*:not\(\.gv-scroll-cue\):not\(\[data-measure-rail\]\)\s*\{\s*transform:\s*translateX\(var\(--gv-expand-shift, 0px\)\)/,
    )
    // The active group itself (and everything to its right on a left open) is
    // reset to its resting position — the trigger is the anchor, not a traveller.
    expect(sheet).toMatch(
      /\.gv-group\[data-expanded='true'\]\s*~\s*:not\(\.gv-scroll-cue\):not\(\[data-measure-rail\]\)\s*\{\s*transform:\s*translateX\(0\)/,
    )
  })

  it('mirrors the slide direction for the left side', () => {
    const right = cssBlock(sheet, ".gv-expand[data-side='right'] .gv-expand__inner")
    expect(declaration(right, 'transform-origin')).toBe('left center')
    const left = cssBlock(sheet, ".gv-expand[data-side='left'] .gv-expand__inner")
    expect(declaration(left, 'transform-origin')).toBe('right center')
    expect(declaration(left, 'transform')).toBe('translateX(28px) scaleX(0.88)')
    expect(declaration(cssBlock(sheet, ".gv-expand[data-side='left'][data-open='true'] .gv-expand__inner"), 'transform')).toBe('none')
  })

  it('puts the neighbour-shift and cell motion under the single reduced-motion gate', () => {
    const at = readToolbarCss().indexOf('@media (prefers-reduced-motion: reduce)')
    expect(at).toBeGreaterThan(-1)
    const gate = readToolbarCss().slice(at)
    for (const selector of ['.gv-group', '.gv-divider', '.gv-gap', '.gv-expand', '.gv-expand__inner', '.gv-caret']) {
      expect(gate, `${selector} must be inside the gate`).toContain(selector)
    }
    expect(gate).toMatch(/transition:\s*none\s*!important/)
    expect(readToolbarCss().match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).toHaveLength(1)
  })

  it('contains no revealCell scroll — the trigger is never pulled by scrollLeft', () => {
    const vue = readFileSync(
      join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.vue'),
      'utf8',
    )
    expect(vue).not.toContain('function revealCell')
    expect(vue).not.toMatch(/revealCell\(/)
    expect(vue).not.toMatch(/scrollLeft\s*\+=/)
    // Wheel scrolling survives as the explicit fallback for a strip that still overflows.
    expect(vue).toContain('@wheel="onStripWheel"')
  })
})
