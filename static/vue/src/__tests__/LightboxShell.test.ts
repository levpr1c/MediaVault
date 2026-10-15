import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import LightboxShell from '../components/LightboxShell.vue'

/**
 * LightboxShell is renderless — it registers a document-level keydown
 * listener on mount. Tests dispatch real KeyboardEvents on `document`
 * (cancelable: true so `defaultPrevented` can be asserted) and check
 * the emitted events + preventDefault side-effect.
 */

/**
 * The shell registers a DOCUMENT-level listener, so a test that throws before
 * its own `unmount()` leaks that listener into every following test and
 * produces phantom failures. Unmounting whatever is left is a safety net;
 * the explicit `unmount()` calls are kept because they document intent.
 */
const mountedWrappers: VueWrapper[] = []

function mountShell(props: Record<string, unknown> = {}): VueWrapper {
  const wrapper = mount(LightboxShell, {
    props: {
      isOpen: true,
      prefix: 'lb',
      mode: 'manga',
      isVideo: false,
      isZoomed: false,
      ...props,
    },
  })
  mountedWrappers.push(wrapper)
  return wrapper
}

function fireKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init })
  document.dispatchEvent(ev)
  return ev
}

/**
 * The shell renders no DOM, so the trap's boundary has to be created by the
 * test. `mountShell()` uses `prefix: 'lb'`, and the real overlay is
 * `<div :id="p + 'Overlay'">` (Lightbox.vue:882) teleported to <body>, so the
 * fixture id is exactly `${prefix}Overlay`. It must live on document.body:
 * a detached container would not be found by `document.getElementById`.
 */
let overlayFixture: HTMLElement | null = null

function buildOverlay(id = 'lbOverlay'): HTMLElement {
  overlayFixture = document.createElement('div')
  overlayFixture.id = id
  document.body.appendChild(overlayFixture)
  return overlayFixture
}

function addButtons(count: number, id = 'lbOverlay'): HTMLButtonElement[] {
  const overlay = buildOverlay(id)
  const buttons: HTMLButtonElement[] = []
  for (let i = 0; i < count; i += 1) {
    const b = document.createElement('button')
    b.textContent = `btn-${i}`
    overlay.appendChild(b)
    buttons.push(b)
  }
  return buttons
}

/** Dispatch on `el` so `e.target` is the element, not `document`. */
function fireKeyOn(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init })
  el.dispatchEvent(ev)
  return ev
}

afterEach(() => {
  while (mountedWrappers.length) mountedWrappers.pop()?.unmount()
  overlayFixture?.remove()
  overlayFixture = null
  vi.restoreAllMocks()
})

