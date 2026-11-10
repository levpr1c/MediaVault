/**
 * ITEM 5 — the sort control is ONE button that opens a menu.
 *
 * The owner's words: «кнопка name newest lastest должна быть кнопкой, а не списком
 * как щас» — the name/newest/oldest control must be a button, not a list. So this
 * suite is about the ARIA STATE MACHINE, not about markup: a menu button that
 * cannot be opened from the keyboard, cannot be escaped, or cannot return focus
 * is worse than the three buttons it replaced, because a sighted user can always
 * reach it with the mouse and a keyboard user cannot reach it at all.
 *
 * ── WHAT IS MOUNTED, AND WHY THE REAL COMPONENT ───────────────────────────────
 * `SettingsToolbar.vue` itself, over the real store. The alternative — asserting
 * on the template text — cannot tell a working menu from a `<div>` that merely
 * mentions `aria-haspopup`: the wiring being tested here is between a keydown, a
 * focus move, a store write and a persistence write, and only a mounted tree
 * exercises all four.
 *
 * The store fires `load()` from its setup body, so `fetch` is stubbed the same
 * way `GalleryUiChromeControls` stubs it; an unstubbed mount would outlive the
 * test with a real request in flight.
 *
 * ── THE STATE MACHINE, STATED ONCE ────────────────────────────────────────────
 * Six states, two of them per-key:
 *
 *   closed + trigger focused
 *     Enter | Space          → OPEN, focus = the item matching the current sort
 *     ArrowDown              → OPEN, focus = first item
 *     ArrowUp                → OPEN, focus = last item
 *     Escape | Tab           → stays closed
 *
 *   open + an item focused
 *     ArrowDown | ArrowUp    → focus moves one item, WRAPPING at both ends
 *     Home | End             → focus jumps to the first / last item
 *     Enter | Space          → SELECT, close, focus returns to the trigger
 *     Escape                 → close WITHOUT selecting, focus returns
 *     Tab                    → close WITHOUT selecting, focus is NOT stolen
 *     focus leaves the group → close, focus is NOT stolen
 *
 *   open, pointer
 *     click the trigger      → toggle closed
 *     pointerdown outside    → close, focus is NOT stolen
 *     click an item          → SELECT, close, focus returns to the trigger
 *
 * The asymmetry between `Escape` (focus RETURNS) and `Tab` / outside-click
 * (focus is NOT stolen) is the whole of the keyboard contract: a reader who
 * dismissed the menu with Escape must be able to keep typing from the button,
 * and a reader who tabbed away must not be yanked back.
 *
 * ── WHY `menuitemradio` AND NOT `aria-pressed` ─────────────────────────────────
 * The three buttons it replaced each carried `aria-pressed`, which was correct
 * for a toggle button and is NOT correct for an entry in a menu: inside a
 * `role="menu"`, a selectable item is `menuitemradio` + `aria-checked`. Keeping
 * `aria-pressed` on the trigger would announce a button that is permanently
 * "pressed", which is a different claim from "this is the value you picked".
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { PREFS_STORAGE_KEY, PREFS_VERSION } from '../mediavault/views/gallery/core/store/prefs'
import { cssBlock, declaration, atRuleBody } from './galleryCss'

/**
 * The sheet off disk, not `?raw` — `vitest.config.ts` here does NOT enable
 * `css: true` and Vite's CSS plugin intercepts `?raw`, so an import of it yields
 * an empty string and every assertion below would pass vacuously. Same receipt as
 * `galleryCss.ts`.
 */
function readToolbarCss(): string {
  return readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.css'),
    'utf8',
  )
}

let wrapper: VueWrapper | null = null

/**
 * Mount FIRST, then `useGalleryStore()`: the mount creates this test's Pinia
 * and makes it active, so the store call after it returns the SAME instance the
 * component reads. Reversing the two (`useGalleryStore()` before the mount)
 * returns the PREVIOUS test's instance, and every assertion about a selection
 * reads a store the component never wrote to.
 */
function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  return wrapper
}

