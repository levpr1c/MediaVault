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
 *  2. The reveal is scoped per SURFACE (`shared/sfw`): revealing the tile must
 *     not unblur the same file in the lightbox, which is the whole point of
 *     "click the picture, get a masked viewer".
 *
 * The rest is the contract the owner asked for: one stored flag, a reveal that
 * is per-path and lives only in memory, a blur that ramps instead of popping,
 * and tags blurred with `filter` (metrics intact) rather than replaced with
 * symbols.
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
  SFW_STORAGE_KEY,
  isRevealed,
  isSfwMasked,
  readStoredSfw,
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
import { LIGHTBOX_KEY } from '../mediavault/views/gallery/core/lightbox/bridge'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import i18n from '../i18n'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import { atRuleBody, cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'

const TILE_CSS = stripSfcComments(readUi('GalleryTile.vue'))
const GRID_CSS = stripSfcComments(readUi('GalleryGrid.vue'))
const SIDEBAR_SFC = stripSfcComments(readUi('GallerySidebar.vue'))
const LIGHTBOX_CSS = stripSfcComments(readLightbox())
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

/* ── 2 · THE REVEAL: PER PATH, PER SURFACE, MEMORY ONLY ─────────────────── */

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

/* ── 3 · TWO SURFACES, AND A REVEAL NEVER CROSSES THEM ──────────────────── */

describe('sfw · a reveal on one surface never reveals the other', () => {
  it('revealing the tile leaves the lightbox copy masked', () => {
    setSfwEnabled(true)

    revealFile(PATH_A, 'tile')

    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox'), 'the viewer must still be masked').toBe(true)
    expect(isRevealed(PATH_A, 'lightbox')).toBe(false)
  })

  it('revealing in the lightbox leaves the tile masked', () => {
    setSfwEnabled(true)

    revealFile(PATH_A, 'lightbox')

    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(false)
    expect(isSfwMasked(PATH_A, 'tile'), 'the tile must still be masked').toBe(true)
  })

  it('the default surface is the in-place one, so no caller leaks across', () => {
    setSfwEnabled(true)
    revealFile(PATH_A)
    expect(isSfwMasked(PATH_A, 'tile')).toBe(false)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(true)
  })

  it('both surfaces are forgotten on reload, and one can be cleared alone', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    revealFile(PATH_A, 'lightbox')

    resetRevealed('tile')
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(false)

    resetRevealed()
    expect(isSfwMasked(PATH_A, 'tile')).toBe(true)
    expect(isSfwMasked(PATH_A, 'lightbox')).toBe(true)
  })
})

/* ── 4 · THE WALL: THE PICTURE OPENS THE VIEWER, THE PLATE REVEALS ──────── */

describe('sfw · the picture is the door, the plate is the reveal', () => {
  it('a masked tile renders the mask, and the plate is OUTSIDE the tile button', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    const tile = wall.get('.gv-tile')
    expect(tile.attributes('data-sfw-mask')).toBe('true')
    expect(tile.attributes('role')).toBe('listitem')

    // The plate exists, and it is NOT a descendant of the tile: a button inside a
    // button is invalid HTML and would have no tab stop of its own.
    const plate = wall.get('[data-testid="sfw-plate"]')
    expect(wall.get('[data-testid="sfw-reveal"]').element.tagName).toBe('BUTTON')
    expect(tile.element.contains(plate.element), 'the plate must live outside the tile').toBe(false)
    expect(wall.get('.gv-sfw-cell').attributes('data-path')).toBe(PATH_A)
  })

  it('clicking the PICTURE opens the lightbox, and the tile is still masked', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    await wall.get('.gv-tile').trigger('click')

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
    // uncovered rather than to <body>.
    expect(document.activeElement).toBe(wall.get('.gv-tile').element)

    // And the lightbox copy is UNTOUCHED by that reveal.
    expect(isSfwMasked(PATH_A, 'lightbox'), 'the viewer stays masked').toBe(true)
  })

  it('with the switch off there is no plate and the first click opens', async () => {
    const wall = mountWall()
    await nextTick()

    expect(wall.find('[data-testid="sfw-plate"]').exists()).toBe(false)
    expect(wall.find('.gv-sfw-cell').exists()).toBe(false)
    await wall.get('.gv-tile').trigger('click')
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

    // The two controls are distinct people in the tab order: one per tile each.
    expect(wall.findAll('button.gv-tile')).toHaveLength(1)
    expect(wall.findAll('button[data-testid="sfw-reveal"]')).toHaveLength(1)
  })

  it('Enter on the plate reveals; Enter on the tile opens the viewer', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    await pressEnter(wall.get('.gv-tile'))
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

/* ── 6 · TAGS: BLURRED BECAUSE OF A `filter`, STILL IN THE DOM ──────────── */

describe('sfw · tags are blurred, not removed or replaced', () => {
  it('the masked chip rule is a `filter`, which keeps its box', () => {
    const rule = cssBlock(TILE_CSS, ".gv-tile[data-sfw-mask='true'] .gv-chip")
    expect(rule, 'no masked-chip rule in GalleryTile.vue').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
    // A `display` / `visibility` swap would drop the chip from the tree (and the
    // caption would reflow); `filter` is what keeps both.
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
    expect(declaration(rule, 'height')).toBeNull()
  })

  it('the chip is still in the DOM, with its real label, while masked', async () => {
    setSfwEnabled(true)
    const wall = mountWall()
    await nextTick()

    const chips = wall.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.map((chip) => chip.text())).toContain('alpha')
    expect(wall.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
  })
})

/* ── 7 · THE PLATE COMPONENT ITSELF ─────────────────────────────────────── */

describe('sfw · SfwPlate', () => {
  it('interactive renders one confirm button and emits on click', async () => {
    const wrapper = track(mount(SfwPlate))
    expect(wrapper.text()).toContain('Show photo')
    const ok = wrapper.get('[data-testid="sfw-plate-ok"]')
    expect(ok.text()).toBe('OK')
    await ok.trigger('click')
    expect(wrapper.emitted('reveal')).toHaveLength(1)
  })

  it('passive renders the hint and no button of its own', () => {
    const wrapper = track(mount(SfwPlate, { props: { interactive: false } }))
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).toContain('Show photo')
  })

  it('accepts an overriding label pair', () => {
    const wrapper = track(mount(SfwPlate, { props: { label: 'Hidden', buttonLabel: 'Show' } }))
    expect(wrapper.get('.sfw-plate__label').text()).toBe('Hidden')
    expect(wrapper.get('[data-testid="sfw-plate-ok"]').text()).toBe('Show')
  })
})

