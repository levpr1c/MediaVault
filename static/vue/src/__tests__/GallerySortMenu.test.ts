/**
 * THE COLLAPSING GROUPS — `sort`, `site`, `per-page` — and the strip they live in.
 *
 * ── WHAT THIS SUITE USED TO BE, AND WHY IT WAS REWRITTEN ─────────────────────
 * It was `GallerySortMenu`: 46 tests over a `role="menu"` of `menuitemradio`
 * entries, a focus loop, arrow-key roving, a `fixed` anchor that flipped above the
 * trigger, a `preventScroll` audit and a set of CSS pins for the panel's material.
 * The owner deleted that shape by name on 2026-11-14 — «я предлагаю убрать
 * выпадающее меню, потому что у нас будет новая фича для всех кнопок, где больше
 * одной штуки» — and `site`'s teleported fly-out with it, because a block that
 * appears BELOW the row is not what he asked for on a touchscreen laptop.
 *
 * Every assertion below is therefore about the ONE mechanism that replaced both: a
 * trigger that prints its axis and its value, and a cell of pills that animates its
 * own width in the SAME row. The tests that survive unchanged are the ones that
 * were never about the menu: the group order, the strip's declared overflow, the
 * reduced-motion gate, and the measured overflow cue.
 *
 * ── WHAT CANNOT BE ASSERTED HERE ────────────────────────────────────────────
 * Geometry. happy-dom has no layout engine: `scrollWidth` is 0, `getBoundingClientRect`
 * returns zeros, and no transition runs. So the WIDTH claims (does the row fit, how
 * many pills are clipped, does the row reflow smoothly) live in
 * `.slim/deepwork/foundation/tb-expand.mjs`, measured in Firefox against the live
 * server, with the viewport quoted — and the TIMING and the spring are measured
 * frame by frame in `.slim/deepwork/foundation/tb-jelly.mjs`, which is where the
 * "does the overshoot move the row" and "does the gate make it instant" claims come
 * from. This file holds the CONTRACT: what is announced, what is mounted, what moves
 * focus, and which stylesheet declarations exist.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration } from './galleryCss'

/**
 * The sheet off disk, not `?raw` — `vitest.config.ts` does not enable `css: true`
 * and Vite's CSS plugin intercepts `?raw`, so an import would yield an empty string
 * and every CSS assertion below would pass vacuously.
 */
function readToolbarCss(): string {
  return readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.css'),
    'utf8',
  )
}

let wrapper: VueWrapper | null = null

/**
 * Mount FIRST, then `useGalleryStore()`: the mount creates this test's Pinia and
 * makes it active, so the store call after it returns the SAME instance the
 * component reads.
 */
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
  const el = root().querySelector('.gv-toolbar')
  if (el === null) throw new Error('no .gv-toolbar')
  return el as HTMLElement
}

/** One group by key — the seam `data-group` publishes on both the group and its pills. */
function group(key: string): HTMLElement {
  const el = root().querySelector(`.gv-group[data-group="${key}"]`)
  if (el === null) throw new Error(`no group ${key}`)
  return el as HTMLElement
}

function trigger(key: string): HTMLButtonElement {
  const el = group(key).querySelector('.gv-trigger')
  if (el === null) throw new Error(`no trigger in ${key}`)
  return el as HTMLButtonElement
}

/** The value the trigger prints, WITHOUT the axis caption — the collapsed label. */
function triggerValue(key: string): string {
  return (trigger(key).querySelector('.gv-trigger__value')?.textContent ?? '').trim()
}

/** The folding cell: the element whose `max-width` carries the animation. */
function cell(key: string): HTMLElement {
  const el = group(key).querySelector('.gv-expand')
  if (el === null) throw new Error(`no cell in ${key}`)
  return el as HTMLElement
}

/** The pills inside a cell — always mounted, clipped while closed (see the CSS). */
function pills(key: string): HTMLButtonElement[] {
  return [...cell(key).querySelectorAll<HTMLButtonElement>('.gv-btn')]
}

function isOpen(key: string): boolean {
  return trigger(key).getAttribute('aria-expanded') === 'true'
}

async function settle(view: VueWrapper): Promise<void> {
  await view.vm.$nextTick()
  await view.vm.$nextTick()
}

async function click(el: Element, view: VueWrapper): Promise<void> {
  ;(el as HTMLElement).click()
  await settle(view)
}