/** Pinia first, so a test can drive the store before the component exists. */
function withStore(): ReturnType<typeof useGalleryStore> {
  const pinia = createPinia()
  setActivePinia(pinia)
  return useGalleryStore(pinia)
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

/** The `sort` group — `[data-group="sort"]` is the seam two other suites read. */
function sortGroup(): Element {
  const group = root().querySelector('[data-group="sort"]')
  if (group === null) throw new Error('no [data-group="sort"]')
  return group
}

function trigger(): HTMLButtonElement {
  return sortGroup().querySelector('button') as HTMLButtonElement
}

/**
 * `document`, NOT the wrapper.
 *
 * The menu is TELEPORTED to `<body>`, because `.gv-toolbar` is a scroll
 * container and clipped the menu (the blanking defect — see
 * `ITEM 5b · the menu escapes the strip`). A containment query would have found
 * nothing and every assertion below would have failed vacuously; `document`
 * finds the menu wherever it is, so each of these helpers keeps its meaning
 * before and after the teleport.
 */
function menu(): HTMLElement | null {
  return document.querySelector('[role="menu"]')
}

function items(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
}

/** The strip's own groups, in document order — the "nothing vanished" receipt. */
function stripGroups(): (string | null)[] {
  return [
    ...new Set(
      [...root().querySelectorAll('[data-slot="toolbar"] [data-group]')].map((g) =>
        g.getAttribute('data-group'),
      ),
    ),
  ]
}

function strip(): HTMLElement {
  const el = root().querySelector('.gv-toolbar')
  if (el === null) throw new Error('no .gv-toolbar')
  return el as HTMLElement
}

interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/**
 * A rect, with `right`/`bottom` derived — the four values the anchor reads.
 * `getBoundingClientRect` returns all zeros in happy-dom, which is exactly why
 * a positional assertion needs a stub to say anything at all.
 */
function stubRect(el: Element, rect: Rect): void {
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect
}

/** The viewport the anchor clamps into. happy-dom reports 0×0 for both. */
function stubViewport(width: number, height: number): void {
  Object.defineProperty(document.documentElement, 'clientWidth', { value: width, configurable: true })
  Object.defineProperty(document.documentElement, 'clientHeight', { value: height, configurable: true })
}

/** The scroll metrics the overflow cue reads. */
function stubScrollMetrics(el: Element, metrics: { scrollWidth: number; clientWidth: number }): void {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(el, key, { value, configurable: true })
  }
}

/** Two renders: `v-if` inserts the menu on one, the anchor writes its style on the next. */
async function settle(view: VueWrapper): Promise<void> {
  await view.vm.$nextTick()
  await view.vm.$nextTick()
}

/** What a screen reader reads as the selection, in the order it reads the menu. */
function menuState(): { value: string; checked: boolean }[] {
  return items().map((item) => ({
    value: item.getAttribute('data-value') ?? '',
    checked: item.getAttribute('aria-checked') === 'true',
  }))
}

async function press(target: Element, key: string): Promise<void> {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await wrapper!.vm.$nextTick()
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

describe('ITEM 5 · the sort control is ONE button, not a list of three', () => {
  it('renders exactly one control in the sort group, labelled with the current value', () => {
    mountToolbar()
    const store = useGalleryStore()

    expect(items()).toHaveLength(0) // closed: the options are not in the DOM
    const buttons = sortGroup().querySelectorAll('button')
    expect(buttons).toHaveLength(1)

    const label = (buttons[0] as HTMLElement).textContent ?? ''
    expect(label).toContain('Name')
    expect(label).not.toContain('Newest first')
    expect(label).not.toContain('Oldest first')
    expect(store.sort).toBe('name')
  })

  it('follows the store: changing the value anywhere re-labels the one button', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    store.setSort('newest')
    await view.vm.$nextTick()

    expect(trigger().textContent).toContain('Newest first')
    expect(sortGroup().querySelectorAll('button')).toHaveLength(1)
  })

  it('carries NO aria-pressed — the selection moved to aria-checked on the items', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    expect(sortGroup().querySelector('[aria-pressed]')).toBeNull()
    expect(menuState()).toEqual([
      { value: 'name', checked: true },
      { value: 'newest', checked: false },
      { value: 'oldest', checked: false },
    ])
  })

  it('keeps the group seam and the strip order the other suites read', () => {
    mountToolbar()
    const group = sortGroup()

    expect(group.getAttribute('role')).toBe('group')
    expect(group.getAttribute('aria-label')).toBe('Sort')
    expect(group.closest('[data-slot="toolbar"]')).not.toBeNull()

    const order = [
      ...new Set([...root().querySelectorAll('[data-slot="toolbar"] [data-group]')].map((g) => g.getAttribute('data-group'))),
    ]
    expect(order[0]).toBe('density')
    expect(order[1]).toBe('sort')
    expect(order[order.length - 1]).toBe('per-page')
  })
})

