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
      // `isFullscreen` is the READER's state (`document.fullscreenElement`),
      // no longer a gate on the map: since 2026-11-25 the map is live in the
      // window too, and both states have their own block at the foot of this
      // file. Fullscreen is the default here because that is the case the
      // toolbar's corners button produces.
      isFullscreen: true,
      typeBuffer: '',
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

  it('manga mode, / → feeds the type-ahead, NOT help (2026-11-22: `/` is typeable)', () => {
    const wrapper = mountShell({ mode: 'manga' })
    fireKey('/')
    // `/` used to be a second help alias. It is a printable character, and the
    // buffer owns printable characters, so the alias was dropped: `?` is the one
    // help key. A tag can contain `/`, and typing one must not open a dialog.
    expect(wrapper.emitted('toggle-help')).toBeFalsy()
    expect(wrapper.emitted('type-append')).toEqual([['/']])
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
     blanket INPUT guard swallowed every shortcut. `range` must not.
     NOTE (2026-11-22): this block used `0` as its shortcut. `0` is a typeable
     character now (the type-ahead owns it), so the key here is `Home` — the
     assertion is about the INPUT GUARD, not about which key means what. */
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
    fireKeyOn(range, 'Home')
    expect(wrapper.emitted('go-first')).toBeTruthy()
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

/* ═══════════════════════════════════════════════════════════════════
 * THE MAP RUNS IN BOTH STATES, AND THE ZOOM TRIO vs THE TYPE-AHEAD
 * (2026-11-22, amended 2026-11-25)
 *
 * Owner, 2026-11-22: «Arrow keys must NOT steal from the type-ahead». The
 * 2026-11-22 pass read his earlier «только в полноэкранном режиме» as a switch
 * on the whole map and shipped it gated — and on 2026-11-25 he reported exactly
 * what that did: «почему у меня не работают стрелочки? Не работает увеличение,
 * уменьшение … ни плюс, ни минус, ни стрелочки». The blocks below are the
 * contract for BOTH halves: the map is state-independent, the buffer still owns
 * a word that is already open, and `-`/`0` are the only keys that have to be
 * arbitrated between the two.
 * ═══════════════════════════════════════════════════════════════════ */

describe('LightboxShell · the map runs windowed AND in fullscreen', () => {
  for (const isFullscreen of [false, true]) {
    const where = isFullscreen ? 'fullscreen' : 'windowed'

    it(`${where}: arrows and PageUp/PageDown navigate`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'default' })
      fireKey('ArrowRight')
      fireKey('PageDown')
      expect(wrapper.emitted('navigate-next')).toHaveLength(2)
      fireKey('ArrowLeft')
      fireKey('PageUp')
      expect(wrapper.emitted('navigate-prev')).toHaveLength(2)
      wrapper.unmount()
    })

    /* The page behind the viewer must not scroll: with the map gated off the
       arrows fell through to the browser's default action, which is a scroll. */
    it(`${where}: arrow / Page keys preventDefault so the page behind cannot scroll`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'default' })
      for (const k of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End', ' ']) {
        expect(fireKey(k).defaultPrevented, k).toBe(true)
      }
      wrapper.unmount()
    })

    it(`${where}: + / - / 0 zoom the photo`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'default' })
      fireKey('+')
      fireKey('=')
      expect(wrapper.emitted('zoom-in')).toHaveLength(2)
      fireKey('-')
      fireKey('_')
      expect(wrapper.emitted('zoom-out')).toHaveLength(2)
      fireKey('0')
      expect(wrapper.emitted('zoom-reset')).toHaveLength(1)
      expect(wrapper.emitted('type-append')).toBeFalsy()
      wrapper.unmount()
    })

    it(`${where}: Home/End and ? keep the map`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'default' })
      fireKey('Home')
      fireKey('End')
      expect(wrapper.emitted('go-first')).toHaveLength(1)
      expect(wrapper.emitted('go-last')).toHaveLength(1)
      fireKey('?')
      expect(wrapper.emitted('toggle-help')).toHaveLength(1)
      wrapper.unmount()
    })

    it(`${where}: Shift+F toggles fullscreen, bare f still starts a word`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'default' })
      fireKey('F', { shiftKey: true })
      expect(wrapper.emitted('toggle-fullscreen')).toHaveLength(1)
      fireKey('f')
      expect(wrapper.emitted('type-append')).toEqual([['f']])
      expect(wrapper.emitted('toggle-fullscreen')).toHaveLength(1)
      wrapper.unmount()
    })

    it(`${where}: manga arrows flip spreads and Page keys change the file`, () => {
      const wrapper = mountShell({ isFullscreen, mode: 'manga' })
      fireKey('ArrowRight')
      fireKey('ArrowLeft')
      expect(wrapper.emitted('navigate-next')).toHaveLength(1)
      expect(wrapper.emitted('navigate-prev')).toHaveLength(1)
      fireKey('PageDown')
      fireKey('PageUp')
      expect(wrapper.emitted('page-down')).toHaveLength(1)
      expect(wrapper.emitted('page-up')).toHaveLength(1)
      wrapper.unmount()
    })
  }

  it('fullscreen: `s` is a TAG LETTER now, not a slideshow toggle', () => {
    const wrapper = mountShell({ isFullscreen: true, mode: 'default' })
    fireKey('s')
    expect(wrapper.emitted('type-append')).toEqual([['s']])
    expect(wrapper.emitted('toggle-slideshow')).toBeFalsy()
    wrapper.unmount()
  })

  it('zoomed: the recovered WASD/arrow aliases pan instead of typing', () => {
    const wrapper = mountShell({ isFullscreen: true, isZoomed: true, mode: 'default' })
    fireKey('a')
    fireKey('ArrowRight')
    expect(wrapper.emitted('zoom-pan')).toEqual([
      ['left', 120],
      ['right', 120],
    ])
    expect(wrapper.emitted('type-append')).toBeFalsy()
    expect(wrapper.emitted('navigate-next')).toBeFalsy()
    wrapper.unmount()
  })

  it('zoomed in the reader: arrows still change the SPREAD, WASD pans', () => {
    const wrapper = mountShell({ isFullscreen: true, isZoomed: true, mode: 'manga' })
    fireKey('ArrowRight')
    expect(wrapper.emitted('navigate-next')).toHaveLength(1)
    fireKey('w')
    expect(wrapper.emitted('zoom-pan')).toEqual([['up', 120]])
    wrapper.unmount()
  })

  /* A text field still owns its keys, and that includes the zoom trio. */
  it('the tag input swallows + / - / 0 and the arrows', () => {
    const overlay = buildOverlay()
    const text = document.createElement('input')
    text.type = 'text'
    overlay.appendChild(text)
    const wrapper = mountShell({ mode: 'default' })
    text.focus()
    fireKeyOn(text, '+')
    fireKeyOn(text, 'ArrowRight')
    expect(wrapper.emitted('zoom-in')).toBeFalsy()
    expect(wrapper.emitted('navigate-next')).toBeFalsy()
    wrapper.unmount()
  })
})

