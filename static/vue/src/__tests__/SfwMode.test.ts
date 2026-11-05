/**
 * SFW mode — the client-side display switch, its per-file reveal, and the two
 * surfaces that draw the mask.
 *
 * ── WHAT THIS SUITE IS ACTUALLY FOR ─────────────────────────────────────────
 * The mask has one behaviour that is easy to ship wrong and impossible to see in
 * a screenshot: a gallery tile is ALREADY a `<button>`, so a confirm button
 * inside it would be nested invalid HTML and a second tab stop per tile. The
 * structural assertions below pin the chosen answer: the tile reveals on its own
 * activation and the plate carries no button. The rest is the contract the owner
 * asked for — one stored flag, a reveal that is per-path and lives only in
 * memory, and tags that are blurred with `filter` (metrics intact) rather than
 * replaced with symbols.
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * There is no layout and no paint here, so nothing below proves a blurred pixel.
 * The blur is asserted as a DECLARATION in the stylesheet plus the `data-sfw-mask`
 * attribute that makes it match; the visual check is the browser pass recorded
 * with the change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'

import {
  SFW_STORAGE_KEY,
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
import SfwPlate from '../shared/sfw/SfwPlate.vue'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import Lightbox from '../components/Lightbox.vue'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'

const TILE_CSS = stripSfcComments(readUi('GalleryTile.vue'))
const LIGHTBOX_CSS = stripSfcComments(readLightbox())

/** `galleryCss` reads `ui/` only; this suite needs the lightbox SFC too. */
function readLightbox(): string {
  try {
    return readFileSync(join(process.cwd(), 'src', 'components', 'Lightbox.vue'), 'utf8')
  } catch {
    return ''
  }
}

const PATH_A = '/media/a.png'
const PATH_B = '/media/b.png'

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 200, height: 300, column: 0 }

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

function track(wrapper: VueWrapper): VueWrapper {
  mounted.push(wrapper)
  return wrapper
}

function mountTile(path = PATH_A): VueWrapper {
  return track(
    mount(GalleryTile, {
      attachTo: document.body,
      props: {
        item: photo(path),
        placement: PLACEMENT,
        fit: 'cover',
        priority: false,
        categories: {},
      },
    }),
  )
}

beforeEach(() => {
  document.documentElement.lang = 'en'
  resetSfwForTests()
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  document.documentElement.lang = 'en'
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

/* ── 2 · THE REVEAL: PER PATH, MEMORY ONLY ──────────────────────────────── */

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

/* ── 3 · THE TILE: ITS OWN BUTTON IS THE REVEAL ─────────────────────────── */

describe('sfw · a masked tile reveals instead of opening the lightbox', () => {
  it('first activation lifts the mask and emits nothing', async () => {
    setSfwEnabled(true)
    const wrapper = mountTile()

    expect(wrapper.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="sfw-plate"]').exists()).toBe(true)

    await wrapper.get('.gv-tile').trigger('click')
    await nextTick()

    expect(wrapper.emitted('open'), 'the lightbox must not open while masked').toBeUndefined()
    expect(isSfwMasked(PATH_A)).toBe(false)
    expect(wrapper.get('.gv-tile').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="sfw-plate"]').exists()).toBe(false)
  })

  it('the second activation behaves exactly as it did before', async () => {
    setSfwEnabled(true)
    const wrapper = mountTile()

    await wrapper.get('.gv-tile').trigger('click')
    await wrapper.get('.gv-tile').trigger('click')

    expect(wrapper.emitted('open')).toEqual([[0]])
  })

  it('with the switch off the tile opens on the first activation', async () => {
    const wrapper = mountTile()
    await wrapper.get('.gv-tile').trigger('click')
    expect(wrapper.emitted('open')).toEqual([[0]])
    expect(wrapper.find('[data-testid="sfw-plate"]').exists()).toBe(false)
  })
})

/* ── 4 · KEYBOARD: THE PLATE ADDS NO SECOND FOCUS STOP ──────────────────── */

describe('sfw · keyboard reaches the reveal through the tile itself', () => {
  it('the tile is the button and the plate carries no button of its own', () => {
    setSfwEnabled(true)
    const wrapper = mountTile()
    const tile = wrapper.get('.gv-tile')

    // A native `<button>` maps Enter and Space onto `click`, so the same handler
    // that the pointer exercises is what a keyboard user reaches.
    expect(tile.element.tagName).toBe('BUTTON')
    expect(tile.attributes('type')).toBe('button')

    const plate = wrapper.get('[data-testid="sfw-plate"]')
    expect(plate.attributes('data-interactive')).toBe('false')
    expect(plate.find('button').exists(), 'no button inside the tile button').toBe(false)

    // Exactly one focusable control per tile, masked or not.
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(tile.text()).toContain('Show photo')
  })

  it('the plate is text, not glyph soup', () => {
    setSfwEnabled(true)
    const wrapper = mountTile()
    expect(wrapper.get('[data-testid="sfw-plate"]').text()).toBe('Show photo')
    // The Russian page prints the owner’s own wording.
    document.documentElement.lang = 'ru'
    document.dispatchEvent(new CustomEvent('languageChanged'))
    expect(sfwCopy().label).toBe('Показать фото')
    expect(sfwCopy().ok).toBe('ОК')
  })
})

/* ── 5 · TAGS: BLURRED BECAUSE OF A `filter`, STILL IN THE DOM ──────────── */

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
    const wrapper = mountTile()
    await nextTick()

    const chips = wrapper.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.map((chip) => chip.text())).toContain('alpha')
    expect(wrapper.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
  })
})

/* ── 6 · THE PLATE COMPONENT ITSELF ─────────────────────────────────────── */

describe('sfw · SfwPlate', () => {
  it('interactive renders one confirm button and emits on click', async () => {
    const wrapper = track(mount(SfwPlate))
    expect(wrapper.text()).toContain('Show photo')
    const ok = wrapper.get('[data-testid="sfw-plate-ok"]')
    expect(ok.text()).toBe('OK')
    await ok.trigger('click')
    expect(wrapper.emitted('reveal')).toHaveLength(1)
  })

  it('passive renders the hint and no button', () => {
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

/* ── 7 · THE LIGHTBOX: MEDIA, TAGS AND THE CONFIRM BUTTON ───────────────── */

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

describe('sfw · the shared lightbox is masked too', () => {
  it('shows the plate and the confirm button, with the media marked masked', () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(true)
    const ok = wrapper.get('[data-testid="sfw-plate-ok"]')
    expect(ok.text()).toBe('OK')
  })

  it('confirming lifts the mask and the tag chips never left the DOM', async () => {
    setSfwEnabled(true)
    const wrapper = mountLightbox()

    const before = wrapper.findAll('.tag-chip').map((chip) => chip.text())
    expect(before).toContain('tag1')

    await wrapper.get('[data-testid="sfw-plate-ok"]').trigger('click')
    await nextTick()

    expect(wrapper.get('.shared-lightbox').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="lightbox-sfw"]').exists()).toBe(false)
    expect(wrapper.findAll('.tag-chip').map((chip) => chip.text())).toEqual(before)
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