describe('ITEM 5 · the ARIA wiring is honest in both states', () => {
  it('closed: haspopup + expanded=false, and NO dangling aria-controls', () => {
    mountToolbar()
    const button = trigger()

    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    // A control id pointing at a menu that is not rendered is the same defect
    // `GalleryUiAccessibilityFloor` records for the sidebar panel: a reference to
    // an absent element.
    expect(button.hasAttribute('aria-controls')).toBe(false)
    expect(menu()).toBeNull()
  })

  it('open: expanded=true and aria-controls names the menu that EXISTS', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    const id = trigger().getAttribute('aria-controls')
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(id).toBeTruthy()
    expect(menu()!.id).toBe(id)
    expect(document.getElementById(id!)!.getAttribute('role')).toBe('menu')
  })

  it('the menu is the SORT menu and it is labelled, so a reader knows what opened', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    expect(menu()!.getAttribute('aria-label')).toBe('Sort')
    expect(items().map((i) => i.getAttribute('data-value'))).toEqual(['name', 'newest', 'oldest'])
  })
})

describe('ITEM 5 · the keyboard state machine', () => {
  it('Enter opens it on the CURRENT value, not on the first item', async () => {
    const store = useGalleryStore()
    store.setSort('oldest')
    const view = mountToolbar()

    await press(trigger(), 'Enter')

    expect(menu()).not.toBeNull()
    expect(document.activeElement?.getAttribute('data-value')).toBe('oldest')
  })

  it('Space opens it too, and the space keypress does not scroll the strip', async () => {
    const view = mountToolbar()
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    trigger().dispatchEvent(event)
    await view.vm.$nextTick()

    expect(menu()).not.toBeNull()
    // `preventDefault` is the only thing stopping Space from paging the document.
    expect(event.defaultPrevented).toBe(true)
  })

  it('ArrowDown opens on the first item and ArrowUp on the last', async () => {
    const first = mountToolbar()
    await press(trigger(), 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-value')).toBe('name')
    first.unmount()
    wrapper = null

    mountToolbar()
    await press(trigger(), 'ArrowUp')
    expect(document.activeElement?.getAttribute('data-value')).toBe('oldest')
  })

  it('arrows walk the items and WRAP at both ends', async () => {
    mountToolbar()
    await press(trigger(), 'ArrowDown')
    await press(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-value')).toBe('newest')
    await press(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-value')).toBe('oldest')
    await press(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-value')).toBe('name')
    await press(document.activeElement as Element, 'ArrowUp')
    expect(document.activeElement?.getAttribute('data-value')).toBe('oldest')
  })

  it('Home and End jump to the ends', async () => {
    mountToolbar()
    await press(trigger(), 'ArrowDown')
    await press(document.activeElement as Element, 'End')
    expect(document.activeElement?.getAttribute('data-value')).toBe('oldest')
    await press(document.activeElement as Element, 'Home')
    expect(document.activeElement?.getAttribute('data-value')).toBe('name')
  })

  it('exactly one item is tabbable at a time — the rest leave the tab order', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    const stops = items().map((i) => i.getAttribute('tabindex'))
    expect(stops.filter((s) => s === '0')).toHaveLength(1)
    expect(stops.filter((s) => s === '-1')).toHaveLength(2)
  })

  it('Enter selects the focused item, closes, and hands focus BACK to the trigger', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    await press(trigger(), 'ArrowDown')
    await press(document.activeElement as Element, 'ArrowDown')
    await press(document.activeElement as Element, 'Enter')

    expect(store.sort).toBe('newest')
    expect(menu()).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
    expect(trigger().textContent).toContain('Newest first')
  })

  it('Space selects exactly like Enter', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    await press(trigger(), 'ArrowUp')
    await press(document.activeElement as Element, ' ')

    expect(store.sort).toBe('oldest')
    expect(document.activeElement).toBe(trigger())
  })

  it('a selection is PERSISTED, through the same store action the buttons used', async () => {
    const view = mountToolbar()
    await press(trigger(), 'ArrowDown')
    await press(document.activeElement as Element, 'End')
    await press(document.activeElement as Element, 'Enter')

    const stored = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) as string)
    expect(stored.v).toBe(PREFS_VERSION)
    expect(stored.sort).toBe('oldest')
    // And it RESET the page, because the setter is the store's, not a local copy.
    expect(useGalleryStore().page).toBe(1)
  })

  it('Escape closes WITHOUT selecting and returns focus to the trigger', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    await press(trigger(), 'ArrowDown')
    await press(document.activeElement as Element, 'ArrowDown')
    await press(document.activeElement as Element, 'Escape')

    expect(store.sort).toBe('name')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('Escape on the TRIGGER while open closes it, and does not throw', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())
    await press(trigger(), 'Escape')
    expect(menu()).toBeNull()
  })

  it('Tab closes and does NOT steal the focus it just handed on', async () => {
    const view = mountToolbar()
    await press(trigger(), 'ArrowDown')
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    ;(document.activeElement as Element).dispatchEvent(event)
    await view.vm.$nextTick()

    expect(menu()).toBeNull()
    // No `preventDefault` on Tab is the point: the reader's next stop is theirs.
    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).not.toBe(trigger())
  })

  it('focus leaving the group closes it, so Tab cannot walk into a removed menu', async () => {
    const view = mountToolbar()
    await press(trigger(), 'ArrowDown')
    sortGroup().dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }),
    )
    await view.vm.$nextTick()

    expect(menu()).toBeNull()
  })
})