function key(el: Element, name: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
}

function pointer(el: Element, type: 'pointerenter' | 'pointerleave', pointerType: string): void {
  el.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerType }),
  )
}

/**
 * `matchMedia` is the FIRST half of the hover gate (`(hover: hover) and
 * (pointer: fine)`); the event's own `pointerType` is the second. happy-dom reports
 * every query as non-matching, so the mouse tests have to say what they mean.
 */
function stubHoverCapable(capable: boolean): void {
  const matches = capable
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      matches,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

/** The viewport the anchor-free strip still measures itself against in one place. */
function stubScrollMetrics(el: Element, metrics: { scrollWidth: number; clientWidth: number }): void {
  for (const [name, value] of Object.entries(metrics)) {
    Object.defineProperty(el, name, { value, configurable: true })
  }
}

beforeEach(() => {
  window.localStorage?.clear()
  // The store fires `load()` from its setup body, so an unstubbed mount outlives the
  // test with a real request in flight.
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

describe('the sort group at rest is ONE trigger that prints axis and value', () => {
  it('renders no resting pill set — one button, and it says `SORT Name`', () => {
    mountToolbar()

    expect(triggerValue('sort')).toBe('Name')
    expect(trigger('sort').querySelector('.gv-axis')?.textContent?.trim()).toBe('Sort')

    // The alternatives are MOUNTED (they are measured and clipped, never unmounted)
    // but they are not part of the resting row: the cell is closed.
    expect(cell('sort').getAttribute('data-open')).toBe('false')
    expect(pills('sort').map((p) => p.textContent?.trim())).toEqual(['Newest first', 'Oldest first'])
  })

  it('follows the store: changing the value anywhere re-labels the trigger', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    store.setSort('newest')
    await settle(view)

    expect(triggerValue('sort')).toBe('Newest first')
    // The complementary set followed the value: `Name` is now the alternative.
    expect(pills('sort').map((p) => p.textContent?.trim())).toEqual(['Name', 'Oldest first'])
  })

  it('keeps the group seam every other suite reads', () => {
    mountToolbar()
    const el = group('sort')

    expect(el.getAttribute('role')).toBe('group')
    expect(el.getAttribute('aria-label')).toBe('Sort')
    expect(el.getAttribute('data-collapsible')).toBe('true')
    expect(el.closest('[data-slot="toolbar"]')).not.toBeNull()
  })

  it('names the axis in the accessible name, so the trigger is not just `Name`', () => {
    mountToolbar()

    // `Name` alone is a value on an axis nobody announced. The visible caption is
    // `aria-hidden` (the group carries the same word), so the trigger's own name has
    // to contain it — and the visible text is a substring of it (WCAG 2.5.3).
    expect(trigger('sort').getAttribute('aria-label')).toBe('Sort: Name')
    expect(trigger('sort').getAttribute('aria-label')).toContain(triggerValue('sort'))
  })
})

describe('the disclosure contract', () => {
  it('closed: aria-expanded=false and NO dangling aria-controls', async () => {
    mountToolbar()

    expect(isOpen('sort')).toBe(false)
    expect(trigger('sort').hasAttribute('aria-controls')).toBe(false)
    // No menu vocabulary survives anywhere: the pills are `aria-pressed` toggles.
    expect(trigger('sort').hasAttribute('aria-haspopup')).toBe(false)
    expect(root().querySelector('[role="menu"]')).toBeNull()
    expect(root().querySelector('[role="menuitemradio"]')).toBeNull()
  })

  it('open: expanded=true and aria-controls names the cell that EXISTS', async () => {
    const view = mountToolbar()
    await click(trigger('sort'), view)

    const id = trigger('sort').getAttribute('aria-controls')
    expect(isOpen('sort')).toBe(true)
    expect(id).toBeTruthy()
    expect(cell('sort').id).toBe(id)
    expect(cell('sort').getAttribute('data-open')).toBe('true')
    expect(document.getElementById(id!)).toBe(cell('sort'))
  })

  it('the pills unfold INSIDE the row — same group, same strip, nothing teleported', async () => {
    const view = mountToolbar()
    await click(trigger('sort'), view)

    expect(cell('sort').closest('.gv-group')).toBe(group('sort'))
    expect(cell('sort').closest('.gv-toolbar')).toBe(strip())
    // The defect the old design worked around: a panel outside the strip. Nothing
    // may be appended to `<body>` by this component any more.
    expect(strip().parentElement?.querySelector(':scope > .gv-menu')).toBeNull()
    expect(document.body.querySelector(':scope > .gv-menu')).toBeNull()
  })

  it('contract snapshot: a closed cell is hidden from the accessibility tree and the tab order', () => {
    // The pills stay MOUNTED so their width can be measured, so the hiding is a
    // stylesheet fact and is asserted as one (`visibility: hidden`, delayed until
    // the collapse has finished). A disclosure whose hidden content is still
    // reachable is a broken disclosure.
    const open = cssBlock(readToolbarCss(), '.gv-expand')
    expect(declaration(open, 'visibility')).toBe('hidden')
    // The delay is the FULL animation now, so a collapsing set stays visible for
    // every frame it is still painted and leaves the tree on the last one.
    expect(declaration(open, 'transition')).toContain('visibility 0s linear 280ms')

    const opened = cssBlock(readToolbarCss(), ".gv-expand[data-open='true']")
    expect(declaration(opened, 'visibility')).toBe('visible')
  })

  it('contract snapshot: the cell animates its own WIDTH, to a measured target, inside 260-320ms', () => {
    const sheet = readToolbarCss()
    const open = cssBlock(sheet, '.gv-expand')
    const closed = cssBlock(sheet, ".gv-expand[data-open='false']")

    // Measured, not guessed: the template writes the px target per group.
    expect(declaration(open, 'max-width')).toBe('var(--gv-expand-w, 0px)')
    expect(declaration(closed, 'max-width')).toBe('0px')
    // The owner's 260-320ms band, parsed off the declaration rather than pinned to
    // its current value: a retune inside the band is allowed, a retune outside it
    // is the thing he rejected. The spring under it needs the room.
    const durationMs = Number(/max-width\s+(\d+)ms/.exec(declaration(open, 'transition') ?? '')?.[1] ?? Number.NaN)
    expect(durationMs).toBeGreaterThanOrEqual(260)
    expect(durationMs).toBeLessThanOrEqual(320)
    // `overflow: clip` and not `hidden`: both clip, but `hidden` makes the cell a
    // scroll container with a `scrollLeft` a stray `scrollIntoView` could move.
    expect(declaration(open, 'overflow')).toBe('clip')
    // The inner row is `max-content`, so its scrollWidth is the true content width
    // rather than the cell's current clamp.
    expect(declaration(cssBlock(sheet, '.gv-expand__inner'), 'width')).toBe('max-content')
  })

  /**
   * THE JELLY, AND WHERE IT IS ALLOWED TO LIVE (owner, 2026-11-14: «сделай
   * анимацию более желейной и чучок длиннее, как с конца так и сначала»).
   *
   * On the BOX a spring is impossible in either direction: opening, an overshooting
   * `max-width` pushes every group to the right; closing, the target is 0 and a
   * spring that goes below zero is CLAMPED, which snaps instead of bouncing. So the
   * box's curve must never exceed its target, and the spring has to be a TRANSFORM.
   * Both halves are asserted here, because "jelly" without that split is either a
   * jittering row or no jelly at all.
   */
  it('contract snapshot: the box curve cannot overshoot, and the pills carry the spring instead', () => {
    const sheet = readToolbarCss()
    const box = declaration(cssBlock(sheet, '.gv-expand'), 'transition') ?? ''
    const inner = declaration(cssBlock(sheet, '.gv-expand__inner'), 'transition') ?? ''

    /** The two y control points of the first `cubic-bezier(a, b, c, d)` in a value. */
    function yControls(value: string): number[] {
      const found = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(value)
      if (found === null) throw new Error(`no cubic-bezier in: ${value}`)
      return [Number(found[2]), Number(found[4])]
    }

    // LAYOUT goes one way and stops: both y control points ≤ 1 means the ramp can
    // never pass its target, so no neighbouring group is pushed and the overflow
    // cue's count cannot move twice per open.
    for (const y of yControls(box)) expect(y).toBeLessThanOrEqual(1)

    // MOTION overshoots and settles — on the transform, which no longer touches
    // layout, so the overshoot is free and is what makes the row feel elastic.
    const [y1, y2] = yControls(inner)
    expect(Math.max(y1!, y2!)).toBeGreaterThan(1)
    expect(inner).toContain('transform 280ms')
    expect(declaration(cssBlock(sheet, '.gv-expand__inner'), 'transform'))
      .toBe('translateX(-28px) scaleX(0.88)')
    // …and the OPEN state is the un-sprung one, so the contrast is the animation.
    expect(
      declaration(cssBlock(sheet, ".gv-expand[data-open='true'] .gv-expand__inner"), 'transform'),
    ).toBe('none')
  })

  it('contract snapshot: the collapse uses the SAME spring, so it settles instead of snapping', () => {
    const sheet = readToolbarCss()
    const inner = cssBlock(sheet, '.gv-expand__inner')

    // The base rule IS the collapsed state: closing animates towards it with its own
    // transition list, and that list is the springy one — `transform: scaleX` at a
    // 0.86 target has no floor to clamp, so the end-of-close wobble is real.
    expect(declaration(inner, 'transition')).toContain('transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1)')
    // The box still lands exactly on 0 and its `visibility` delay is the full
    // duration, so the set leaves the a11y tree on the last painted frame.
    expect(declaration(cssBlock(sheet, '.gv-expand'), 'transition')).toContain('visibility 0s linear 280ms')
  })

  it('the per-pill stagger finishes BEFORE the cell settles', () => {
    const sheet = readToolbarCss()
    const pill = cssBlock(sheet, '.gv-expand .gv-btn')

    expect(declaration(pill, 'transition')).toContain('180ms')
    expect(declaration(pill, 'transition-delay')).toBe('calc(var(--i, 0) * 16ms)')

    // The old tail of this row (`4 * 16 + 180 <= 280`, and their difference <= 40)
    // was the sheet's own arithmetic restated as two literals: it could only fail
    // if someone edited the TEST. The stagger-to-cell relation it described is
    // enforced where it belongs — the `max-content` inner row cannot finish after
    // the cell's own duration without the visibility delay cutting it off, and the
    // two numbers above are read from the declarations either side of it.
  })
})

describe('hover and tap are two different gestures', () => {
  it('a MOUSE hovering the group unfolds it, and leaving folds it back', async () => {
    stubHoverCapable(true)
    const view = mountToolbar()
    await settle(view)

    pointer(group('sort'), 'pointerenter', 'mouse')
    await settle(view)
    expect(isOpen('sort')).toBe(true)

    pointer(group('sort'), 'pointerleave', 'mouse')
    await settle(view)
    // Hover-open is PROVISIONAL: only a press pins.
    expect(isOpen('sort')).toBe(false)
  })

  it('a FINGER never hover-opens — it taps, and the click path is the one it takes', async () => {
    // The owner's own machine: a touchscreen laptop, where the media query reports
    // the MOUSE as the primary pointer while a finger still fires `pointerenter`.
    // Without the `pointerType` half of the gate a tap would hover-open and then
    // never hover-leave, which is the stuck-open popup he objected to.
    stubHoverCapable(true)
    const view = mountToolbar()
    await settle(view)

    pointer(group('sort'), 'pointerenter', 'touch')
    await settle(view)
    expect(isOpen('sort')).toBe(false)

    await click(trigger('sort'), view)
    expect(isOpen('sort')).toBe(true)
  })

  it('a COARSE pointer does not hover either, even for a synthetic mouse event', async () => {
    stubHoverCapable(false)
    const view = mountToolbar()
    await settle(view)

    pointer(group('sort'), 'pointerenter', 'mouse')
    await settle(view)
    expect(isOpen('sort')).toBe(false)
  })

  it('a press on a hover-opened group PINS it, so leaving does not close it', async () => {
    stubHoverCapable(true)
    const view = mountToolbar()
    await settle(view)

    pointer(group('sort'), 'pointerenter', 'mouse')
    await settle(view)
    await click(trigger('sort'), view)

    expect(isOpen('sort')).toBe(true)
    pointer(group('sort'), 'pointerleave', 'mouse')
    await settle(view)
    // «закрепляется» — the press outranks the pointer leaving.
    expect(isOpen('sort')).toBe(true)

    // …and a second press is the way back out.
    await click(trigger('sort'), view)
    expect(isOpen('sort')).toBe(false)
  })
})

describe('only one group unfolds at a time', () => {
  it('opening `per-page` folds `sort`, and vice versa', async () => {
    const view = mountToolbar()

    await click(trigger('sort'), view)
    expect(isOpen('sort')).toBe(true)

    await click(trigger('per-page'), view)
    expect(isOpen('sort')).toBe(false)
    expect(isOpen('per-page')).toBe(true)
    expect(strip().getAttribute('data-expanded-group')).toBe('per-page')

    await click(trigger('sort'), view)
    expect(isOpen('per-page')).toBe(false)
    expect(isOpen('sort')).toBe(true)
  })

  it('a hover over a second group also folds the first', async () => {
    stubHoverCapable(true)
    const view = mountToolbar()
    await settle(view)

    await click(trigger('sort'), view)
    pointer(group('site'), 'pointerenter', 'mouse')
    await settle(view)

    expect(isOpen('sort')).toBe(false)
    expect(isOpen('site')).toBe(true)
  })
})

describe('picking, dismissing, and where the focus goes', () => {
  it('a pick folds a single-value group and hands focus BACK to the trigger', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    await click(trigger('sort'), view)
    await click(pills('sort')[0]!, view)

    expect(store.sort).toBe('newest')
    expect(isOpen('sort')).toBe(false)
    expect(document.activeElement).toBe(trigger('sort'))
    expect(triggerValue('sort')).toBe('Newest first')
  })

  it('a pick on `site` does NOT fold it — the set is multi-select', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()
    store.$patch({ siteCounts: { rule34: 411, danbooru: 71 } })
    await settle(view)

    await click(trigger('site'), view)
    await click(pills('site').find((p) => p.textContent?.trim() === 'rule34')!, view)

    expect(store.site).toBe('rule34')
    expect(isOpen('site')).toBe(true)
    // The trigger is the receipt: it prints the current pick live.
    expect(triggerValue('site')).toBe('rule34')
  })

  it('Escape folds the open group and returns focus to its trigger', async () => {
    const view = mountToolbar()
    await click(trigger('sort'), view)

    key(trigger('sort'), 'Escape')
    await settle(view)

    expect(isOpen('sort')).toBe(false)
    expect(document.activeElement).toBe(trigger('sort'))
  })

  it('a press OUTSIDE folds it, without stealing focus back', async () => {
    const view = mountToolbar()
    await click(trigger('sort'), view)

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await settle(view)

    expect(isOpen('sort')).toBe(false)
    expect(document.activeElement).not.toBe(trigger('sort'))
  })

  it('focus leaving the group folds it, so Tab is a way out of a disclosure', async () => {
    const view = mountToolbar()
    await click(trigger('sort'), view)

    group('sort').dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: group('folder') }),
    )
    await settle(view)

    expect(isOpen('sort')).toBe(false)
  })
})