describe('LightboxShell.vue', () => {
  /* (a) Space in manga/gallery — always preventDefault; video-toggle-play only when isVideo */
  it('manga mode, Space, isVideo=false → preventDefault called, NO video-toggle-play', () => {
    const wrapper = mountShell({ mode: 'manga', isVideo: false })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeFalsy()
    wrapper.unmount()
  })

  it('manga mode, Space, isVideo=true → preventDefault + video-toggle-play emitted', () => {
    const wrapper = mountShell({ mode: 'manga', isVideo: true })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeTruthy()
    wrapper.unmount()
  })

  it('gallery mode, Space, isVideo=false → preventDefault, NO video-toggle-play', () => {
    const wrapper = mountShell({ mode: 'gallery', isVideo: false })
    const preventSpy = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
    fireKey(' ')
    expect(preventSpy).toHaveBeenCalled()
    expect(wrapper.emitted('video-toggle-play')).toBeFalsy()
    wrapper.unmount()
  })

  /* (b) default mode: PageUp → navigate-prev (unchanged mapping) */
  it('default mode, PageUp → emits navigate-prev, not page-up', () => {
    const wrapper = mountShell({ mode: 'default' })
    fireKey('PageUp')
    expect(wrapper.emitted('navigate-prev')).toBeTruthy()
    expect(wrapper.emitted('page-up')).toBeFalsy()
    wrapper.unmount()
  })

  /* (c) manga mode: PageUp → page-up (dispatch happens in Lightbox.vue) */
  it('manga mode, PageUp → emits page-up, NOT navigate-prev', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('PageUp')
    expect(wrapper.emitted('page-up')).toBeTruthy()
    expect(wrapper.emitted('navigate-prev')).toBeFalsy()
    wrapper.unmount()
  })

  it('manga mode, PageDown → emits page-down, NOT navigate-next', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('PageDown')
    expect(wrapper.emitted('page-down')).toBeTruthy()
    expect(wrapper.emitted('navigate-next')).toBeFalsy()
    wrapper.unmount()
  })

  /* (d) '?' and '/' in manga/gallery → toggle-help (Б3c wave-g); '?' in default keeps previous behavior */
  it('manga mode, ? → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('manga mode, / → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('/')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('gallery mode, ? → emits toggle-help', () => {
    const wrapper = mountShell({ mode: 'gallery' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  it('default mode, ? → emits toggle-help (previous behavior)', () => {
    const wrapper = mountShell({ mode: 'default' })
    fireKey('?')
    expect(wrapper.emitted('toggle-help')).toBeTruthy()
    wrapper.unmount()
  })

  /* Ignored when closed or typing in an input */
  it('does nothing when isOpen=false', () => {
    const wrapper = mountShell({ isOpen: false })
    fireKey('PageUp')
    expect(wrapper.emitted()).toEqual({})
    wrapper.unmount()
  })
})

describe('LightboxShell focus trap', () => {
  /* Tab wraps forward: last → first, and the browser default is suppressed
     so the real page behind the overlay never receives the Tab. */
  it('Tab on the LAST focusable focuses the FIRST and preventDefaults', () => {
    const [first, , last] = addButtons(3)
    const wrapper = mountShell()
    last.focus()
    const ev = fireKeyOn(last, 'Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(wrapper.emitted('navigate-prev')).toBeFalsy()
    wrapper.unmount()
  })

  /* Tab wraps backward: first → last. */
  it('Shift+Tab on the FIRST focusable focuses the LAST and preventDefaults', () => {
    const [first, , last] = addButtons(3)
    const wrapper = mountShell()
    first.focus()
    const ev = fireKeyOn(first, 'Tab', { shiftKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
    wrapper.unmount()
  })

  /* Middle-to-middle stepping is trapped too, not just the two wraps. */
  it('Tab steps through the middle elements without leaving the overlay', () => {
    const [first, middle, last] = addButtons(3)
    const wrapper = mountShell()
    fireKeyOn(first, 'Tab')
    expect(document.activeElement).toBe(middle)
    fireKeyOn(middle, 'Tab')
    expect(document.activeElement).toBe(last)
    fireKeyOn(last, 'Tab')
    expect(document.activeElement).toBe(first)
    fireKeyOn(first, 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(last)
    expect(overlayFixture?.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })

  /* Focus that never made it into the overlay (Tab pressed in the frame the
     overlay appears) must still land inside it, not on the page behind. */
  it('Tab from outside the overlay focuses the FIRST, Shift+Tab the LAST', () => {
    const [first, , last] = addButtons(3)
    const wrapper = mountShell()
    const ev = fireKey('Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    fireKey('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(last)
    wrapper.unmount()
  })

  /* Zero focusables: still swallow the Tab so focus cannot fall to the page
     behind, and leave focus where it was. */
  it('Tab with an empty overlay still preventDefaults and leaves focus put', () => {
    buildOverlay()
    const wrapper = mountShell()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const ev = fireKey('Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(outside)
    outside.remove()
    wrapper.unmount()
  })

  /* The overlay ID is derived from `prefix`, never scanned for — a different
     prefix must not trap into somebody else's overlay. */
  it('resolves the overlay id from the prefix prop', () => {
    const [first, , last] = addButtons(3, 'zzOverlay')
    const wrapper = mountShell({ prefix: 'zz' })
    fireKeyOn(last, 'Tab')
    expect(document.activeElement).toBe(first)
    fireKeyOn(first, 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(last)
    wrapper.unmount()
  })

  it('does not pull focus into an overlay whose id does not match prefix', () => {
    const [first] = addButtons(3)
    const wrapper = mountShell({ prefix: 'zz' })
    fireKey('Tab')
    expect(document.activeElement).not.toBe(first)
    wrapper.unmount()
  })

  /* Closed lightbox: no trap, so the page keeps its normal tab order. */
  it('does not trap when isOpen=false', () => {
    const [first] = addButtons(2)
    const wrapper = mountShell({ isOpen: false })
    const ev = fireKey('Tab')
    expect(ev.defaultPrevented).toBe(false)
    expect(document.activeElement).not.toBe(first)
    wrapper.unmount()
  })

  /* The regression the trap would otherwise create: with focus parked on the
     seek slider (LightboxToolbar.vue:183) / volume slider (:210), the old
     blanket INPUT guard swallowed every shortcut. `range` must not. */
  it('range inputs do NOT swallow shortcuts (trap regression fix)', () => {
    const overlay = buildOverlay()
    const range = document.createElement('input')
    range.type = 'range'
    overlay.appendChild(range)
    const wrapper = mountShell()
    range.focus()
    const left = fireKeyOn(range, 'ArrowLeft')
    expect(left.defaultPrevented).toBe(true)
    expect(wrapper.emitted('navigate-prev')).toBeTruthy()
    fireKeyOn(range, 's')
    expect(wrapper.emitted('toggle-slideshow')).toBeFalsy() // manga mode has no `s` binding
    fireKeyOn(range, '0')
    expect(wrapper.emitted('zoom-reset')).toBeTruthy()
    fireKeyOn(range, '+')
    expect(wrapper.emitted('zoom-in')).toBeTruthy()
    wrapper.unmount()
  })

  /* The guard still does its job for genuine text entry (tag input,
     LightboxPanel.vue:330-336) — only narrowed, not removed. */
  it('text inputs still swallow shortcuts', () => {
    const overlay = buildOverlay()
    const text = document.createElement('input')
    text.type = 'text'
    overlay.appendChild(text)
    const wrapper = mountShell()
    text.focus()
    const ev = fireKeyOn(text, 'ArrowLeft')
    expect(ev.defaultPrevented).toBe(false)
    expect(wrapper.emitted('navigate-prev')).toBeFalsy()
    wrapper.unmount()
  })

  /* Tab must escape a text field but stay inside the overlay — this is why
     the Tab branch sits above the text-entry guard. */
  it('Tab out of the tag input wraps inside the overlay, it does not leave', () => {
    const overlay = buildOverlay()
    const tag = document.createElement('input')
    tag.type = 'text'
    const btn = document.createElement('button')
    overlay.append(tag, btn)
    const wrapper = mountShell()
    tag.focus()
    const ev = fireKeyOn(tag, 'Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(btn)
    wrapper.unmount()
  })

  /* Escape still routes through emit('escape') and the trap does not add a
     second, competing close path. */
  it('Escape still emits escape exactly once while trapped', () => {
    addButtons(2)
    const wrapper = mountShell()
    fireKey('Escape')
    expect(wrapper.emitted('escape')).toHaveLength(1)
    expect(wrapper.emitted('fullscreen-change')).toBeFalsy()
    wrapper.unmount()
  })
})

describe('LightboxShell focus restoration', () => {
  /* Focus returns to the element that was focused when isOpen flipped true.
     `HTMLElement.prototype.focus` is spied (rather than read back from
     `document.activeElement`) because happy-dom's activeElement is
     unreliable across the mount container; the spy records the receiver. */
  it('restores focus to the pre-open element on isOpen true→false', async () => {
    const tile = document.createElement('button')
    document.body.appendChild(tile)
    tile.focus()

    const wrapper = mountShell({ isOpen: false })
    const focused: HTMLElement[] = []
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      focused.push(this)
    })

    await wrapper.setProps({ isOpen: true })
    await wrapper.setProps({ isOpen: false })
    expect(focused).toContain(tile)

    tile.remove()
    wrapper.unmount()
  })

  /* If the opener left the document while the lightbox was open, restoring
     to a detached node would strand focus on <body> — skip it instead. */
  it('does not restore focus to an element that left the document', async () => {
    const tile = document.createElement('button')
    document.body.appendChild(tile)
    tile.focus()

    const wrapper = mountShell({ isOpen: false })
    const focused: HTMLElement[] = []
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      focused.push(this)
    })

    await wrapper.setProps({ isOpen: true })
    tile.remove()
    await wrapper.setProps({ isOpen: false })
    expect(focused).not.toContain(tile)

    wrapper.unmount()
  })

  /* The watch must be silent: capturing and restoring are not user-visible
     events. Mirrors the existing `emitted() === {}` assertion for the
     closed state, for the open transition itself. */
  it('emits nothing across the open/close transition', async () => {
    const wrapper = mountShell({ isOpen: false })
    await wrapper.setProps({ isOpen: true })
    expect(wrapper.emitted()).toEqual({})
    await wrapper.setProps({ isOpen: false })
    expect(wrapper.emitted()).toEqual({})
    wrapper.unmount()
  })
})
