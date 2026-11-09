/**
 * SFW mode — content-mgmt coverage, the toggle's label, and the gallery sidebar's
 * chips (which are legible now).
 *
 * ── WHAT THIS SUITE IS FOR ──────────────────────────────────────────────────
 * The mask is only worth anything if it covers the surfaces where media and tag
 * names actually appear. The gallery pass shipped tile + lightbox; this one adds
 * the tag manager's grids, the scan results, the manual-fetch previews and the
 * comics catalog, and repairs what that pass got wrong:
 *
 *   (1) the toggle said "Hide previews" while the feature hides content until it
 *       is confirmed.
 *   (2) `GallerySidebar.vue` draws its OWN chips, outside every tile, so the
 *       tile-scoped rule never reached them — that pass frosted them, and the
 *       owner removed the frost again on 2026-11-06 («хештеги можно показывать в
 *       gallery»). §4 pins the removal, so the panel cannot silently re-acquire a
 *       mask that the tile rule no longer suggests.
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * There is no layout and no paint here. "Masked" is asserted as the state that
 * makes the stylesheet match (`data-sfw-mask`, `data-sfw`) plus the declaration
 * in the sheet; the browser pass is what proves the pixels.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, ref } from 'vue'

import i18n, { loadLocaleMessages } from '../i18n'
import FilesTab from '../content-mgmt/components/tabs/FilesTab.vue'
import AutoResultsGrid from '../content-mgmt/components/tagfetch/AutoResultsGrid.vue'
import SfwToggle from '../content-mgmt/components/SfwToggle.vue'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import type { CategoryVm } from '../content-mgmt/components/tabs/tab-types'
import type { GalleryFile, UseFileFiltersReturn } from '../content-mgmt/composables/useFileFilters'
import type { AutoResultItem } from '../content-mgmt/components/tagfetch/auto-types'
import type { GalleryFile as GalleryTileFile } from '../mediavault/views/gallery/core/types'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import { isSfwMasked, resetSfwForTests, setSfwEnabled, sfwEnabled } from '../shared/sfw'
import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'

const PATH_A = '/media/a.jpg'
const PATH_B = '/media/b.jpg'

const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

/* ── stylesheets ──────────────────────────────────────────────────────────── */

const CM_CSS = stripComments(
  readFileSync(join(process.cwd(), 'src', 'content-mgmt', 'style.css'), 'utf8'),
)
const SIDEBAR_CSS = readUi('GallerySidebar.css')
const SIDEBAR_SFC = stripSfcComments(readUi('GallerySidebar.vue'))

/* ── FilesTab harness (same shape as FilesTabCategory.test.ts) ────────────── */

function makeFile(path: string): GalleryFile {
  return {
    path,
    name: path.split('/').pop() ?? 'a.jpg',
    tags: 'picasso, sky',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1700000001,
    fetched: true,
  }
}

function makeFilters(files: GalleryFile[]): UseFileFiltersReturn {
  return {
    fileSearch: ref(''),
    noTagsOnly: ref(false),
    sortBy: ref('name'),
    page: ref(1),
    pageSize: ref(30),
    thumbSize: ref('M'),
    files: ref(files),
    total: ref(files.length),
    totalPages: ref(1),
    loading: ref(false),
    loadError: ref(''),
    thumbWidth: computed(() => 360),
    pageNumbers: computed(() => [{ type: 'page', value: 1 }]),
    fetchGallery: async () => {},
    fetchUntaggedTotal: async () => 0,
    goToPage: () => {},
    changeSort: () => {},
    changePageSize: () => {},
    changeThumbSize: () => {},
    loadPrefs: () => {},
  }
}

const SERVER_CATS: CategoryVm[] = [
  { name: 'artist', color: '#0a0b0c', members: ['picasso'] },
  { name: 'general', color: '#0d0e0f', members: ['sky'] },
]