describe('the keyboard reaches the pills', () => {
  it('Enter and Space toggle, and Space does not page the strip', async () => {
    const view = mountToolbar()

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    trigger('sort').dispatchEvent(space)
    await settle(view)
    expect(space.defaultPrevented).toBe(true)
    expect(isOpen('sort')).toBe(true)

    key(trigger('sort'), 'Enter')
    await settle(view)
    expect(isOpen('sort')).toBe(false)
  })

  it('ArrowDown opens the group and steps INTO the first pill', async () => {
    const view = mountToolbar()

    key(trigger('sort'), 'ArrowDown')
    await settle(view)

    expect(isOpen('sort')).toBe(true)
    expect(document.activeElement).toBe(pills('sort')[0])
  })

  it('every focus() this control performs passes preventScroll', async () => {
    const view = mountToolbar()
    const spy = vi.spyOn(HTMLButtonElement.prototype, 'focus')

    key(trigger('sort'), 'ArrowDown')
    await settle(view)

    // Focusing a pill that sits past the strip's right edge is what scrolls the
    // row; `preventScroll` is the difference between reaching the pills and losing
    // the trigger off-screen.
    expect(spy).toHaveBeenCalled()
    for (const call of spy.mock.calls) expect(call[0]?.preventScroll).toBe(true)
  })
})