/* ── 8 · THE LIGHTBOX: ITS OWN SURFACE ──────────────────────────────────── */

const LIGHTBOX_FILES = [
  { path: PATH_A, name: 'a.png', type: 'image', tags: 'tag1,tag2' },
]

function mountLightbox(): VueWrapper {
  return track(
    mount(Lightbox, {
      props: { isOpen: true, currentIndex: 0, data: LIGHTBOX_FILES, tagPanel: true },
      global: {
        stubs: { Teleport: { template: '<slot />', props: ['to'] }, PhX: true },
      },
    }),
  )
}

describe('sfw · the shared lightbox is masked on its own surface', () => {
  it('shows the plate and the confirm button, with the media marked masked', () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)
    const ok = wrapper.get('[data-testid="sfw-plate-ok"]')
    expect(ok.text()).toBe('OK')
  })

  it('a tile reveal does not unblur the viewer', () => {
    setSfwEnabled(true)
    revealFile(PATH_A, 'tile')
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask'), 'still masked').toBe('true')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)
  })

  it('confirming lifts the mask here and leaves the tile alone', async () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    const before = wrapper.findAll('.tag-chip').map((chip) => chip.text())
    expect(before).toContain('tag1')

    await wrapper.get('[data-testid="sfw-plate-ok"]').trigger('click')
    await nextTick()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
    expect(wrapper.findAll('.tag-chip').map((chip) => chip.text())).toEqual(before)
    expect(isSfwMasked(PATH_A, 'tile'), 'the wall keeps its own answer').toBe(true)
  })

  it('the media and tag blurs are CSS on what is already loaded', () => {
    // The media rule is a selector LIST, so the shared `cssBlock` (which wants the
    // selector immediately before `{`) does not apply; read the block directly.
    const mediaGroup = /data-sfw-mask='true'\] \.lightbox-media img,([\s\S]*?)\}/.exec(LIGHTBOX_CSS)?.[1] ?? ''
    expect(mediaGroup, 'no masked-media rule in Lightbox.vue').not.toBe('')
    expect(mediaGroup).toMatch(/lightbox-media video/)
    expect(mediaGroup).toMatch(/filter:blur\(/)

    const tags = cssBlock(LIGHTBOX_CSS, ".shared-lightbox[data-sfw-mask='true'] .tag-chip")
    expect(declaration(tags, 'filter') ?? '').toMatch(/blur\(/)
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

  it('the sidebar no longer carries a second switch for the same flag', () => {
    expect(SIDEBAR_SFC).not.toContain('role="switch"')
    expect(SIDEBAR_SFC).not.toContain('sidebar-sfw')
    // …but the panel still masks ITS OWN chips, which the tile rule never reached.
    expect(SIDEBAR_SFC).toMatch(/:data-sfw="sfwOn \? 'true' : 'false'"/)
  })
})

/* ── 10 · THE BLUR RAMPS, AND REDUCED MOTION KILLS THE RAMP ─────────────── */

describe('sfw · the mask arrives and leaves instead of popping', () => {
  it('the wall transitions `filter` on the layers the mask blurs', () => {
    const group = cssBlock(
      GRID_CSS,
      '.gv-wall :deep(.gv-img),\n.gv-wall :deep(.gv-ghost),\n.gv-wall :deep(.gv-video),\n.gv-wall :deep(.gv-chip)',
    )
    expect(group, 'no mask transition in GalleryGrid.vue').not.toBe('')
    expect(declaration(group, 'transition')).toBe('filter 180ms var(--ease-out, ease-out)')

    // The base selector carries NO `[data-sfw-mask]`: a transition declared only on
    // the masked state would animate the blur in and snap it out again.
    expect(group).not.toContain('data-sfw-mask')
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
    ).toBe('filter 180ms ease-out,opacity .3s ease')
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
    expect(grid).toContain('.gv-wall :deep(.gv-chip)')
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
    expect(sfwCopy().ok).toBe('ОК')
  })
})
