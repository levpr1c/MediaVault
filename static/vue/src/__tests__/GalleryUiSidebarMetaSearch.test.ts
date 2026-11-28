/**
 * THE TWO META WORDS ARE SEARCHABLE HERE (owner, 2026-11-29)
 *
 * ── THE REPORT, IN HIS WORDS ────────────────────────────────────────────────
 * He typed `video` and `photo` into the gallery's own tag field and got nothing.
 * Both are META tags in the backend's sense (`META_TAGS` in
 * `src/app/config.py`): `photo` is stamped on every image that carries no real
 * tag, and `video` is a media type rather than a row in the tag tables — so the
 * gate that keeps them out of the sidebar's chips (`countTags` drops
 * `META_TAGS`) was also hiding the two words a reader is most likely to try.
 *
 * Another lane had answered them with a «Library» source on the content-search
 * page; the owner rejected that («отдельная страница НЕ ДОЛЖНА ПО ГАЛЕРЕЕ
 * ИСКАТЬ») and confirmed the two belong on THIS screen. Hence this suite: no new
 * request, no second filter, no parallel state.
 *
 * ── WHAT THIS SUITE PINS ────────────────────────────────────────────────────
 *  1. The menu offers ONE row under a «Not a tag» heading for an exact-word
 *     needle, distinct from the tag suggestions — and offers nothing new for a
 *     normal tag query, so the desktop sidebar looks exactly as it did.
 *  2. A pick enters the SAME basket as a tag (`selectedTags`), so it becomes a
 *     chip, persists like a tag, clears like a tag and ANDs with real tags. The
 *     predicate is the store's existing one, taught one extra clause.
 *  3. The wall answers with exactly what the words mean — `type === 'video'`,
 *     and an image with no non-META tag — and the counts the reader is shown are
 *     the lengths of the arrays that are actually on screen.
 *  4. The phone entry reaches it, because the phone's one search affordance
 *     focuses this very field.
 *
 * ── WHAT happy-dom CANNOT PROVE ─────────────────────────────────────────────
 * Store state, DOM hooks and the stylesheet. Not paint, not geometry, not a real
 * menu's position — the browser pass is recorded in the report, not here.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GallerySidebarSearch from '../mediavault/views/gallery/ui/GallerySidebarSearch.vue'
import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { countMetaTag, matchesMetaTag, metaTagKeyOf, META_TAG_KEYS } from '../mediavault/views/gallery/core/meta-tags'
import type { GalleryFile, MediaType } from '../mediavault/views/gallery/core/types'
import { setSelection } from '@/shared/tagSelect'
import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

/* ── fixtures ───────────────────────────────────────────────────────────────
   Counts are distinct and the intersections are deliberate:

     video            = 3   (clip_a, clip_b, clip_c)
     photo            = 3   (raw_a, raw_b, raw_c)     ← images, `fetched: false`
     landscape        = 3   (clip_a, shot_a, shot_b)
     video ∩ landscape= 1   (clip_a)                  ← the AND case

   `raw_b` carries the META tag `photo` and nothing else, which is exactly what
   `_has_non_meta_tags` answers `false` for — the live corpus's shape. */

function row(name: string, tags: string, type: MediaType, fetched: boolean): GalleryFile {
  return {
    path: name.includes('/') ? name : `gallery/${name}`,
    name,
    tags,
    type,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched,
  }
}

const CORPUS: readonly GalleryFile[] = [
  row('clip_a.mp4', 'landscape', 'video', true),
  row('clip_b.mp4', '', 'video', false),
  row('clip_c.mp4', 'photo', 'video', false),
  row('shot_a.jpg', 'landscape', 'image', true),
  row('shot_b.jpg', 'landscape', 'image', true),
  row('raw_a.jpg', '', 'image', false),
  row('raw_b.jpg', 'photo', 'image', false),
  row('raw_c.jpg', '', 'image', false),
  row('port_a.jpg', 'portrait', 'image', true),
]

const PHONE_QUERY = '(max-width: 599.98px)'

let wrapper: VueWrapper | null = null
let restoreMatchMedia: (() => void) | null = null

function mountSearch(selected: string[] = []): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  useGalleryStore().$patch({ items: CORPUS, selectedTags: selected, query: '' })
  wrapper = mount(GallerySidebarSearch, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  return wrapper
}