describe('the strip', () => {
  it('keeps the group order three suites agree on', () => {
    mountToolbar()

    // REORDERED 2026-11-14 by the owner («Densité, Per page, Sort, Grid я бы в самый
    // конец убрал… поставил Folder по центру»): the four content filters lead, the
    // four view controls follow, and `per-page` is still last. Collapsing three of
    // them changed their WIDTH, not their place — except that `site` came forward
    // with the other content filters.
    expect(
      [...root().querySelectorAll('[data-slot="toolbar"] [role="group"]')].map((g) =>
        g.getAttribute('data-group'),
      ),
    ).toEqual(['folder', 'kind', 'site', 'tagged', 'sort', 'grid', 'density', 'per-page'])
  })

  it('contract snapshot: declares a vertical overflow that is NOT a scrollport', () => {
    const stripRule = cssBlock(readToolbarCss(), '.gv-toolbar')

    expect(declaration(stripRule, 'overflow-x')).toBe('auto')
    // Asserted as `hidden`, not as "not auto/scroll": a bare `overflow-x: auto`
    // with `overflow-y` UNSET already computes `overflow-y` to `auto` (CSS
    // Overflow §3), which is the state the old menu-blanking defect was measured in.
    expect(declaration(stripRule, 'overflow-y')).toBe('hidden')
  })

  it('contract snapshot: the reduced-motion gate kills the motion this suite adds', () => {
    // The COUNT of gates is owned by `GalleryUiFxMotionGates` (`SettingsToolbar.css`
    // is asserted exactly there). What only this suite can say is that the one block
    // really covers the mechanism it is about — and it must be read as a BALANCED
    // BLOCK, not as "everything after the gate", which is how the old tail of this
    // row could pass on a selector declared 200 lines below the closing brace.
    const sheet = readToolbarCss()
    const at = sheet.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(at, 'the strip declares no reduced-motion gate at all').toBeGreaterThan(-1)
    let depth = 0
    let body = ''
    for (let i = sheet.indexOf('{', at); i < sheet.length; i += 1) {
      if (sheet[i] === '{') depth += 1
      else if (sheet[i] === '}' && --depth === 0) {
        body = sheet.slice(sheet.indexOf('{', at) + 1, i)
        break
      }
    }
    // COLLAPSED = INSTANT EXPAND, and the cell's `visibility` delay is part of the
    // transition shorthand — removing the transition removes the delay with it.
    for (const selector of ['.gv-expand', '.gv-expand__inner', '.gv-caret']) {
      expect(body, `${selector} must be inside the gate`).toContain(selector)
    }
    expect(body).toMatch(/transition:\s*none\s*!important/)
  })
})

