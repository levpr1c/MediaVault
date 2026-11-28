/**
 * SFW mode — the client-side display switch, the per-surface reveal, and the
 * three surfaces that draw the mask.
 *
 * ── WHAT THIS SUITE IS ACTUALLY FOR ─────────────────────────────────────────
 * The mask has two behaviours that are easy to ship wrong and impossible to see
 * in a screenshot:
 *
 *  1. A gallery tile is ALREADY a `<button>`, so the «Show photo» plate cannot
 *     live inside it — a nested button is invalid HTML and a `<span role=
 *     "button">` is a fake control. The structural assertions below pin the
 *     chosen answer: the plate is a REAL `<button>` rendered by the grid over
 *     the packed cell, and the tile keeps meaning exactly one thing.
 *  2. The reveal belongs to the FILE, on both surfaces (`shared/sfw`, 2026-11-29):
 *     revealing the tile unmasks the same file in the viewer, and revealing in
 *     the viewer unmasks the tile. The two used to be independent sets; that
 *     rule is recorded in the module header as reversed, because the owner
 *     found himself re-uncovering the same picture twice.
 *
 * The rest is the contract the owner asked for: one stored flag, a reveal that
 * is per-path, per-surface and lives only in memory, a reveal that is FORGOTTEN
 * when its item leaves the wall, a blur that ramps instead of popping, and a mask
 * that covers the photograph while the tags stay readable («хештеги можно
 * показывать в gallery», 2026-11-06).
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * There is no layout and no paint here, so nothing below proves a blurred pixel,
 * a plate's position, or a transition's timing. The blur is asserted as a
 * DECLARATION in the stylesheet plus the `data-sfw-mask` attribute that makes it
 * match, the plate as the element that would be laid out from the packer's box,
 * and the motion gate as the `@media (prefers-reduced-motion: reduce)` body that
 * neutralises it. happy-dom also implements NO UA default activation, so an
 * Enter keystroke on a button fires nothing here; the keystroke is dispatched
 * and the activation it maps to in a browser is asserted structurally (a native
 * `<button type="button">` with a focus stop) plus the click itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, type App } from 'vue'

import {
  SFW_COPY,
  SFW_STORAGE_KEY,
  forgetReveal,
  holdViewerReveal,
  isRevealed,
  isSfwMasked,
  readStoredSfw,
  releaseViewerReveal,
  resetRevealed,
  resetSfwForTests,
  revealFile,
  setSfwEnabled,
  sfwCopy,
  sfwEnabled,
  toggleSfwEnabled,
} from '../shared/sfw'
import AppHeader from '../shared/AppHeader.vue'
import SfwPlate from '../shared/sfw/SfwPlate.vue'
import GalleryGrid from '../mediavault/views/gallery/ui/GalleryGrid.vue'
import Lightbox from '../components/Lightbox.vue'
import type { LightboxFile } from '../components/Lightbox.vue'
import { LIGHTBOX_KEY } from '../mediavault/views/gallery/core/lightbox/bridge'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import i18n from '../i18n'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { atRuleBody, cssBlock, declaration, readUi, readUiDir, stripComments, stripSfcComments } from './galleryCss'

const TILE_CSS = stripSfcComments(readUi('GalleryTile.vue'))
const GRID_CSS = stripSfcComments(readUi('GalleryGrid.vue'))
const SIDEBAR_SFC = stripSfcComments(readUi('GallerySidebar.vue'))
const SIDEBAR_CSS = stripSfcComments(readUi('GallerySidebar.css'))
const LIGHTBOX_CSS = stripSfcComments(readLightbox())
/** The tag panel — where the old root-keyed chip blur actually landed. */
const PANEL_CSS = stripSfcComments(
  readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8'),
)
const CM_CSS = stripComments(
  readFileSync(join(process.cwd(), 'src', 'content-mgmt', 'style.css'), 'utf8'),
)

/** `galleryCss` reads `ui/` only; this suite needs three more files. */
function readLightbox(): string {
  try {
    return readFileSync(join(process.cwd(), 'src', 'components', 'Lightbox.vue'), 'utf8')
  } catch {
    return ''
  }
}

const PATH_A = '/media/a.png'
const PATH_B = '/media/b.png'

function photo(path: string): GalleryFile {
  return {
    path,
    name: path.split('/').pop() ?? 'a.png',
    tags: 'alpha',
    type: 'image',
    width: 800,
    height: 1200,
    mtime: 0,
    source_site: null,
    fetched: true,
  }
}

let mounted: VueWrapper[] = []

function track<T extends VueWrapper>(wrapper: T): T {
  mounted.push(wrapper)
  return wrapper
}

/* ── THE WALL HARNESS ───────────────────────────────────────────────────────
 * The real `GalleryGrid` and the real `GalleryTile`, with only two seams stubbed:
 * the lightbox bridge (`LIGHTBOX_KEY`, so "did the viewer open?" is a spy) and
 * `fetch` (`/api/settings` for the card style). Nothing about the plate is
 * stubbed: the point of these tests is the element the grid really renders.
 */
const openSpy = vi.fn()

function bridgePlugin(): { install(app: App): void } {
  return {
    install(app: App): void {
      app.provide(LIGHTBOX_KEY, { open: openSpy, close: () => {} })
    },
  }
}

function mountWall(count = 1): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({
    items: Array.from({ length: count }, (_, i) => photo(i === 0 ? PATH_A : `/media/${i}.png`)),
  })
  return track(
    mount(GalleryGrid, {
      attachTo: document.body,
      global: { plugins: [pinia, bridgePlugin()] },
    }),
  )
}

let header: VueWrapper | null = null

function mountHeader(props: Record<string, unknown> = {}): VueWrapper {
  header = track(
    mount(AppHeader, { props: { app: 'mv', ...props }, global: { plugins: [i18n] } }),
  )
  return header
}

/**
 * Press Enter at a control.
 *
 * happy-dom implements no UA default activation, so the keystroke alone fires
 * nothing — the click that a browser synthesises from it is dispatched
 * explicitly. What the keystroke DOES prove is that a `keydown` would be seen;
 * what makes Enter work in a browser is the native `<button>` the same test
 * asserts, with a focus stop.
 */
async function pressEnter(control: DOMWrapper<Element> | Omit<DOMWrapper<Element>, 'exists'>): Promise<void> {
  control.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await control.trigger('click')
}

/** The body of the LAST rule whose selector is exactly `selector`. */
function lastBlock(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let out = ''
  for (const m of css.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'g'))) out = m[1] ?? ''
  return out
}

let lbOpen: ReturnType<typeof vi.fn>

beforeEach(() => {
  document.documentElement.lang = 'en'
  window.localStorage?.clear()
  resetSfwForTests()
  openSpy.mockReset()
  lbOpen = vi.fn()
  Object.defineProperty(window, 'Lb', { value: { open: lbOpen }, configurable: true, writable: true })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ categories: {} }) }) as unknown as Response),
  )
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  header = null
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  Object.defineProperty(window, 'Lb', { value: undefined, configurable: true, writable: true })
  vi.unstubAllGlobals()
  resetSfwForTests()
})