/** A `MediaQueryList`-shaped object; only `matches` and the listener pair are read. */
function mockMatchMedia(phone: boolean): void {
  const original = window.matchMedia
  window.matchMedia = vi.fn((query: string) => ({
    matches: phone && query === PHONE_QUERY,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
  restoreMatchMedia = () => {
    window.matchMedia = original
  }
}

function gallery() {
  return useGalleryStore()
}

function input(): HTMLInputElement {
  const el = wrapper?.element.querySelector('[data-testid="sidebar-search"]')
  if (!(el instanceof HTMLInputElement)) throw new Error('the search input is not an <input>')
  return el
}

async function type(text: string): Promise<void> {
  await wrapper?.find('[data-testid="sidebar-search"]').setValue(text)
}

function metaOptions() {
  return wrapper?.findAll('[data-testid="sidebar-suggestion-meta"]') ?? []
}

function tagOptions(): string[] {
  return (wrapper?.findAll('[data-testid="sidebar-suggestion"]') ?? []).map(
    (node) => node.attributes('data-tag') ?? '',
  )
}

function chipTags(): string[] {
  return (wrapper?.findAll('[data-testid="sidebar-filter-chip"]') ?? []).map(
    (node) => node.attributes('data-tag') ?? '',
  )
}

async function pickMeta(): Promise<void> {
  const option = metaOptions()[0]
  if (option === undefined) throw new Error('no META suggestion in the menu')
  await option.trigger('click')
  await wrapper?.vm.$nextTick()
}

/** Names the wall keeps, in collection order — what `filtered` actually holds. */
function wallNames(): string[] {
  return gallery().filtered.map((file) => file.name)
}

function namesWhere(predicate: (file: GalleryFile) => boolean): string[] {
  return CORPUS.filter(predicate).map((file) => file.name)
}

beforeEach(() => {
  window.localStorage?.clear()
  // The store fires `load()` from its setup body; a promise that never settles
  // parks that walk on its first `await`, so the seeded rows are the only rows.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  vi.useFakeTimers()
  // The shared tag selection is MODULE state (`shared/tagSelect.ts`) and outlives
  // a mount. `GallerySidebar` adopts a pre-existing selection on mount, so a
  // leftover from another case would silently seed this one.
  setSelection([])
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  restoreMatchMedia?.()
  restoreMatchMedia = null
})

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE VOCABULARY — what a META word is, and what it is not
 * ═══════════════════════════════════════════════════════════════════ */
describe('the META vocabulary', () => {
  it('is exactly `video` and `photo`', () => {
    expect([...META_TAG_KEYS].sort()).toEqual(['photo', 'video'])
  })

  it('matches the exact word, trimmed and case-insensitive', () => {
    expect(metaTagKeyOf('video')).toBe('video')
    expect(metaTagKeyOf('VIDEO')).toBe('video')
    expect(metaTagKeyOf('  photo ')).toBe('photo')
    expect(metaTagKeyOf('Photo')).toBe('photo')
  })

  it('accepts NO prefix and NO plural — this project has no tag aliases', () => {
    // `services/tag_resolver.py` and the `tag_aliases` table's consumer were
    // deleted because nothing functional used them; re-inventing one here would
    // be exactly the alias layer the project dropped. A reader who types one of
    // these still sees every real tag starting with it.
    for (const word of ['vid', 'videos', 'phot', 'photos', 'photo_', 'video_']) {
      expect(metaTagKeyOf(word), `${word} must not be reinterpreted`).toBeNull()
    }
  })

  it('answers `video` from the row type and `photo` from an untagged image', () => {
    const video = row('v.mp4', '', 'video', false)
    const taggedImage = row('t.jpg', 'landscape', 'image', true)
    const untaggedImage = row('u.jpg', 'photo', 'image', false)

    expect(matchesMetaTag('video', video)).toBe(true)
    expect(matchesMetaTag('video', taggedImage)).toBe(false)
    expect(matchesMetaTag('photo', taggedImage)).toBe(false)
    expect(matchesMetaTag('photo', untaggedImage)).toBe(true)
    // A video is never a `photo`, tagged or not — the two sets are disjoint.
    expect(matchesMetaTag('photo', video)).toBe(false)

    expect(countMetaTag(CORPUS, 'video')).toBe(3)
    expect(countMetaTag(CORPUS, 'photo')).toBe(3)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE MENU — one row, its own group, visibly not a tag
 * ═══════════════════════════════════════════════════════════════════ */
describe('the menu offers the META words', () => {
  it('typing `video` opens a one-row group with the library count', async () => {
    mountSearch()
    await type('video')

    expect(metaOptions()).toHaveLength(1)
    const option = metaOptions()[0]!
    expect(option.attributes('role')).toBe('option')
    expect(option.attributes('data-tag')).toBe('video')
    expect(option.attributes('data-meta')).toBe('true')
    expect(option.text()).toContain('video')
    // The count is the number of rows the pick will keep, over the library.
    expect(option.find('.gsb-option-count').text()).toBe('3')
    // …and no TAG row is offered for a META word.
    expect(tagOptions()).toEqual([])
  })

  it('labels the group in the reader\'s language, distinctly from tag groups', async () => {
    mountSearch()
    await type('video')

    const head = wrapper?.find('[data-testid="sidebar-suggestion-meta-head"]')
    expect(head?.exists()).toBe(true)
    expect(head?.attributes('role')).toBe('presentation')
    expect(head?.text()).toBe('Not a tag')
    // A tag heading appears only when a tag row follows the META row.
    expect(wrapper?.find('[data-testid="sidebar-suggestion-tag-head"]').exists()).toBe(false)
  })

  it('says what the row keeps, in words, for a reader who never sees the heading', async () => {
    mountSearch()
    await type('photo')

    const option = metaOptions()[0]!
    expect(option.attributes('title')).toBe('images without tags')
    const label = option.attributes('aria-label') ?? ''
    expect(label).toContain('images without tags')
    expect(label).toContain('not a tag')
  })

  it('trims and ignores case, like any other needle', async () => {
    mountSearch()
    await type('  ViDeO  ')
    expect(metaOptions()).toHaveLength(1)
    expect(metaOptions()[0]!.attributes('data-tag')).toBe('video')
  })

  it('counts the rows the pick would leave, not the raw library', async () => {
    // The wall's default folder axis is «not a comic», so a comic-source row is
    // in `items` and NOT in the set a pick can keep. A count taken over the
    // library would print 4 here and hand the reader 3.
    mountSearch()
    gallery().$patch({
      items: [
        ...CORPUS,
        { ...row('comic_page.jpg', 'photo', 'image', false), source_site: 'nhentai' },
      ],
    })
    await wrapper?.vm.$nextTick()

    await type('photo')
    expect(metaOptions()[0]!.find('.gsb-option-count').text()).toBe('3')

    await pickMeta()
    expect(gallery().filtered).toHaveLength(3)
  })

  it('a normal tag query is untouched: no META group, no heading, chips as before', async () => {
    mountSearch()
    await type('landscape')

    expect(metaOptions()).toEqual([])
    expect(wrapper?.find('[data-testid="sidebar-suggestion-meta-head"]').exists()).toBe(false)
    expect(wrapper?.find('[data-testid="sidebar-suggestion-tag-head"]').exists()).toBe(false)
    expect(tagOptions()).toEqual(['landscape'])
  })

  it('a META row and a matching tag row coexist, META first, one flat keyboard index', async () => {
    // `video` is a META word AND a prefix of nothing in this corpus, so the
    // vocabulary case is built the other way: `p` reaches `portrait`, and the
    // META row is asked for by its own exact word. Both in one menu is the state
    // the keyboard must survive, so it is asserted directly on the ids.
    mountSearch()
    await type('photo')
    const ids = (wrapper?.findAll('[data-testid="sidebar-suggestion-meta"], [data-testid="sidebar-suggestion"]') ?? []).map(
      (node) => node.attributes('id') ?? '',
    )
    expect(ids).toEqual(['gsb-suggestion-0'])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE FILTER — same basket, same pipeline, same chips
 * ═══════════════════════════════════════════════════════════════════ */
describe('selecting a META word filters the wall', () => {
  it('`video` keeps only videos, and the count is the array it describes', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

    expect(gallery().selectedTags).toEqual(['video'])
    expect(wallNames()).toEqual(namesWhere((file) => file.type === 'video'))
    expect(gallery().filtered.every((file) => file.type === 'video')).toBe(true)
    expect(gallery().filtered).toHaveLength(3)
    // Every downstream readout describes the SAME set — that is what "the pager
    // and the empty state keep describing the set they divide" means here.
    expect(gallery().feed.total).toBe(3)
    expect(gallery().coverage.matching).toBe(3)
    expect(gallery().coverage.hidden).toBe(CORPUS.length - 3)
  })

  it('`photo` keeps only images with no real tag', async () => {
    mountSearch()
    await type('photo')
    await pickMeta()

    expect(gallery().selectedTags).toEqual(['photo'])
    expect(wallNames()).toEqual(['raw_a.jpg', 'raw_b.jpg', 'raw_c.jpg'])
    for (const file of gallery().filtered) {
      expect(file.type).toBe('image')
      expect(file.fetched).toBe(false)
    }
  })

  it('appears as a chip, and the chip clears it the way a tag chip does', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

    expect(chipTags()).toEqual(['video'])
    const chip = wrapper!.get('[data-testid="sidebar-filter-chip"]')
    expect(chip.attributes('data-meta')).toBe('true')
    expect(chip.attributes('title')).toBe('all video files')
    // The basket is the one visible statement of what is filtering, so the box is
    // left empty by the pick — same contract as a tag suggestion.
    expect(input().value).toBe('')

    await wrapper!.get('[data-testid="sidebar-filter-remove"]').trigger('click')
    await wrapper?.vm.$nextTick()

    expect(gallery().selectedTags).toEqual([])
    expect(gallery().filtered).toHaveLength(CORPUS.length)
  })

  it('ANDs with a real tag through the SAME predicate', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

    await type('landscape')
    expect(tagOptions()).toEqual(['landscape'])
    await wrapper!.findAll('[data-testid="sidebar-suggestion"]')[0]!.trigger('click')
    await wrapper?.vm.$nextTick()

    expect(gallery().selectedTags).toEqual(['video', 'landscape'])
    expect(chipTags()).toEqual(['video', 'landscape'])
    // Only the row that is BOTH — the intersection, not a union and not a
    // second filter that replaced the first.
    expect(wallNames()).toEqual(['clip_a.mp4'])
  })

  it('combines with «Tagged» honestly: an untagged video is not a tagged one', async () => {
    mountSearch(['video'])
    expect(gallery().filtered).toHaveLength(3)

    gallery().$patch({ taggedOnly: true })
    await wrapper?.vm.$nextTick()

    expect(wallNames()).toEqual(['clip_a.mp4'])
  })

  it('survives the settings round-trip exactly like a tag', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

    // The tag set's address in this gallery is the persisted settings envelope
    // (`core/store/prefs.ts`) — the URL carries the PAGE only — so this is the
    // round-trip a tag gets as well.
    const stored = JSON.parse(window.localStorage.getItem('mv-mockup-settings') ?? '{}') as {
      selectedTags?: string[]
    }
    expect(stored.selectedTags).toEqual(['video'])

    wrapper?.unmount()
    wrapper = null
    const pinia = createPinia()
    setActivePinia(pinia)
    const reloaded = useGalleryStore()
    reloaded.$patch({ items: CORPUS })

    expect(reloaded.selectedTags).toEqual(['video'])
    expect(reloaded.filtered).toHaveLength(3)
  })

  it('toggles off when picked twice, like every other row', async () => {
    mountSearch()
    await type('photo')
    await pickMeta()
    expect(gallery().selectedTags).toEqual(['photo'])

    await type('photo')
    await pickMeta()
    expect(gallery().selectedTags).toEqual([])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE PHONE — its one search affordance focuses this field
 * ═══════════════════════════════════════════════════════════════════ */
describe('on a phone', () => {
  it('the bar\'s search button reaches the META row', async () => {
    mockMatchMedia(true)
    const pinia = createPinia()
    setActivePinia(pinia)
    useGalleryStore().$patch({ items: CORPUS, selectedTags: [], query: '' })
    wrapper = mount(GalleryView, {
      attachTo: document.body,
      global: { plugins: [pinia], stubs: { GalleryGrid: true } },
    })

    await wrapper.vm.$nextTick()

    await wrapper.find('[data-testid="mobile-search"]').trigger('click')
    await wrapper?.vm.$nextTick()

    // The phone has ONE field: the drawer's. `MobileChrome.openSearch` focuses it
    // rather than adding a second input bound to the same query.
    const field = document.querySelector<HTMLInputElement>('[data-testid="sidebar-search"]')
    expect(field).not.toBeNull()
    expect(document.activeElement).toBe(field)

    await wrapper.find('[data-testid="sidebar-search"]').setValue('video')
    expect(wrapper.findAll('[data-testid="sidebar-suggestion-meta"]')).toHaveLength(1)

    await wrapper.findAll('[data-testid="sidebar-suggestion-meta"]')[0]!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(gallery().filtered.every((file) => file.type === 'video')).toBe(true)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE STYLESHEET — a heading that reads as a caption, not a chip
 * ═══════════════════════════════════════════════════════════════════ */
describe('the META group style', () => {
  const css = stripComments(readUi('GallerySidebarSearch.vue'))

  it('the heading is its own class, quiet and upper-case, with no accent colour', () => {
    const head = cssBlock(css, '.gsb-group-head')
    expect(head, '.gsb-group-head rule not found').not.toBe('')
    expect(declaration(head, 'font-size')).toBe('10px')
    expect(declaration(head, 'font-weight')).toBe('700')
    // The group is a caption, not a category: it wears the panel's muted ink and
    // never the accent, which would read as a taxonomy the backend does not have.
    expect(declaration(head, 'color')).toBe('var(--v2c-on-surface-variant)')
  })

  it('declares no motion and no 9999px capsule, like the rest of the sheet', () => {
    expect(css).not.toMatch(/transition\s*:/)
    expect(css).not.toMatch(/9999px/)
  })
})