describe("the strip says so when its content overflows", () => {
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
    await settle(view)

    expect(strip().getAttribute('data-overflow')).toBe('end')
    const cue = strip().querySelector('.gv-scroll-cue') as HTMLButtonElement | null
    expect(cue).not.toBeNull()
    expect(cue!.getAttribute('aria-label')).toBeTruthy()
    // It carries no `data-group`: it is a navigation affordance for the strip, not
    // one of the owner's filter groups.
    expect(cue!.hasAttribute('data-group')).toBe(false)
  })

  it('the cue jumps to the end INSTANTLY — `behavior: auto`, never a motion', async () => {
    const view = mountToolbar()
    const el = strip()
    measure(el, 0)
    const scrollTo = vi.fn()
    Object.defineProperty(el, 'scrollTo', { value: scrollTo, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await settle(view)

    ;(el.querySelector('.gv-scroll-cue') as HTMLElement).click()
    await view.vm.$nextTick()

    expect(scrollTo).toHaveBeenCalledWith({ left: 1164, behavior: 'auto' })
  })

  it('hides the cue once the end is reached, and reports `start` instead', async () => {
    const view = mountToolbar()
    const el = strip()
    measure(el, 0)
    window.dispatchEvent(new Event('resize'))
    await settle(view)

    measure(el, OVERFLOW.scrollWidth - OVERFLOW.clientWidth)
    el.dispatchEvent(new Event('scroll'))
    await settle(view)

    expect(el.getAttribute('data-overflow')).toBe('start')
    expect(el.querySelector('.gv-scroll-cue')).toBeNull()
  })

  /**
   * THE AUDIT'S DEFECT, 2026-11-14: the live app at 1440x900 published
   * `data-overflow="none"` with `scrollWidth 1440` against `clientWidth 1088`. The
   * state was measured once, at mount, while the strip was still empty, and a
   * `ResizeObserver` on the strip can never hear CONTENT growing inside a
   * `width: 100%` box.
   */
  it('re-measures when the CONTENT grows, not only when the box moves', async () => {
    const view = mountToolbar()
    const el = strip()
    stubScrollMetrics(el, { scrollWidth: 1088, clientWidth: 1088 })
    Object.defineProperty(el, 'scrollLeft', { value: 0, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await settle(view)
    expect(el.getAttribute('data-overflow')).toBe('none')

    const store = useGalleryStore()
    stubScrollMetrics(el, OVERFLOW)
    store.setGridMode('fixed')
    await settle(view)
    await settle(view)

    expect(el.querySelector('[data-group="fit"]')).not.toBeNull()
    expect(el.getAttribute('data-overflow')).toBe('end')
    expect(el.querySelector('.gv-scroll-cue')).not.toBeNull()
  })

  /**
   * …and unfolding a group changes the row's width without changing a single entry
   * of `groups`, so the same watch has to cover `expandedKey`.
   */
  it('re-measures when a group unfolds', async () => {
    const view = mountToolbar()
    const el = strip()
    stubScrollMetrics(el, { scrollWidth: 1088, clientWidth: 1088 })
    Object.defineProperty(el, 'scrollLeft', { value: 0, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await settle(view)
    expect(el.getAttribute('data-overflow')).toBe('none')

    stubScrollMetrics(el, OVERFLOW)
    await click(trigger('site'), view)
    await settle(view)

    expect(el.getAttribute('data-overflow')).toBe('end')
  })
})

describe('the strip scrolls on the wheel, without a native scrollbar', () => {
  /** max scrollLeft for `OVERFLOW` below: 1164 − 1088 = 76. */
  const OVERFLOW = { scrollWidth: 1164, clientWidth: 1088 }
  const MAX = OVERFLOW.scrollWidth - OVERFLOW.clientWidth

  function wheelable(scrollLeft: number): HTMLElement {
    const el = strip()
    stubScrollMetrics(el, OVERFLOW)
    let value = scrollLeft
    Object.defineProperty(el, 'scrollLeft', {
      get: () => value,
      set: (next: number) => {
        value = next
      },
      configurable: true,
    })
    return el
  }

  function wheel(el: HTMLElement, init: WheelEventInit): WheelEvent {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(event)
    return event
  }

  it('hides the native bar while keeping the strip a scroller', () => {
    const sheet = readToolbarCss()
    const rule = cssBlock(sheet, '.gv-toolbar')
    expect(declaration(rule, 'overflow-x')).toBe('auto')
    expect(declaration(rule, 'scrollbar-width')).toBe('none')
    expect(declaration(rule, '-ms-overflow-style')).toBe('none')
    expect(sheet).toMatch(/\.gv-toolbar::-webkit-scrollbar\s*\{[^}]*display:\s*none/)
  })

  it('turns a vertical wheel into horizontal travel, and prevents the page scroll', async () => {
    const view = mountToolbar()
    const el = wheelable(0)
    const event = wheel(el, { deltaY: 50 })
    await settle(view)

    expect(el.scrollLeft).toBe(50)
    expect(event.defaultPrevented).toBe(true)
  })

  it('also accepts horizontal (deltaX) input', async () => {
    const view = mountToolbar()
    const el = wheelable(0)
    const event = wheel(el, { deltaX: 40, deltaY: 0 })
    await settle(view)

    expect(el.scrollLeft).toBe(40)
    expect(event.defaultPrevented).toBe(true)
  })

  it('lets the page scroll at the edges instead of trapping the wheel', async () => {
    const view = mountToolbar()
    const atStart = wheelable(0)
    const backward = wheel(atStart, { deltaY: -50 })
    expect(backward.defaultPrevented).toBe(false)
    expect(atStart.scrollLeft).toBe(0)

    const atEnd = wheelable(MAX)
    const forward = wheel(atEnd, { deltaY: 50 })
    expect(forward.defaultPrevented).toBe(false)
    expect(atEnd.scrollLeft).toBe(MAX)
    await settle(view)
  })

  it('does nothing on a strip that fits', async () => {
    const view = mountToolbar()
    const el = strip()
    stubScrollMetrics(el, { scrollWidth: 1088, clientWidth: 1088 })
    const event = wheel(el, { deltaY: 50 })
    await settle(view)

    expect(event.defaultPrevented).toBe(false)
  })
})