/* ── 1 · THE FLAG: OFF BY DEFAULT, ONE BYTE, NOTHING ELSE ───────────────── */

describe('sfw · the switch persists and defaults to OFF', () => {
  it('an absent value is OFF', () => {
    expect(localStorage.getItem(SFW_STORAGE_KEY)).toBeNull()
    expect(readStoredSfw()).toBe(false)
    expect(sfwEnabled.value).toBe(false)
  })

  it('garbage is OFF — only the literal "1" turns the mode on', () => {
    for (const garbage of ['true', '1 ', 'yes', '{"v":1}', 'RU']) {
      localStorage.setItem(SFW_STORAGE_KEY, garbage)
      expect(readStoredSfw(), JSON.stringify(garbage)).toBe(false)
    }
  })

  it('setting it writes the one byte and reading it back agrees', () => {
    setSfwEnabled(true)
    expect(localStorage.getItem(SFW_STORAGE_KEY)).toBe('1')
    expect(readStoredSfw()).toBe(true)
    expect(sfwEnabled.value).toBe(true)

    setSfwEnabled(false)
    expect(localStorage.getItem(SFW_STORAGE_KEY)).toBeNull()
    expect(readStoredSfw()).toBe(false)
  })

  it('the switch toggles', () => {
    expect(sfwEnabled.value).toBe(false)
    toggleSfwEnabled()
    expect(sfwEnabled.value).toBe(true)
    toggleSfwEnabled()
    expect(sfwEnabled.value).toBe(false)
  })
})

/* ── 2 · THE REVEAL: PER PATH, MEMORY ONLY ─────────────────────────────── */

describe('sfw · the reveal is keyed by path and is not persisted', () => {
  it('masks only the files that have not been revealed', () => {
    setSfwEnabled(true)
    expect(isSfwMasked(PATH_A)).toBe(true)

    revealFile(PATH_A)
    expect(isSfwMasked(PATH_A)).toBe(false)
    expect(isSfwMasked(PATH_B), 'revealing one file must not reveal another').toBe(true)

    resetRevealed()
    expect(isSfwMasked(PATH_A), 'a reload forgets every reveal').toBe(true)
  })

  it('revealing writes nothing but the flag to storage', () => {
    setSfwEnabled(true)
    revealFile(PATH_A)
    expect(localStorage.getItem(SFW_STORAGE_KEY)).toBe('1')
    expect(localStorage.getItem(PATH_A)).toBeNull()
    expect(localStorage.getItem(SFW_STORAGE_KEY)).not.toContain(PATH_A)
  })

  it('the switch wins: nothing is masked while it is off', () => {
    expect(isSfwMasked(PATH_A)).toBe(false)
    revealFile(PATH_A)
    expect(isSfwMasked(PATH_A)).toBe(false)
  })

  it('a row with no usable path is never masked', () => {
    setSfwEnabled(true)
    expect(isSfwMasked('')).toBe(false)
    expect(isSfwMasked(null)).toBe(false)
    expect(isSfwMasked(undefined)).toBe(false)
  })
})

/* ── 3 · ONE REVEAL STATE: THE TILE AND THE VIEWER SHARE IT ─────────────── */

describe('sfw · a reveal belongs to the file, on every picture surface', () => {
  it('revealing on the tile unmasks the same file in the viewer', () => {
    setSfwEnabled(true)

    revealFile(PATH_A, 'tile')

    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox'), 'the viewer sees the same answer').toBe(false)
    expect(isRevealed(PATH_A, 'lightbox')).toBe(true)
  })

  it('revealing in the viewer unmasks the tile', () => {
    setSfwEnabled(true)

    revealFile(PATH_A, 'lightbox')

    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile'), 'the wall sees the same answer').toBe(false)
  })

  it('the default surface writes the same one state', () => {
    setSfwEnabled(true)
    revealFile(PATH_A)
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(false)
  })

  it('one file\'s reveal leaves another masked, and tags are never masked', () => {
    setSfwEnabled(true)

    revealFile(PATH_A, 'lightbox')

    expect(isSfwMasked(PATH_B, 'tile'), 'revealing A must not reveal B').toBe(true)
    expect(isSfwMasked(PATH_B, 'lightbox'), 'on either surface').toBe(true)
    expect(isSfwMasked(PATH_A, 'tag'), 'a tag surface is never masked').toBe(false)
    expect(isSfwMasked(PATH_B, 'tag')).toBe(false)
  })

  it('flipping the switch off and on again re-masks every reveal', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)

    toggleSfwEnabled() // off
    expect(isSfwMasked(PATH_A), 'the switch is the outer gate').toBe(false)

    toggleSfwEnabled() // on
    expect(isSfwMasked(PATH_A, 'tile'), 'the reveal did not survive the flip').toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox'), 'on either surface').toBe(true)
  })

  it('reloading forgets the shared reveal, and a reset clears the whole scope', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    revealFile(PATH_A, 'lightbox')

    // The surface argument is accepted for call-site compatibility, and clears
    // the one set — there is no per-surface half to clear alone any more.
    resetRevealed('tile')
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(true)
  })
})

/* ── 3b · THE CONCEAL vs THE OPEN VIEWER ─────────────────────────────────── */

describe('sfw · the wall cannot undo a reveal while the viewer holds its file', () => {
  it('a tile-lifecycle forget for the file on screen is deferred, not applied', () => {
    setSfwEnabled(true)
    holdViewerReveal(PATH_A)

    revealFile(PATH_A, 'lightbox')
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)

    // This is the gallery's `watch(shownPaths)`: the tile left the wall.
    forgetReveal(PATH_A, 'tile')
    expect(isSfwMasked(PATH_A, 'tile'), 'the reader is still looking at it').toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox'), 'and so is the viewer').toBe(false)

    // The viewer closes: the conceal that was requested finally lands.
    releaseViewerReveal()
    expect(isSfwMasked(PATH_A, 'tile'), 'out of view now, so masked again').toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(true)
  })

  it('a forget for another file is never deferred by the hold', () => {
    setSfwEnabled(true)
    holdViewerReveal(PATH_A)
    revealFile(PATH_B, 'tile')

    forgetReveal(PATH_B, 'tile')

    expect(isSfwMasked(PATH_B, 'tile'), 'only the held path is protected').toBe(true)
    releaseViewerReveal()
  })

  it('moving the viewer onto another file replays the deferred conceal', () => {
    setSfwEnabled(true)
    holdViewerReveal(PATH_A)
    revealFile(PATH_A, 'tile')

    forgetReveal(PATH_A, 'tile') // deferred while PATH_A is held
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)

    holdViewerReveal(PATH_B) // the reader navigated to the next file
    expect(isSfwMasked(PATH_A, 'tile'), 'no longer in view, masked again').toBe(true)
    releaseViewerReveal()
  })
})