function mountFiles(files: GalleryFile[]): VueWrapper {
  return mount(FilesTab, {
    props: {
      filters: makeFilters(files),
      displayTags: SERVER_CATS,
      tagCategoryMap: { picasso: 'artist', sky: 'general' },
      noTagsCount: 0,
      dragTag: '',
    },
    global: { plugins: [i18n], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
}

/* ── AutoResultsGrid harness ──────────────────────────────────────────────── */

function makeResult(path: string): AutoResultItem {
  return {
    filename: path.split('/').pop() ?? 'a.jpg',
    rel_path: path.replace('/media/', ''),
    file_path: path,
    status: 'ok',
    thumbUrl: `/api/thumbnail?path=${encodeURIComponent(path)}`,
    tags_by_category: { general: ['picasso', 'sky'] },
  }
}

function mountResults(results: AutoResultItem[]): VueWrapper {
  return mount(AutoResultsGrid, {
    props: { results },
    global: { plugins: [i18n], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
}

/* ── GalleryTile harness (the sibling SPA's surface) ──────────────────────── */

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 200, height: 300, column: 0 }

function makeTile(path: string): GalleryTileFile {
  return {
    path,
    name: path.split('/').pop() ?? 'a.jpg',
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

let lbOpen: ReturnType<typeof vi.fn>

beforeEach(() => {
  document.documentElement.lang = 'en'
  resetSfwForTests()
  lbOpen = vi.fn()
  Object.defineProperty(window, 'Lb', { value: { open: lbOpen }, configurable: true, writable: true })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ categories: [] }) }) as unknown as Response))
  document.body.innerHTML = ''
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  Object.defineProperty(window, 'Lb', { value: undefined, configurable: true, writable: true })
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  vi.unstubAllGlobals()
  resetSfwForTests()
})

/* ── 1 · FILES GRID: MASKED, THEN REVEALED, THEN OPEN ─────────────────────── */

describe('sfw · the tag manager files grid is masked', () => {
  it('every card carries the mask and the plate while the switch is on', async () => {
    setSfwEnabled(true)
    const w = track(mountFiles([makeFile(PATH_A), makeFile(PATH_B)]))
    await flushPromises()

    const cards = w.findAll('.tm-card')
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.attributes('data-sfw-mask')).toBe('true')
      expect(card.find('[data-testid="sfw-veil"]').exists()).toBe(true)
      expect(card.find('[data-testid="sfw-plate"]').exists()).toBe(true)
    }
    // The plate is the passive stamp: the card is the control, so the PLATE carries
    // no button of its own. (The card may legitimately contain chip <button>s now —
    // tags are selectable since the tag-selection feature — so this asserts on the
    // plate, not on "any button in the card".)
    expect(w.find('.tm-card [data-testid="sfw-plate"] button').exists()).toBe(false)
  })

  it('the first click reveals and opens nothing; the second opens the lightbox', async () => {
    setSfwEnabled(true)
    const w = track(mountFiles([makeFile(PATH_A)]))
    await flushPromises()

    await w.get('.tm-card').trigger('click')
    expect(lbOpen, 'masked card must not open the lightbox').not.toHaveBeenCalled()
    expect(isSfwMasked(PATH_A)).toBe(false)
    expect(w.get('.tm-card').attributes('data-sfw-mask')).toBe('false')
    expect(w.find('[data-testid="sfw-veil"]').exists()).toBe(false)

    await w.get('.tm-card').trigger('click')
    expect(lbOpen).toHaveBeenCalledTimes(1)
  })

  it('with the switch off the first click still opens the lightbox', async () => {
    const w = track(mountFiles([makeFile(PATH_A)]))
    await flushPromises()

    expect(w.get('.tm-card').attributes('data-sfw-mask')).toBe('false')
    await w.get('.tm-card').trigger('click')
    expect(lbOpen).toHaveBeenCalledTimes(1)
  })
})

/* ── 2 · SCAN RESULTS: SAME ANSWER, DIFFERENT CARD ────────────────────────── */

describe('sfw · the auto-scan results grid is masked', () => {
  it('a result card reveals before it opens the lightbox', async () => {
    setSfwEnabled(true)
    const w = track(mountResults([makeResult(PATH_A)]))
    await flushPromises()

    const card = w.get('.arg-card')
    expect(card.attributes('data-sfw-mask')).toBe('true')
    expect(card.find('[data-testid="sfw-veil"]').exists()).toBe(true)

    await card.trigger('click')
    expect(lbOpen, 'masked result must not open the lightbox').not.toHaveBeenCalled()
    expect(isSfwMasked(PATH_A)).toBe(false)

    await w.get('.arg-card').trigger('click')
    expect(lbOpen).toHaveBeenCalledTimes(1)
  })
})

/* ── 3 · THE REVEAL SET IS ONE MODULE, NOT ONE PER SPA ────────────────────── */