describe('ITEM 5 · pointer dismissal', () => {
  it('a click on the trigger toggles', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())
    expect(menu()).not.toBeNull()
    await (trigger().click(), view.vm.$nextTick())
    expect(menu()).toBeNull()
  })

  it('a pointerdown OUTSIDE the group closes it', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await view.vm.$nextTick()
    expect(menu()).toBeNull()
  })

  it('a pointerdown INSIDE the group — the trigger — does not close it twice', async () => {
    const view = mountToolbar()
    trigger().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await view.vm.$nextTick()
    expect(menu()).toBeNull() // still closed: pointerdown alone never opens

    await (trigger().click(), view.vm.$nextTick())
    trigger().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await view.vm.$nextTick()
    expect(menu()).not.toBeNull() // and it does not close behind the click either
  })

  it('clicking an item selects it, closes, and returns focus to the trigger', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    await (trigger().click(), view.vm.$nextTick())

    ;(items()[2] as HTMLElement).click()
    await view.vm.$nextTick()

    expect(store.sort).toBe('oldest')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })
})

describe('ITEM 5 · the change was MINIMAL', () => {
  it('the other single-select groups keep the button set and their aria-pressed', async () => {
    const view = mountToolbar()
    await view.vm.$nextTick()

    for (const key of ['density', 'grid', 'folder', 'site', 'per-page']) {
      const group = root().querySelector(`[data-group="${key}"]`)!
      const pressed = [...group.querySelectorAll('[aria-pressed]')]
      expect(pressed.length, `${key} lost its aria-pressed buttons`).toBeGreaterThan(0)
      expect(pressed.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    }
  })

  it('density is still the SECOND prism carrier and still a set of toggles', async () => {
    mountToolbar()
    const density = root().querySelector('[data-group="density"]')!
    expect(density.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1)
    expect(
      density.querySelector('[aria-pressed="true"]')!.classList.contains('fx-shine'),
    ).toBe(true)
  })

  it('the sort control stayed in the TOOLBAR — it did not move to the settings page', () => {
    mountToolbar()
    expect(sortGroup().closest('[data-slot="toolbar"]')).not.toBeNull()
    expect(sortGroup().closest('[data-slot="sidebar"]')).toBeNull()
  })

  it('ships motion, and the sheet still has exactly ONE reduced-motion gate', () => {
    // The menu used to open instantly and this suite pinned that absence. On
    // 2026-11-08 the owner asked for the opposite («анимацию выдвижения, выбора и
    // сворачивания … оч резкие, сделай их плавнее»), so the assertion is now about
    // the guarantees that make motion safe rather than about no motion:
    //
    //   · enter 180ms / leave 130ms — the owner's ranges, on one sheet;
    //   · the chosen row's plate fades instead of snapping;
    //   · all of it sits in the block that already existed, so the per-file gate
    //     count is still 1 (`GalleryUiFxMotionGates` pins exactly that), and
    //     reduced-motion turns every new transition off.
    const view = mountToolbar()
    view.unmount()
    wrapper = null

    const css = readToolbarCss()
    expect(css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).toHaveLength(1)

    expect(declaration(cssBlock(css, '.gv-sort-menu-enter-active'), 'transition')).toContain('180ms')
    expect(declaration(cssBlock(css, '.gv-sort-menu-leave-active'), 'transition')).toContain('130ms')
    expect(declaration(cssBlock(css, '.gv-menu-item'), 'transition')).not.toBeNull()

    const gate = atRuleBody(css, '@media (prefers-reduced-motion: reduce)')
    for (const selector of ['.gv-sort-menu-enter-active', '.gv-sort-menu-leave-active', '.gv-menu-item']) {
      expect(gate, `${selector} animates under reduced motion`).toContain(selector)
    }
  })
})

/**
 * ITEM 5b — THE BLANKING DEFECT, AND THE CLIPPING BESIDE IT.
 *
 * ── THE MEASUREMENT (Chromium 1440x900, live server on :5050) ─────────────────
 * Closed: the strip renders fully. Opened: the strip's contents VANISH and the
 * menu is not painted either, twice in a row across two captures. Measured
 * values with the menu open:
 *
 *   `.gv-toolbar`  computed `overflow: auto / auto`   rect y = 72..111 (39px)
 *   the menu       `position: absolute`, z-index 30, opacity 1, transform none,
 *                  rect y = 38..145 (112 × 107)
 *   `.gv-toolbar.scrollTop` === 73
 *   `checkVisibility()` true for both; every ancestor opacity 1 / visible /
 *                  no transform / no filter / `contain: none`
 *
 * ── THE TWO CAUSES, BOTH OF THEM STRUCTURAL ───────────────────────────────────
 * 1. `overflow-y` was NEVER DECLARED. `overflow-x: auto` alone does not leave
 *    `overflow-y` at `visible`: per CSS Overflow, when one axis is not
 *    `visible` and the other is, the `visible` one COMPUTES TO `auto`. So the
 *    strip was a two-axis scroll container at 39px tall.
 * 2. The menu sat inside that container. `openSortMenu` focuses a menu item on
 *    the next tick; that item is 73px outside the strip's box, so the browser
 *    scrolled the nearest scrollport to reveal it — and the nearest scrollport
 *    was the strip, whose own content then left its clip box. THAT is the
 *    blanking, and it is a SCROLL, not an opacity/visibility/transform/filter
 *    artefact. The same overflow is what also clipped the 107px menu.
 *
 * ── WHAT happy-dom CAN AND CANNOT PROVE ABOUT IT ─────────────────────────────
 * It CANNOT prove "focusing does not scroll" — there is no layout engine, so no
 * scrollport exists to scroll — and it CANNOT prove "the menu is visible". What
 * it CAN pin is the structure that removes the cause, which is what the
 * assertions below do: the menu is outside the scrolling ancestor, every focus
 * carries `preventScroll`, the strip declares a vertical overflow that is not a
 * scrollport, and the anchor is recomputed on scroll and resize.
 * **The visual confirmation of the blanking itself needs a browser.**
 */
describe('ITEM 5b · opening the menu cannot blank the strip', () => {
  it('the menu is teleported OUT of the scrolling ancestor that clipped it', async () => {
    const view = mountToolbar()
    await (trigger().click(), view.vm.$nextTick())

    expect(menu()).not.toBeNull()
    // The defect's own root: the menu was a descendant of `overflow-x: auto`.
    expect(menu()!.closest('.gv-toolbar')).toBeNull()
    expect(document.body.contains(menu()!)).toBe(true)
    // The teleport hands the node to `<body>` directly. VTU stubs the wrapping
    // `<Transition>` by default, so in this harness the node's parent is the
    // `<transition-stub>` that sits at body level — either way it is the top of
    // the document, never the strip.
    const host = menu()!.parentElement!
    expect(host === document.body || host.parentElement === document.body).toBe(true)
  })

  it('EVERY group is still in the strip, with all of its buttons, while the menu is open', async () => {
    const view = mountToolbar()
    const before = stripGroups()
    const paintedBefore = [...root().querySelectorAll('.gv-btn')].length

    await (trigger().click(), settle(view))

    // Not "the menu is present" — the STRIP is unchanged. This is the receipt for
    // "with the menu open, every toolbar group is still painted and laid out".
    expect(stripGroups()).toEqual(before)
    // ITEM 7 added the `tagged` toggle between `site` and `per-page`, and the
    // art/real pills (`kind`) joined the content filters on 2026-11-10, so this
    // receipt is 8 groups rather than 6. It is a receipt and not a "nothing
    // changed" assertion: what it protects is that opening the menu leaves the
    // STRIP alone, and that every group is still painted while it is open.
    expect(stripGroups()).toEqual([
      'density', 'sort', 'grid', 'folder', 'kind', 'site', 'tagged', 'per-page',
    ])
    expect([...root().querySelectorAll('.gv-btn')]).toHaveLength(paintedBefore)
    expect(root().querySelectorAll('[data-slot="toolbar"] [role="group"]')).toHaveLength(8)
  })

  it('the strip declares a vertical overflow that is NOT a scrollport', () => {
    const stripRule = cssBlock(readToolbarCss(), '.gv-toolbar')

    expect(declaration(stripRule, 'overflow-x')).toBe('auto')
    // Asserted as `hidden`, not as "not auto/scroll": a bare `overflow-x: auto`
    // with `overflow-y` UNSET already computes `overflow-y` to `auto` (CSS
    // Overflow §3), which is the state the defect was measured in. Only an
    // explicit declaration changes the computed value, so the pin must be the
    // value, not the absence of the forbidden ones.
    expect(declaration(stripRule, 'overflow-y')).toBe('hidden')
  })

  it('every focus() the menu performs passes preventScroll', async () => {
    const view = mountToolbar()
    const spy = vi.spyOn(HTMLButtonElement.prototype, 'focus')

    function optionsFor(el: Element): FocusOptions[] {
      return spy.mock.calls.flatMap((call, i) =>
        spy.mock.instances[i] === el ? [((call[0] ?? {}) as FocusOptions)] : [],
      )
    }

    spy.mockClear()
    await press(trigger(), 'ArrowDown')
    const first = document.activeElement as HTMLButtonElement
    expect(optionsFor(first)).not.toHaveLength(0)
    expect(optionsFor(first).every((o) => o.preventScroll === true)).toBe(true)

    // Arrow moves, and the Escape that hands focus BACK to the trigger: the
    // return path scrolls the strip too if it is left bare.
    spy.mockClear()
    await press(first, 'ArrowDown')
    expect(optionsFor(document.activeElement as Element).every((o) => o.preventScroll === true)).toBe(true)

    spy.mockClear()
    await press(document.activeElement as Element, 'Escape')
    expect(optionsFor(trigger())).not.toHaveLength(0)
    expect(optionsFor(trigger()).every((o) => o.preventScroll === true)).toBe(true)

    // …and the selection path, which also returns focus.
    spy.mockClear()
    await press(trigger(), 'Enter')
    await press(document.activeElement as Element, 'Enter')
    expect(optionsFor(trigger()).every((o) => o.preventScroll === true)).toBe(true)

    spy.mockRestore()
    view.unmount()
    wrapper = null
  })
})

describe('ITEM 5b · the menu is placed from the trigger, and follows it', () => {
  const TRIGGER_RECT = { left: 700, top: 72, width: 112, height: 39 }
  /** The menu's natural box, as Chromium measured it: 112 × 107. */
  const MENU = { width: 112, height: 107 }
  /** 39 tall + the 4px gap the anchor puts between trigger and menu. */
  const FIRST_TOP = `${TRIGGER_RECT.top + TRIGGER_RECT.height + 4}px`

  beforeEach(() => {
    stubViewport(1440, 900)
    // happy-dom reports 0 for every layout box, which would make every placement
    // below collapse onto the 8px edge margin and assert nothing. Stubbed as a
    // prototype getter because the menu does not exist until it is opened.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(MENU.width)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(MENU.height)
  })

  it('is `position: fixed` in the sheet and carries its geometry inline', () => {
    // happy-dom injects no stylesheet, so `position` is asserted from the sheet
    // and the geometry from the inline style — the two halves of one decision.
    expect(declaration(cssBlock(readToolbarCss(), '.gv-menu'), 'position')).toBe('fixed')
    // `min-width: 100%` HAD to go: at `fixed` with no width, a percentage
    // resolves against the viewport, so it would have stretched to 1440px.
    expect(declaration(cssBlock(readToolbarCss(), '.gv-menu'), 'min-width')).toBeNull()
    expect(declaration(cssBlock(readToolbarCss(), '.gv-menu'), 'top')).toBeNull()
  })

  it('anchors to the trigger rect on open, below it', async () => {
    const view = mountToolbar()
    stubRect(trigger(), TRIGGER_RECT)
    await (trigger().click(), settle(view))

    expect(menu()!.style.left).toBe('700px')
    expect(menu()!.style.top).toBe(FIRST_TOP)
    expect(menu()!.style.width).toBe('112px')
  })

  it('clamps a menu wider than the viewport instead of hanging off it', async () => {
    const view = mountToolbar()
    stubRect(trigger(), TRIGGER_RECT)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 2000, configurable: true })
    await (trigger().click(), settle(view))

    expect(menu()!.style.width).toBe(`${1440 - 16}px`)
    expect(menu()!.style.left).toBe('8px')
  })

  it('re-anchors when the page scrolls', async () => {
    const view = mountToolbar()
    stubRect(trigger(), TRIGGER_RECT)
    await (trigger().click(), settle(view))

    stubRect(trigger(), { left: 200, top: 400, width: 112, height: 39 })
    window.dispatchEvent(new Event('scroll'))
    await view.vm.$nextTick()

    expect(menu()!.style.left).toBe('200px')
    expect(menu()!.style.top).toBe(`${400 + 39 + 4}px`)
  })

  it('re-anchors when the window resizes', async () => {
    const view = mountToolbar()
    stubRect(trigger(), TRIGGER_RECT)
    await (trigger().click(), settle(view))

    stubRect(trigger(), { left: 40, top: 72, width: 112, height: 39 })
    window.dispatchEvent(new Event('resize'))
    await view.vm.$nextTick()

    expect(menu()!.style.left).toBe('40px')
    expect(menu()!.style.top).toBe(FIRST_TOP)
  })

  it('flips ABOVE the trigger when there is no room below', async () => {
    const view = mountToolbar()
    stubRect(trigger(), { left: 700, top: 800, width: 112, height: 39 })
    await (trigger().click(), settle(view))

    // 800 + 39 + 4 + 107 = 950 > 900 - 8, so it opens upward instead.
    expect(menu()!.style.top).toBe(`${800 - 4 - 107}px`)
  })

  it('closes when the trigger scrolls out from under it, WITHOUT stealing focus', async () => {
    const view = mountToolbar()
    stubRect(trigger(), TRIGGER_RECT)
    await (trigger().click(), settle(view))

    stubRect(trigger(), { left: 700, top: -900, width: 112, height: 39 })
    window.dispatchEvent(new Event('scroll'))
    await view.vm.$nextTick()

    expect(menu()).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    // NOT "focus stays on the item": removing a menu removes the focused element,
    // so focus falls to `<body>` — as it does in a real browser. What must not
    // happen is the one steal the control could commit, which is onto the
    // trigger: that is what `closeSortMenu(true)` does and this is `false`.
    expect(document.activeElement).not.toBe(trigger())
  })

  it('a click INSIDE the teleported menu still selects — it is no longer a group descendant', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    stubRect(trigger(), TRIGGER_RECT)
    await (trigger().click(), settle(view))

    const third = items()[2] as HTMLElement
    third.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await view.vm.$nextTick()
    expect(menu()).not.toBeNull() // the menu owns this press

    third.click()
    await view.vm.$nextTick()
    expect(store.sort).toBe('oldest')
    expect(menu()).toBeNull()
  })
})