/* ── 4 · THE WALL: THE PICTURE OPENS THE VIEWER, THE PLATE REVEALS ──────── */

describe('sfw · the picture is the door, the plate is the reveal', () => {
  it('a masked tile renders the mask, and the plate is OUTSIDE the tile\'s own controls', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    const tile = wall.get('.gv-tile')
    expect(tile.attributes('data-sfw-mask')).toBe('true')
    expect(tile.attributes('role')).toBe('listitem')

    // The plate exists, and it is NOT a descendant of the tile: the tile's own
    // controls are buttons (its picture, and one per chip), so a plate button inside
    // it would be invalid HTML with no tab stop of its own.
    const plate = wall.get('[data-testid="sfw-plate"]')
    expect(wall.get('[data-testid="sfw-reveal"]').element.tagName).toBe('BUTTON')
    expect(tile.element.contains(plate.element), 'the plate must live outside the tile').toBe(false)
    expect(wall.get('.gv-sfw-cell').attributes('data-path')).toBe(PATH_A)
  })

  it('clicking the PICTURE opens the lightbox, and the tile is still masked', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    // The picture is its own button since 2026-11-09 (the tile is a
    // `<div role="listitem">` so that the caption's chips could be buttons);
    // clicking it is the same gesture it always was.
    await wall.get('.gv-tile__hit').trigger('click')

    expect(openSpy, 'the picture must still open the viewer').toHaveBeenCalledTimes(1)
    expect(isSfwMasked(PATH_A, 'tile'), 'opening the viewer reveals nothing').toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox'), 'the photo inside the viewer is masked').toBe(true)
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
    expect(wall.find('[data-testid="sfw-plate"]').exists()).toBe(true)
  })

  it('clicking the PLATE reveals that tile and opens nothing', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    await wall.get('[data-testid="sfw-reveal"]').trigger('click')
    await nextTick()
    await nextTick()

    expect(openSpy, 'the plate must not open the viewer').not.toHaveBeenCalled()
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('false')
    expect(wall.find('[data-testid="sfw-plate"]').exists()).toBe(false)

    // The control that revealed itself is gone, so the focus goes to the photo it
    // uncovered rather than to <body> — specifically to the tile's picture BUTTON,
    // the only focusable thing the tile has now that the tile itself is a div.
    expect(document.activeElement).toBe(wall.get('.gv-tile__hit').element)

    // And the viewer sees the same answer — ONE reveal state for the file
    // (owner, 2026-11-29). Only opening the viewer never reveals anything.
    expect(isSfwMasked(PATH_A, 'lightbox'), 'the shared reveal covers the viewer').toBe(false)
  })

  it('with the switch off there is no plate and the first click opens', async () => {
    const wall = mountWall()
    await nextTick()

    expect(wall.find('[data-testid="sfw-plate"]').exists()).toBe(false)
    expect(wall.find('.gv-sfw-cell').exists()).toBe(false)
    await wall.get('.gv-tile__hit').trigger('click')
    expect(openSpy).toHaveBeenCalledTimes(1)
  })
})

/* ── 5 · KEYBOARD: THE PLATE IS A REAL CONTROL WITH ITS OWN STOP ────────── */

describe('sfw · keyboard reaches the plate and the tile', () => {
  it('the plate is a native button in the tab order, outside the tile', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    const reveal = wall.get('[data-testid="sfw-reveal"]')
    expect(reveal.element.tagName).toBe('BUTTON')
    expect(reveal.attributes('type')).toBe('button')
    expect(reveal.attributes('tabindex')).toBeUndefined()

    // It really is a focus stop: focusing it makes it the active element.
    ;(reveal.element as HTMLElement).focus()
    expect(document.activeElement).toBe(reveal.element)

    // The two controls are distinct people in the tab order: one per cell each.
    expect(wall.findAll('button.gv-tile__hit')).toHaveLength(1)
    expect(wall.findAll('button[data-testid="sfw-reveal"]')).toHaveLength(1)
  })

  it('Enter on the plate reveals; Enter on the picture opens the viewer', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    await pressEnter(wall.get('.gv-tile__hit'))
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)

    openSpy.mockReset()
    await pressEnter(wall.get('[data-testid="sfw-reveal"]'))
    expect(openSpy).not.toHaveBeenCalled()
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
  })

  it('the plate names itself in the page language', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()
    expect(wall.get('[data-testid="sfw-plate"]').text()).toBe('Show photo')

    document.documentElement.lang = 'ru'
    document.dispatchEvent(new CustomEvent('languageChanged'))
    await nextTick()
    expect(wall.get('[data-testid="sfw-plate"]').text()).toBe('Показать фото')
  })
})

/* ── 6 · TAGS: LEGIBLE, AND THE OWNER ASKED FOR IT ──────────────────────── */

describe('contract snapshot: sfw · the gallery masks the photo, never the tags', () => {
  /**
   * OWNER, 2026-11-06: «хештеги можно показывать в gallery». The tag rows used to
   * be frosted with `filter: blur(6px)` — metrics intact, unreadable — on both the
   * tile's caption strip and the panel's chips. Both rules are gone, and the
   * assertions below are ABSENCE assertions on purpose: prose in this repo quotes
   * the code it explains, so they run against comment-stripped source. The mounted
   * row at the end proves the positive half (labels readable while masked).
   */
  it('contract snapshot: the tile caption chips carry no mask rule at all', () => {
    expect(TILE_CSS, 'the masked-chip rule came back').not.toContain(
      ".gv-tile[data-sfw-mask='true'] .gv-chip",
    )
    // …while the photograph still does. The mask was narrowed, not removed.
    expect(TILE_CSS).toContain(".gv-tile[data-sfw-mask='true'] .gv-img,")
  })

  it('contract snapshot: the sidebar chips carry no mask rule, and the panel no longer mirrors the flag', () => {
    expect(SIDEBAR_CSS, "the sidebar's masked-chip rule came back").not.toContain(
      "[data-sfw='true'] .gv-chip",
    )
    expect(SIDEBAR_SFC, 'the panel has nothing left to mirror the switch into').not.toContain(
      'data-sfw',
    )
    expect(SIDEBAR_SFC).not.toContain('shared/sfw')
    // The hover fade is the only thing the chip transitions now.
    expect(declaration(cssBlock(SIDEBAR_CSS, '.gv-chip'), 'transition')).toBe('opacity 0.15s ease')
  })

  it('contract snapshot: no chip blur is left anywhere in the gallery UI sheets', () => {
    const offenders: string[] = []
    for (const [file, src] of readUiDir()) {
      for (const rule of stripComments(src).matchAll(/([^{}]*\.gv-chip[^{}]*)\{([^}]*)\}/g)) {
        if (/\bfilter\s*:\s*blur/.test(rule[2] ?? '')) offenders.push(`${file}: ${rule[1]}`)
      }
    }
    expect(offenders, 'a chip is blurred again').toEqual([])
  })

  it('the label is real text in the DOM while the photo is masked', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    const chips = wall.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.map((chip) => chip.text())).toContain('alpha')
    // The tile itself is still masked: only the TEXT came back.
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
  })
})