describe('sfw · one reveal set, shared across SPAs', () => {
  it('revealing in content-mgmt unmasks the same path in the gallery', async () => {
    setSfwEnabled(true)

    const tile = track(
      mount(GalleryTile, {
        attachTo: document.body,
        props: {
          item: makeTile(PATH_A),
          placement: PLACEMENT,
          fit: 'cover',
          priority: false,
          categories: {},
        },
      }),
    )
    const files = track(mountFiles([makeFile(PATH_A)]))
    await flushPromises()

    expect(tile.get('.gv-tile').attributes('data-sfw-mask')).toBe('true')
    expect(files.get('.tm-card').attributes('data-sfw-mask')).toBe('true')

    // One reveal, driven from the content-mgmt surface.
    await files.get('.tm-card').trigger('click')
    await flushPromises()

    expect(sfwEnabled.value).toBe(true)
    expect(tile.get('.gv-tile').attributes('data-sfw-mask'), 'the gallery tile reads the same set').toBe('false')
    expect(files.get('.tm-card').attributes('data-sfw-mask')).toBe('false')
  })
})

/* ── 4 · CHIPS: CONTENT-MGMT AND THE GALLERY SIDEBAR ──────────────────────── */

describe('sfw · tag chips are blurred wherever they are rendered', () => {
  it('content-mgmt blurs its three chip classes with a `filter`, not a display swap', () => {
    const rule = cssBlock(CM_CSS, "html[data-sfw='true'] .cm-chip,\nhtml[data-sfw='true'] .tfm-chip,\nhtml[data-sfw='true'] .tc-chip")
    expect(rule, 'no masked-chip rule in content-mgmt/style.css').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
    expect(declaration(rule, 'user-select')).toBe('none')
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
  })

  it('the media rule keys on the card attribute and covers img and video', () => {
    const rule = cssBlock(CM_CSS, "html[data-sfw='true'] [data-sfw-mask='true'] img,\nhtml[data-sfw='true'] [data-sfw-mask='true'] video")
    expect(rule, 'no masked-media rule in content-mgmt/style.css').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
  })

  it('the gallery sidebar is NOT masked any more — its chips stay legible', () => {
    // The gallery's tag mask was removed on 2026-11-06 («хештеги можно показывать
    // в gallery»): photographs stay blurred, labels do not. Content-mgmt keeps its
    // own three chip classes above and they are asserted there, not here. This
    // assertion is the inverse of the one that used to live here, and it is a
    // deliberate hit: the tile rule never reached this panel, and now there is no
    // panel rule to reach it either.
    const rule = cssBlock(SIDEBAR_CSS, ".gv-sidebar[data-sfw='true'] .gv-chip")
    expect(rule, 'the gallery sidebar chip mask came back').toBe('')
    expect(stripComments(SIDEBAR_CSS), 'no chip blur left in the panel sheet').not.toMatch(
      /\.gv-chip[^{]*\{[^}]*filter\s*:\s*blur/,
    )
    // And the root attribute it keyed on is gone too, so there is nothing to match.
    expect(SIDEBAR_SFC).not.toContain('data-sfw')
  })
})

/* ── 5 · THE LABEL: WHAT IT SAYS, IN BOTH LOCALES ─────────────────────────── */

describe('sfw · the toggle says what it does', () => {
  /* `ru` is a lazy chunk since 2026-11-09 (`src/i18n/index.ts`): assigning
     `locale.value` only QUEUES the load, so a suite that asserts Russian TEXT
     must await it. The default locale is still eager. */
  async function labelIn(locale: 'en' | 'ru', key: string): Promise<string> {
    i18n.global.locale.value = locale
    await loadLocaleMessages(locale)
    return i18n.global.t(key)
  }

  it('the gallery switch is not called "Hide previews" any more', async () => {
    expect(await labelIn('en', 'mv.gallery.sfwLabel')).toBe('SFW mode')
    expect(await labelIn('ru', 'mv.gallery.sfwLabel')).toBe('Прикрыть содержимое')
  })

  it('content-mgmt carries its own label pair', async () => {
    expect(await labelIn('en', 'cm.sfw.label')).toBe('SFW mode')
    expect(await labelIn('ru', 'cm.sfw.label')).toBe('Прикрыть содержимое')
  })

  it('the content-mgmt toggle renders the label and reports its state', async () => {
    i18n.global.locale.value = 'ru'
    await loadLocaleMessages('ru')
    const w = track(mount(SfwToggle, { global: { plugins: [i18n] } }))

    expect(w.text()).toContain('Прикрыть содержимое')
    expect(w.attributes('role')).toBe('switch')

    await w.trigger('click')
    expect(sfwEnabled.value).toBe(true)
    expect(w.attributes('aria-checked')).toBe('true')
    expect(w.find('.cm-sfw-toggle__label').text()).toBe('Прикрыть содержимое')
  })
})