describe('ITEM 5 · the strip says so when its content overflows', () => {
  /** The measurement from the report: 1164 of content in 1088 of strip. */
  const OVERFLOW = { scrollWidth: 1164, clientWidth: 1088 }

  function measure(el: HTMLElement, scrollLeft: number): void {
    stubScrollMetrics(el, OVERFLOW)
    Object.defineProperty(el, 'scrollLeft', { value: scrollLeft, configurable: true })
  }

  it('publishes `none` and shows NO cue when everything fits', async () => {
    const view = mountToolbar()
    await settle(view)

    expect(strip().getAttribute('data-overflow')).toBe('none')
    expect(strip().querySelector('.gv-scroll-cue')).toBeNull()
  })

  it('publishes `end` and offers a CUE the owner does not have to discover', async () => {
    const view = mountToolbar()
    measure(strip(), 0)
    window.dispatchEvent(new Event('resize'))
    await view.vm.$nextTick()

    expect(strip().getAttribute('data-overflow')).toBe('end')
    const cue = strip().querySelector('.gv-scroll-cue') as HTMLButtonElement | null
    expect(cue).not.toBeNull()
    expect(cue!.getAttribute('aria-label')).toBeTruthy()
    // It carries no `data-group`: `GallerySortMenu` reads the strip's group order
    // from those, and a scrolling hint is not one of the owner's filter groups.
    expect(cue!.hasAttribute('data-group')).toBe(false)
  })

  it('the cue jumps to the end INSTANTLY — `behavior: auto`, never a motion', async () => {
    const view = mountToolbar()
    const el = strip()
    measure(el, 0)
    const scrollTo = vi.fn()
    Object.defineProperty(el, 'scrollTo', { value: scrollTo, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await view.vm.$nextTick()

    ;(el.querySelector('.gv-scroll-cue') as HTMLElement).click()
    await view.vm.$nextTick()

    expect(scrollTo).toHaveBeenCalledWith({ left: 1164, behavior: 'auto' })
  })

  it('hides the cue once the end is reached, and reports `start` instead', async () => {
    const view = mountToolbar()
    const el = strip()
    measure(el, 0)
    window.dispatchEvent(new Event('resize'))
    await view.vm.$nextTick()

    measure(el, OVERFLOW.scrollWidth - OVERFLOW.clientWidth)
    el.dispatchEvent(new Event('scroll'))
    await view.vm.$nextTick()

    expect(el.getAttribute('data-overflow')).toBe('start')
    expect(el.querySelector('.gv-scroll-cue')).toBeNull()
  })
})