/* ── 6b · A REVEAL LASTS ONLY WHILE ITS ITEM IS ON THE WALL ─────────────── */

describe('sfw · a reveal is forgotten when its item leaves the wall', () => {
  /**
   * THE DEFECT THIS SECTION EXISTS FOR (owner, 2026-11-06): «если материал скрылся
   * (его заменил другой при смене страницы, при перелёстывании) то фото должно
   * заного заблюрится». The reveal set is keyed by `path` and used to only ever
   * GROW, so a file uncovered once came back uncovered for the rest of the session:
   * page away, page back, and that one tile was legible among thirty masked ones.
   *
   * The rule now: a reveal is kept while its item is anywhere on the wall, and
   * forgotten the moment it is not. A re-flow that moves the SAME file to another
   * slot keeps it — still the same item, and the owner asked about replacement.
   *
   * ── WHY THE HARNESS STUBS GEOMETRY ──────────────────────────────────────────
   * happy-dom has no layout engine, so `useGridLayout` measures a 0px container and
   * packs NOTHING the first time its debounce fires — the wall would be empty by the
   * time a page-change lands and the assertions would prove nothing. The rect, the
   * client width and a silent `ResizeObserver` give it a real 1200px track, and a
   * never-resolving `fetch` stops the store's own `load()` from replacing the rows
   * this suite patched in. `matchMedia` reports reduced motion so the flight is
   * ~200ms instead of ~1.4s; the forgetting path is the same in both.
   */
  const WALL_WIDTH = 1200
  let restoreGeometry: () => void = () => {}

  function stubGeometry(): void {
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(
        () =>
          ({
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: WALL_WIDTH,
            bottom: 800,
            width: WALL_WIDTH,
            height: 800,
            toJSON: () => ({}),
          }) as DOMRect,
      )
    const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => WALL_WIDTH,
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    )
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    restoreGeometry = () => {
      rect.mockRestore()
      // `clientWidth` is declared read-only on the prototype; the descriptor swap is
      // the only way to put happy-dom's own getter back, so the cast is deliberate.
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>
      if (widthDescriptor === undefined) delete proto.clientWidth
      else Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDescriptor)
    }
  }

  /** Let the debounced pack and the whole flight run (reduced motion, ~200ms). */
  async function settle(ms = 400): Promise<void> {
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, ms))
    await nextTick()
    await nextTick()
  }

  function mountLongWall(): { wall: VueWrapper; store: ReturnType<typeof useGalleryStore> } {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useGalleryStore()
    // 34 rows against the store's default page size of 30: page 2 is a different
    // set AND a shorter one, which is the `leaving` slot path as well.
    store.$patch({ items: Array.from({ length: 34 }, (_, i) => photo(`/media/${i}.png`)) })
    const wall = track(
      mount(GalleryGrid, {
        attachTo: document.body,
        global: { plugins: [pinia, bridgePlugin()] },
      }),
    )
    return { wall, store }
  }

  beforeEach(() => {
    stubGeometry()
  })

  afterEach(() => {
    restoreGeometry()
  })

  it('the file that leaves the wall is masked when it comes back', async () => {
    setSfwEnabled(true)
    const { wall, store } = mountLongWall()
    await settle()

    const revealedPath = wall.get('.gv-tile').attributes('data-path')!
    await wall.get('[data-testid="sfw-reveal"]').trigger('click')
    await settle(80)
    expect(isSfwMasked(revealedPath, 'tile')).toBe(false)

    store.setPage(2)
    await settle()
    expect(wall.get('.gv-tile').attributes('data-path')).not.toBe(revealedPath)
    expect(wall.get('.gv-tile').attributes('data-sfw-mask'), 'the replaced slot is masked').toBe(
      'true',
    )
    expect(isSfwMasked(revealedPath, 'tile'), 'the revealed file left the wall').toBe(true)

    store.setPage(1)
    await settle()
    expect(wall.get('.gv-tile').attributes('data-path')).toBe(revealedPath)
    expect(
      wall.get('.gv-tile').attributes('data-sfw-mask'),
      'it came back masked — the reveal did not survive the page',
    ).toBe('true')
  })

  it('a slot that receives another file is masked again, with no page change', async () => {
    setSfwEnabled(true)
    const { wall, store } = mountLongWall()
    await settle()

    const revealedPath = wall.get('.gv-tile').attributes('data-path')!
    await wall.get('[data-testid="sfw-reveal"]').trigger('click')
    await settle(80)
    expect(isSfwMasked(revealedPath, 'tile')).toBe(false)

    // The shape of a filter / sort change: the same slots, a different set of files.
    store.$patch({ items: [photo('/media/x1.png'), photo('/media/x2.png')] })
    await settle(200)

    expect(wall.get('.gv-tile').attributes('data-path')).toBe('/media/x1.png')
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
    expect(isSfwMasked(revealedPath, 'tile')).toBe(true)
  })

  it('unmounting the wall forgets its reveals, so a route change cannot bank one', async () => {
    setSfwEnabled(true)
    const { wall } = mountLongWall()
    await settle()

    await wall.get('[data-testid="sfw-reveal"]').trigger('click')
    await settle(80)
    expect(isSfwMasked(wall.get('.gv-tile').attributes('data-path')!, 'tile')).toBe(false)

    const shown = wall.get('.gv-tile').attributes('data-path')!
    wall.unmount()
    mounted.pop() // already gone; the file's afterEach must not unmount it twice
    expect(isSfwMasked(shown, 'tile'), 'the wall the reveal belonged to is gone').toBe(true)
  })

  it('forgetting the wall\'s answer does not delete the file\'s reveal', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')

    // The surface argument names the place being forgotten, not a set. With one
    // shared state, a `'lightbox'` forget is a hard delete of the file's reveal
    // (the file is no longer in the viewer), and a `'tile'` forget is the wall's
    // item-lifecycle conceal — deferred only while the viewer holds the path.
    forgetReveal(PATH_A, 'lightbox')
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)

    revealFile(PATH_A)
    forgetReveal(PATH_A)
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(true)
  })
})

/* ── 7 · THE PLATE COMPONENT ITSELF ─────────────────────────────────────── */