describe('LightboxShell · zoom trio vs an open type-ahead buffer', () => {
  /* `+`/`=` can never be part of a tag, so the map keeps them unconditionally. */
  it('+ zooms even mid-word and never enters the buffer', () => {
    const wrapper = mountShell({ typeBuffer: 'naru', mode: 'default' })
    fireKey('+')
    fireKey('=')
    expect(wrapper.emitted('zoom-in')).toHaveLength(2)
    expect(wrapper.emitted('type-append')).toBeFalsy()
    wrapper.unmount()
  })

  /* `-` and `0` DO occur in tags (`sci-fi`, `0_0`): a word that is already
     open keeps them as text, a fresh press is the map's. */
  it('- and 0 edit an open word instead of zooming', () => {
    const wrapper = mountShell({ typeBuffer: 'sci', mode: 'default' })
    fireKey('-')
    fireKey('0')
    expect(wrapper.emitted('type-append')).toEqual([['-'], ['0']])
    expect(wrapper.emitted('zoom-out')).toBeFalsy()
    expect(wrapper.emitted('zoom-reset')).toBeFalsy()
    wrapper.unmount()
  })

  it('a non-empty buffer swallows the arrows — they cannot navigate away', () => {
    const wrapper = mountShell({ typeBuffer: 'naru', mode: 'default' })
    const ev = fireKey('ArrowRight')
    expect(ev.defaultPrevented).toBe(true)
    expect(wrapper.emitted('navigate-next')).toBeFalsy()
    expect(wrapper.emitted('type-append')).toBeFalsy()
    wrapper.unmount()
  })

  it('…but it keeps accepting letters and digits while it is open', () => {
    const wrapper = mountShell({ typeBuffer: 'nar', mode: 'default' })
    fireKey('u')
    fireKey('1')
    fireKey('_')
    expect(wrapper.emitted('type-append')).toEqual([['u'], ['1'], ['_']])
    wrapper.unmount()
  })

  it('Esc clears the buffer and does NOT close the viewer', () => {
    const wrapper = mountShell({ typeBuffer: 'naru' })
    const ev = fireKey('Escape')
    expect(ev.defaultPrevented).toBe(true)
    expect(wrapper.emitted('type-clear')).toHaveLength(1)
    expect(wrapper.emitted('escape')).toBeFalsy()
    wrapper.unmount()
  })

  it('Enter applies the best match; Backspace edits', () => {
    const wrapper = mountShell({ typeBuffer: 'naru' })
    fireKey('Enter')
    fireKey('Backspace')
    expect(wrapper.emitted('type-commit')).toHaveLength(1)
    expect(wrapper.emitted('type-backspace')).toHaveLength(1)
    expect(wrapper.emitted('escape')).toBeFalsy()
    wrapper.unmount()
  })

  it('the empty buffer hands Esc back to the map', () => {
    const wrapper = mountShell({ typeBuffer: '' })
    fireKey('Escape')
    expect(wrapper.emitted('escape')).toHaveLength(1)
    expect(wrapper.emitted('type-clear')).toBeFalsy()
    wrapper.unmount()
  })
})