describe('sfw · SfwPlate', () => {
  it('interactive renders ONE button, and it names the action', async () => {
    const wrapper = track(mount(SfwPlate))
    expect(wrapper.text()).toBe('Show photo')

    // The plate IS the control — no second, generic «ОК» under the label
    // (owner, 2026-11-10: «просто сделай кнопку show foto, убери OK»).
    const plate = wrapper.get('[data-testid="sfw-plate"]')
    expect(plate.element.tagName).toBe('BUTTON')
    expect(plate.attributes('type')).toBe('button')
    expect(plate.attributes('data-interactive')).toBe('true')
    // Exactly one control: the label is a span inside it, not a sibling button.
    expect(wrapper.findAll('button')).toHaveLength(1)

    await plate.trigger('click')
    expect(wrapper.emitted('reveal')).toHaveLength(1)
  })

  it('passive renders the hint and no button of its own', () => {
    const wrapper = track(mount(SfwPlate, { props: { interactive: false } }))
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).toBe('Show photo')
    expect(wrapper.get('[data-testid="sfw-plate"]').attributes('data-interactive')).toBe('false')
  })

  it('accepts an overriding label', () => {
    const wrapper = track(mount(SfwPlate, { props: { label: 'Hidden' } }))
    expect(wrapper.get('.sfw-plate__label').text()).toBe('Hidden')
    expect(wrapper.get('[data-testid="sfw-plate"]').text()).toBe('Hidden')
  })
})

/* ── 8 · THE LIGHTBOX: ITS OWN SURFACE ──────────────────────────────────── */

const LIGHTBOX_FILES = [
  { path: PATH_A, name: 'a.png', type: 'image', tags: 'tag1,tag2' },
]

function mountLightbox(files: LightboxFile[] = LIGHTBOX_FILES): VueWrapper {
  return track(
    mount(Lightbox, {
      props: { isOpen: true, currentIndex: 0, data: files, tagPanel: true },
      global: {
        stubs: { Teleport: { template: '<slot />', props: ['to'] }, PhX: true },
      },
    }),
  )
}

describe('sfw · the shared lightbox is masked on its own surface', () => {
  it('shows the plate — one button, no «ОК» — with the media marked masked', () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)
    const plate = wrapper.get('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]')
    expect(plate.element.tagName).toBe('BUTTON')
    expect(plate.text()).toBe('Show photo')
    // The sweep: no second press that repeats the action.
    expect(wrapper.get('[data-testid="lightbox-sfw"]').findAll('button')).toHaveLength(1)
  })

  it('a tile reveal opens here already uncovered — one state for the file', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
  })

  it('opening it reveals nothing by itself', () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)
    expect(isSfwMasked(PATH_A, 'tile'), 'the tile is still masked too').toBe(true)
  })

  it('confirming unmasks the file here AND on the tile', async () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    const before = wrapper.findAll('.tag-chip').map((chip) => chip.text())
    expect(before).toContain('tag1')

    await wrapper.get('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]').trigger('click')
    await nextTick()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
    expect(wrapper.findAll('.tag-chip').map((chip) => chip.text())).toEqual(before)
    expect(isSfwMasked(PATH_A, 'tile'), 'the wall sees the same reveal').toBe(false)

    // …and the real tile repaints unmasked without a reload.
    const wall = mountWall()
    await nextTick()
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('false')
    expect(wall.find('[data-testid="sfw-plate"]').exists()).toBe(false)
  })

  it('the wall\'s own plate unmasks the viewer, component to component', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    await wall.get('[data-testid="sfw-reveal"]').trigger('click')
    await nextTick()
    await nextTick()

    const wrapper = mountLightbox()
    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
  })

  it('the mounted viewer holds its file, so the wall\'s conceal cannot re-mask it', async () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    await wrapper.get('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]').trigger('click')
    await nextTick()

    // What `GalleryGrid.vue` does when a slot's file changes under the viewer.
    forgetReveal(PATH_A, 'tile')
    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(isSfwMasked(PATH_A, 'tile'), 'the reader is looking at it').toBe(false)

    wrapper.unmount()
    mounted.pop()
    expect(isSfwMasked(PATH_A, 'tile'), 'closing the viewer lands the deferred conceal').toBe(true)
  })

  it('contract snapshot: the PHOTO is blurred and the tag chips are not — the rule is scoped to pixels', () => {
    // The media rule is a selector LIST, so the shared `cssBlock` (which wants the
    // selector immediately before `{`) does not apply; read the block directly.
    const mediaGroup = /data-sfw-mask='true'\] \.lightbox-media img,([\s\S]*?)\}/.exec(LIGHTBOX_CSS)?.[1] ?? ''
    expect(mediaGroup, 'no masked-media rule in Lightbox.vue').not.toBe('')
    expect(mediaGroup).toMatch(/lightbox-media video/)
    expect(mediaGroup).toMatch(/filter:blur\(/)

    // …and there is NO chip leg. This is the defect the owner reported: the blur
    // was keyed on the ROOT attribute and frosted every chip in the panel, so he
    // had to retype a tag to read it («теги НЕ НАДО БЛЮРИТЬ В ЛАЙТБОКСЕ»).
    expect(LIGHTBOX_CSS, 'the root-keyed chip blur came back').not.toContain(".tag-chip{filter")
    expect(LIGHTBOX_CSS).not.toContain("[data-sfw-mask='true'] .tag-chip")
    expect(cssBlock(LIGHTBOX_CSS, ".shared-lightbox[data-sfw-mask='true'] .tag-chip")).toBe('')

    // The panel's own sheet keeps no filter leg either, and its chips stay
    // selectable text so a reader can copy a tag while the mode is on.
    const chip = cssBlock(PANEL_CSS, '.tag-chip')
    expect(chip, 'no .tag-chip rule in LightboxPanel.vue').not.toBe('')
    expect(declaration(chip, 'transition')).toBe('opacity 0.15s')
    expect(declaration(chip, 'filter')).toBeNull()
    expect(declaration(chip, 'user-select')).toBe('text')
  })

  it('a TAG surface is never masked — a label is not a photograph', () => {
    setSfwEnabled(true)
    // No reveal, no rating, the mode fully on: a tag still comes back readable.
    expect(isSfwMasked(PATH_A, 'tag')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tag', 'explicit')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tag', null)).toBe(false)
    // …while the same file's picture on both picture surfaces is masked.
    expect(isSfwMasked(PATH_A, 'tile', 'explicit')).toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox', 'explicit')).toBe(true)
  })
})

/* ── 9 · THE HEADER CARRIES THE ONLY SWITCH ─────────────────────────────── */

describe('sfw · the header button is the one switch', () => {
  it('is the fourth control, pressed-state and name from i18n', async () => {
    const w = mountHeader({ sfw: true })
    const button = w.get('[data-testid="sfw-toggle"]')

    expect(button.attributes('aria-pressed')).toBe('false')
    expect(button.attributes('aria-label')).toBe(i18n.global.t('mv.gallery.sfwLabel'))
    // Same control shape as its three neighbours: the shared `.app-btn`.
    expect(button.classes()).toContain('app-btn')
    expect(button.classes()).not.toContain('app-btn--on')
    // It sits in the header's action group, before the three standard controls.
    expect(w.get('.app-actions').element.contains(button.element)).toBe(true)

    await button.trigger('click')

    expect(sfwEnabled.value).toBe(true)
    expect(localStorage.getItem(SFW_STORAGE_KEY), 'one byte, persisted').toBe('1')
    expect(w.get('[data-testid="sfw-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(w.get('[data-testid="sfw-toggle"]').classes()).toContain('app-btn--on')

    await w.get('[data-testid="sfw-toggle"]').trigger('click')
    expect(sfwEnabled.value).toBe(false)
    expect(localStorage.getItem(SFW_STORAGE_KEY)).toBeNull()
    expect(w.get('[data-testid="sfw-toggle"]').attributes('aria-pressed')).toBe('false')
  })

  it('is NOT rendered in the builds that do not ask for it', () => {
    // settings renders `<AppHeader app="mv" brand="#6366f1" />` and has no media;
    // content-mgmt brings its own toggle in the #actions slot.
    expect(mountHeader().find('[data-testid="sfw-toggle"]').exists()).toBe(false)
  })
})

/* ── 10 · THE BLUR RAMPS, AND REDUCED MOTION KILLS THE RAMP ─────────────── */

describe('contract snapshot: sfw · the mask arrives and leaves instead of popping', () => {
  it('the wall transitions `filter` on the layers the mask blurs', () => {
    const group = cssBlock(
      GRID_CSS,
      '.gv-wall :deep(.gv-img),\n.gv-wall :deep(.gv-ghost),\n.gv-wall :deep(.gv-video)',
    )
    expect(group, 'no mask transition in GalleryGrid.vue').not.toBe('')
    expect(declaration(group, 'transition')).toBe('filter 180ms var(--ease-out, ease-out)')

    // The base selector carries NO `[data-sfw-mask]`: a transition declared only on
    // the masked state would animate the blur in and snap it out again.
    expect(group).not.toContain('data-sfw-mask')

    // …and the chips are not in the list: they are not masked, so there is no chip
    // blur to ramp (owner, 2026-11-06).
    expect(cssBlock(GRID_CSS, '.gv-wall :deep(.gv-img),\n.gv-wall :deep(.gv-ghost),\n.gv-wall :deep(.gv-video),\n.gv-wall :deep(.gv-chip)')).toBe('')
  })

  it('the hover original keeps its fade AND gains the filter leg', () => {
    const rule = cssBlock(TILE_CSS, '.gv-original')
    const transition = declaration(rule, 'transition') ?? ''
    expect(transition).toContain('opacity 180ms var(--ease-out)')
    expect(transition).toContain('filter 180ms var(--ease-out)')
  })

  it('the lightbox and content-mgmt declare the same ramp', () => {
    expect(
      declaration(
        lastBlock(LIGHTBOX_CSS, '.shared-lightbox .lightbox-media img'),
        'transition',
      ),
      // The blur leg is 180ms (the plate's entrance); the photo's own swap is
      // 140ms (owner, 2026-11-10: «плавное, но быстрое»). Both sit in one list
      // because this rule is what the mask and the navigation share.
    ).toBe('filter 180ms ease-out,opacity 140ms ease-out,transform 140ms ease-out')
    expect(
      declaration(
        cssBlock(
          LIGHTBOX_CSS,
          '.shared-lightbox .lightbox-media video,\n.shared-lightbox .zoom-overlay img,\n.shared-lightbox .zoom-overlay video',
        ),
        'transition',
      ),
    ).toBe('filter 180ms ease-out')

    expect(
      declaration(
        cssBlock(
          CM_CSS,
          '.cm-chip:not(.cm-chip--drag),\n.tfm-chip,\n.tc-chip,\n[data-sfw-mask] img,\n[data-sfw-mask] video',
        ),
        'transition',
      ),
    ).toBe('filter 180ms ease-out')
  })

  it('every one of those transitions sits in a reduced-motion gate', () => {
    const grid = atRuleBody(GRID_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(grid, 'GalleryGrid.vue has no reduced-motion gate').not.toBe('')
    expect(grid).toContain('.gv-wall :deep(.gv-img)')
    expect(grid).not.toContain('.gv-wall :deep(.gv-chip)')
    expect(declaration(grid.split('.gv-sfw-reveal')[1] ?? '', 'transition')).toBe('none')

    const lightbox = atRuleBody(LIGHTBOX_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(lightbox, 'Lightbox.vue has no reduced-motion gate').not.toBe('')
    expect(lightbox).toContain('.shared-lightbox .zoom-overlay video')
    expect(lightbox).toContain('transition:none')

    const cm = atRuleBody(CM_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(cm, 'content-mgmt has no reduced-motion gate').not.toBe('')
    expect(cm).toContain('[data-sfw-mask] img')
    expect(cm).toContain('transition: none !important')
  })

  it('the gate still lets the mask APPLY — it only kills the ramp', () => {
    // A motion gate that hid content would leave a reduced-motion reader with no
    // mask at all, which is the opposite of the feature.
    const gate = atRuleBody(GRID_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(gate).not.toContain('display: none')
    expect(gate).not.toContain('visibility: hidden')
    expect(cssBlock(TILE_CSS, ".gv-tile[data-sfw-mask='true'] .gv-img")).toBe('')
    expect(TILE_CSS).toContain(".gv-tile[data-sfw-mask='true'] .gv-img,")
  })

  it('the plate copy still comes from the page language, not a catalogue', () => {
    expect(sfwCopy().label).toBe('Show photo')
    document.documentElement.lang = 'ru'
    document.dispatchEvent(new CustomEvent('languageChanged'))
    expect(sfwCopy().label).toBe('Показать фото')
    // The copy is ONE string. There used to be a second one («ОК») for a confirm
    // button the plate no longer has — owner, 2026-11-10.
    expect(Object.keys(sfwCopy())).toEqual(['label'])
  })
})

/* ── 11 · THE RATING: ONLY `general` AND `sensitive` ARE DRAWN PLAIN ──────
 *
 * `files.content_rating` is filled by a background job and `GET /api/gallery`
 * ships it per row as `rating`, so the mode stops guessing.
 *
 * Retuned TWICE on 2026-11-10, both times because the owner looked at the wall:
 *   1. first he filed «откровенно sfw арты имеют блюр» — a CLOTHED character was
 *      plated, so `sensitive`/`questionable` were opened;
 *   2. then, with the mode on, he reported «ПОРНО арты видно». Measured on the
 *      live wall: 30 tiles, 13 plated, ALL 13 `explicit`, and the 15
 *      `questionable` drawn in full. On a drawn corpus `questionable` is mostly
 *      nudity, so it went back under the plate; `sensitive` stayed open because
 *      that is the band his original complaint was about.
 *
 * Live numbers (`sqlite3 -readonly`, 2891 rated rows, 2026-11-10):
 * general 84 · sensitive 488 · questionable 809 · explicit 1507 · unrated 3.
 * 572 plain, 2319 plated. An ABSENT rating is plated too (fail closed, like
 * `shared/perms.ts`).
 */
describe('sfw · the rating suppresses the plate for the two safe bands', () => {
  it('`general` and `sensitive` are not masked on either surface', () => {
    setSfwEnabled(true)
    for (const rating of ['general', 'sensitive']) {
      expect(isSfwMasked(PATH_A, 'tile', rating), rating).toBe(false)
      expect(isSfwMasked(PATH_A, 'lightbox', rating), rating).toBe(false)
    }
  })

  it('`explicit` and `questionable` plate — the owner saw both on his wall', () => {
    setSfwEnabled(true)
    for (const rating of ['explicit', 'questionable']) {
      expect(isSfwMasked(PATH_A, 'tile', rating), rating).toBe(true)
      expect(isSfwMasked(PATH_A, 'lightbox', rating), rating).toBe(true)
    }
  })

  it('an absent, empty or unknown rating plates — the mask fails closed', () => {
    setSfwEnabled(true)
    expect(isSfwMasked(PATH_A, 'tile', undefined), 'no argument at all').toBe(true)
    expect(isSfwMasked(PATH_A, 'tile', null), 'not classified yet').toBe(true)
    expect(isSfwMasked(PATH_A, 'tile', ''), 'empty string').toBe(true)
    expect(isSfwMasked(PATH_A, 'tile', '   '), 'whitespace only').toBe(true)
    expect(isSfwMasked(PATH_A, 'tile', 'nsfw'), 'outside the taxonomy').toBe(true)
    expect(isSfwMasked(PATH_A, 'tile', 'unclassified')).toBe(true)
  })

  it('a spaced or differently-cased label still counts', () => {
    // The backend writes the classifier's own lowercase label; the trim/lower is
    // for a payload that came through a JSON round-trip, not a second taxonomy.
    setSfwEnabled(true)
    expect(isSfwMasked(PATH_A, 'tile', ' general ')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile', 'GENERAL')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile', ' SENSITIVE ')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile', 'EXPLICIT'), 'the plated band is not case-sensitive to dodge').toBe(true)
  })

  it('the switch off is never plated, whatever the rating says', () => {
    setSfwEnabled(false)
    expect(isSfwMasked(PATH_A, 'tile', 'explicit')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile', 'questionable')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile', null)).toBe(false)
  })

  it('a reveal still wins — and it covers both picture surfaces', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    expect(isSfwMasked(PATH_A, 'tile', 'explicit'), 'revealed on the wall').toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox', 'explicit'), 'the viewer sees the same answer').toBe(false)

    revealFile(PATH_A, 'lightbox')
    expect(isSfwMasked(PATH_A, 'lightbox', null), 'a revealed unrated row').toBe(false)
  })
})

/* ── 12 · THE LIGHTBOX READS THE RATING OUT OF ITS PAYLOAD ──────────────── */

describe('sfw · the lightbox takes the rating from the row it was opened with', () => {
  it('a `sensitive` file opens with no plate at all — «откровенно sfw арты»', () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox([
      { path: PATH_A, name: 'a.png', type: 'image', tags: 'tag1', rating: 'sensitive' },
    ])

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
    // The tags stay legible either way — the mask has never been a chip rule here
    // by accident, and a safe row is not an exception in the other direction.
    expect(wrapper.findAll('.tag-chip').map((chip) => chip.text())).toContain('tag1')
  })

  it('`sensitive` and `general` open plain too', () => {
    setSfwEnabled(true)
    for (const rating of ['general', 'sensitive']) {
      const w = mountLightbox([{ path: PATH_A, name: 'a.png', type: 'image', rating }])
      expect(w.get('.shared-lightbox').attributes('data-sfw-mask'), rating).toBe('false')
      expect(w.find('[data-testid="lightbox-sfw"]').exists(), rating).toBe(false)
    }
  })

  it('`explicit` still plates, and so does a row that carries no rating', () => {
    setSfwEnabled(true)
    const explicit = mountLightbox([
      { path: PATH_A, name: 'a.png', type: 'image', rating: 'explicit' },
    ])
    expect(explicit.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
    expect(explicit.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)

    // `LIGHTBOX_FILES` is the legacy shape: no `rating` key at all.
    const unrated = mountLightbox()
    expect(unrated.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
  })
})

/* ── 13 · THE PLATE WEARS THE GALLERY TOOLBAR'S MATERIAL ────────────────────
 *
 * «кнопку show сделай в дизайне toolbar с gallery v2» (owner, 2026-11-09). The
 * recipe is the gallery's ONE floating plate — `GalleryPagination.css:114-121`
 * and `SettingsToolbar.css`'s `.gv-menu` — restated in LITERALS because
 * `--v2c-*` does not exist in the lightbox IIFE. Asserted as declarations,
 * because happy-dom has no layout: this pins the numbers, not the pixels.
 */
const PLATE_SFC = stripSfcComments(
  readFileSync(join(process.cwd(), 'src', 'shared', 'sfw', 'SfwPlate.vue'), 'utf8'),
)

describe('contract snapshot: sfw · the plate is a gallery toolbar control', () => {
  it('the card is the pager/menu material: surface, hairline, radius, shadow stack', () => {
    const root = cssBlock(PLATE_SFC, '.sfw-plate')
    expect(root, 'no plate rule').not.toBe('')
    // 10px: inside the 8-10 the toolbar's own radius takes, and short of the
    // pager card's 13 because this box is one control tall.
    expect(declaration(root, 'border-radius')).toBe('10px')
    // 8% of the primary, the gallery's edge colour — never the raw accent as a line.
    expect(declaration(root, 'border')).toBe('1px solid rgba(99, 102, 241, 0.08)')
    // Opaque `--v2c-surface`, the sort menu's choice: it floats over a photograph.
    expect(declaration(root, 'background')).toBe('#1a1c26')
    expect(declaration(root, 'box-shadow')).toBe(
      '0 1px 2px rgba(0, 0, 0, 0.45), 0 4px 8px rgba(0, 0, 0, 0.45)',
    )
    expect(declaration(root, 'font-weight')).toBe('600')
  })

  it('the stamp keeps an 8px corner and the pager card\'s 88% surface mix', () => {
    const stamp = cssBlock(PLATE_SFC, '.sfw-plate--passive')
    expect(declaration(stamp, 'border-radius')).toBe('8px')
    expect(declaration(stamp, 'background')).toBe('rgba(26, 28, 38, 0.88)')
    expect(declaration(stamp, 'font-weight')).toBe('600')
    // The measured `nowrap` fix is not part of the redesign and must survive it.
    expect(declaration(cssBlock(PLATE_SFC, '.sfw-plate--passive .sfw-plate__label'), 'white-space')).toBe('nowrap')
  })

  it('the action is ONE button: 22% edge at rest, indigo ink, paint-only press', () => {
    const action = cssBlock(PLATE_SFC, '.sfw-plate--action')
    // At rest it must read as a control, not a caption — `.gv-btn:hover`'s edge.
    expect(declaration(action, 'border-color')).toBe('rgba(99, 102, 241, 0.22)')
    // `--v2c-on-primary-container`, the selected plate's ink: 10.9:1 on the fill.
    expect(declaration(action, 'color')).toBe('#d6d7ff')
    expect(declaration(action, 'cursor')).toBe('pointer')
    // 34px, the toolbar's own control height plus its 1px box.
    expect(declaration(action, 'min-height')).toBe('34px')

    expect(declaration(cssBlock(PLATE_SFC, '.sfw-plate--action:hover'), 'border-color')).toBe(
      'rgba(99, 102, 241, 0.45)',
    )
    expect(declaration(cssBlock(PLATE_SFC, '.sfw-plate--action:active'), 'background')).toBe('#12131b')
    expect(declaration(cssBlock(PLATE_SFC, '.sfw-plate--action:focus-visible'), 'outline')).toBe(
      '2px solid #6366f1',
    )

    // The press is PAINT, not geometry: the toolbar it mirrors states a press in
    // colour, not in size, so no state of this plate may carry a transform.
    expect(cssBlock(PLATE_SFC, '.sfw-plate--action:active')).not.toContain('transform')
    expect(cssBlock(PLATE_SFC, '.sfw-plate--action:hover')).not.toContain('transform')
    expect(PLATE_SFC).not.toContain('scale(0.97)')
  })

  it('has exactly one control, and no «ОК» anywhere', () => {
    // The owner's sweep: «просто сделай кнопку show foto, убери OK везде».
    const template = PLATE_SFC.slice(PLATE_SFC.indexOf('<template>'), PLATE_SFC.indexOf('</template>'))
    expect(template.match(/<button/g) ?? [], 'more than one button in the plate').toHaveLength(1)
    expect(template).not.toContain('sfw-plate-ok')
    expect(PLATE_SFC.toUpperCase(), 'an «ОК» label came back').not.toContain('>ОК<')
    expect(SFW_COPY.ru.label).toBe('Показать фото')
  })

  it('declares no motion the reduced-motion gate does not cover', () => {
    const gate = atRuleBody(PLATE_SFC, '@media (prefers-reduced-motion: reduce)')
    expect(gate, 'the plate lost its reduced-motion gate').not.toBe('')
    expect(declaration(gate, 'animation')).toBe('none')
    expect(declaration(gate, 'transition')).toBe('none')
  })
})

/* ── 14 · THE PHOTO SWAP: 140ms OF OPACITY, NO SLIDE ────────────────────────
 *
 * Owner, 2026-11-10: «анимация переключения фото в лайтбоксе очень дёрнутая, я
 * хочу что то плавное, но быстрое». The old change was a ±30px slide of the
 * whole media column (toolbar included) PLUS a `transition: none` / forced
 * reflow / inline-style dance re-applied on every load. The assertions below pin
 * the replacement as CSS DECLARATIONS and as the ABSENCE of the slide machinery;
 * happy-dom paints nothing, so they prove the numbers, never the pixels.
 */
describe('contract snapshot: sfw · the lightbox photo swap is a short fade, not a slide', () => {
  /** Everything before the reduced-motion gate — where the ramps are declared. */
  function beforeGate(src: string): string {
    const at = src.indexOf('@media (prefers-reduced-motion')
    return at < 0 ? src : src.slice(0, at)
  }

  it('the media column ramps opacity at 140ms and never transforms', () => {
    const rule = lastBlock(beforeGate(LIGHTBOX_CSS), '.shared-lightbox .lightbox-media')
    const transition = declaration(rule, 'transition') ?? ''
    expect(transition).toContain('opacity 140ms ease-out')
    expect(transition, 'the column must not animate a transform — it drags the toolbar').not.toContain('transform')
    // 140ms sits inside the 120-180ms the owner asked for; 400ms stays only on the
    // load glow, which is not a navigation.
    expect(transition).toContain('background .4s ease')
  })

  it('the incoming photograph fades and scales by under 1% — no slide, no bounce', () => {
    const base = cssBlock(LIGHTBOX_CSS, '.lb-img-wrap img')
    expect(declaration(base, 'transition')).toBe('opacity 140ms ease-out,transform 140ms ease-out')
    expect(declaration(base, 'transform')).toBe('scale(.994)')
    // `[loaded]` is set by `onImgLoad`, i.e. the frame the bytes decode: the fade
    // never delays the photograph.
    expect(cssBlock(LIGHTBOX_CSS, '.lb-img-wrap img[loaded]')).toContain('opacity:1')
    expect(cssBlock(LIGHTBOX_CSS, '.lb-img-wrap img[loaded]')).toContain('transform:none')
    expect(base).not.toContain('translate')
  })

  it('the slide is GONE: no class, no rule, no reflow trick', () => {
    expect(LIGHTBOX_CSS).not.toContain('.slide-next')
    expect(LIGHTBOX_CSS).not.toContain('.slide-prev')
    expect(LIGHTBOX_CSS).not.toContain('applySlideIn')
    expect(LIGHTBOX_CSS, 'the media column is translated again').not.toMatch(
      /lightbox-media\.nav-fading[^{]*\{[^}]*translateX/,
    )
  })

  it('reduced motion makes it an instant swap, and the mask still applies', () => {
    const gate = atRuleBody(LIGHTBOX_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(gate).not.toBe('')
    expect(gate).toContain('.lb-img-wrap img')
    expect(gate).toContain('transition:none')
    // The gate kills the motion, never the mode: no display/visibility switch.
    expect(gate).not.toContain('display:none')
    expect(gate).not.toContain('visibility:hidden')
    // …and the blur selector itself is outside the gate.
    expect(LIGHTBOX_CSS).toContain("[data-sfw-mask='true'] .lightbox-media img")
  })

  it('the gallery spread and the comic reader ride the same window', () => {
    const gallery = stripSfcComments(
      readFileSync(join(process.cwd(), 'src', 'components', 'LightboxGallery.vue'), 'utf8'),
    )
    expect(declaration(lastBlock(gallery, '.gal-spread'), 'transition')).toBe('opacity 140ms ease-out')
    expect(declaration(lastBlock(beforeGate(gallery), '.gal-single-img'), 'transition')).toBe(
      'opacity 140ms ease-out, transform 140ms ease-out',
    )
    const comic = stripSfcComments(
      readFileSync(join(process.cwd(), 'src', 'shared', 'viewer', 'ComicViewer.vue'), 'utf8'),
    )
    // 160ms, opacity + 1.5% scale, and NO vertical travel: the 10px `translateY`
    // that used to be here read as a bounce on every page step.
    expect(comic).toContain('animation: cvPageIn 160ms ease-out')
    expect(comic).not.toMatch(/@keyframes cvPageIn\s*\{[^}]*translateY/)
    expect(atRuleBody(comic, '@media (prefers-reduced-motion: reduce)')).toContain('animation: none !important')
  })
})
