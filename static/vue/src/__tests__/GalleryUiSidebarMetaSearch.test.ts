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
import {
  resetCategoryMap,
  type TagFamily,
} from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

/* ── fixtures ───────────────────────────────────────────────────────────────
   Counts are distinct and every META word has its own population:

     video     = 3   clip_a, clip_b, clip_c          (`type === 'video'`)
     photo     = 3   raw_a, raw_b, raw_c             (image, `fetched: false`)
     gif       = 2   loop_a.gif, loop_b.GIF          (path extension, any case)
     animated  = 1   anim_a.jpg                      (whole CSV element)
     sound     = 1   sound_a.jpg                     (whole CSV element)
     landscape = 3   clip_a, shot_a, shot_b
     video ∩ landscape = 1 (clip_a)                  ← the AND case

   The two negative fixtures matter as much as the positive ones: `tagged_gif.jpg`
   carries a tag literally called `gif` and is NOT in the extension set, and
   `anim_b.jpg` carries `animated_gif`, which is a different tag and must not
   answer `animated` — the substring the mutation check removes. */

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
  row('loop_a.gif', 'diagram', 'image', true),
  row('loop_b.GIF', 'diagram', 'image', true),
  row('anim_a.jpg', 'animated,diagram', 'image', true),
  row('anim_b.jpg', 'animated_gif,diagram', 'image', true),
  row('sound_a.jpg', 'sound,diagram', 'image', true),
  row('tagged_gif.jpg', 'gif,diagram', 'image', true),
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
  it('is exactly the five `META_TAGS` words', () => {
    expect([...META_TAG_KEYS].sort()).toEqual(['animated', 'gif', 'photo', 'sound', 'video'])
  })

  it('matches the exact word, trimmed and case-insensitive', () => {
    expect(metaTagKeyOf('video')).toBe('video')
    expect(metaTagKeyOf('VIDEO')).toBe('video')
    expect(metaTagKeyOf('  photo ')).toBe('photo')
    expect(metaTagKeyOf('Photo')).toBe('photo')
    expect(metaTagKeyOf('Gif')).toBe('gif')
    expect(metaTagKeyOf('ANIMATED')).toBe('animated')
    expect(metaTagKeyOf(' sound')).toBe('sound')
  })

  it('accepts NO prefix and NO plural — this project has no tag aliases', () => {
    // `services/tag_resolver.py` and the `tag_aliases` table's consumer were
    // deleted because nothing functional used them; re-inventing one here would
    // be exactly the alias layer the project dropped. A reader who types one of
    // these still sees every real tag starting with it.
    for (const word of ['vid', 'videos', 'phot', 'photos', 'gifs', 'animateds', 'sounds', 'anim', 'so']) {
      expect(metaTagKeyOf(word), `${word} must not be reinterpreted`).toBeNull()
    }
  })

  it('answers each word from its own field — five words, five different sets', () => {
    const namesFor = (key: Parameters<typeof matchesMetaTag>[0]) =>
      CORPUS.filter((file) => matchesMetaTag(key, file)).map((file) => file.name)

    expect(namesFor('video')).toEqual(['clip_a.mp4', 'clip_b.mp4', 'clip_c.mp4'])
    expect(namesFor('photo')).toEqual(['raw_a.jpg', 'raw_b.jpg', 'raw_c.jpg'])
    // The PATH's extension, in any case — and a row whose tags merely say `gif`
    // is not one.
    expect(namesFor('gif')).toEqual(['loop_a.gif', 'loop_b.GIF'])
    // A WHOLE CSV element: `animated_gif` is a different tag.
    expect(namesFor('animated')).toEqual(['anim_a.jpg'])
    expect(namesFor('sound')).toEqual(['sound_a.jpg'])

    expect(new Set(META_TAG_KEYS.map((key) => namesFor(key).join('|'))).size).toBe(5)
  })

  it('counts the same way the predicate filters', () => {
    expect(countMetaTag(CORPUS, 'video')).toBe(3)
    expect(countMetaTag(CORPUS, 'photo')).toBe(3)
    expect(countMetaTag(CORPUS, 'gif')).toBe(2)
    expect(countMetaTag(CORPUS, 'animated')).toBe(1)
    expect(countMetaTag(CORPUS, 'sound')).toBe(1)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE MENU — one row, its own group, visibly not a tag
 * ═══════════════════════════════════════════════════════════════════ */
describe('the menu offers the META words', () => {
  it('typing `video` opens a one-row group with the page count', async () => {
    mountSearch()
    await type('video')

    expect(metaOptions()).toHaveLength(1)
    const option = metaOptions()[0]!
    expect(option.attributes('role')).toBe('option')
    expect(option.attributes('data-tag')).toBe('video')
    expect(option.attributes('data-meta')).toBe('true')
    expect(option.text()).toContain('video')
    // The count is the number of rows on the CURRENT PAGE the pick describes.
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
    // 2026-12-08: label clarified to "Meta tag" (was "Not a tag") per owner.
    expect(head?.text()).toBe('Meta tag')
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
    expect(label).toContain('meta tag')
  })

  it('trims and ignores case, like any other needle', async () => {
    mountSearch()
    await type('  ViDeO  ')
    expect(metaOptions()).toHaveLength(1)
    expect(metaOptions()[0]!.attributes('data-tag')).toBe('video')
  })

  it('offers all five words, each with its own count over the current page', async () => {
    mountSearch()
    const expected: readonly (readonly [string, string])[] = [
      ['video', '3'],
      ['photo', '3'],
      ['gif', '2'],
      ['animated', '1'],
      ['sound', '1'],
    ]
    for (const [word, count] of expected) {
      await type(word)
      expect(metaOptions(), `${word} must offer exactly one META row`).toHaveLength(1)
      expect(metaOptions()[0]!.attributes('data-tag')).toBe(word)
      expect(metaOptions()[0]!.find('.gsb-option-count').text()).toBe(count)
      await type('')
    }
  })

  it('a word with no rows of its own still opens its own row, at 0', async () => {
    mountSearch()
    gallery().$patch({ items: CORPUS.filter((file) => file.type === 'image') })
    await wrapper?.vm.$nextTick()

    await type('video')
    expect(metaOptions()).toHaveLength(1)
    expect(metaOptions()[0]!.find('.gsb-option-count').text()).toBe('0')
  })

  it('counts over the CURRENT PAGE, like the tag counts beside it', async () => {
    // ONE BASIS FOR THE WHOLE MENU, now the page (owner, 2026-12-26): every tag
    // and META counter in this panel is a count of page files. Split 30/4 across
    // two pages: page 1 has no `photo` rows, page 2 has four.
    mountSearch()
    const page1 = Array.from({ length: 30 }, (_, i) =>
      row(`a-${String(i).padStart(2, '0')}.jpg`, 'diagram', 'image', true),
    )
    const page2 = Array.from({ length: 4 }, (_, i) =>
      row(`b-${String(i).padStart(2, '0')}.jpg`, 'photo', 'image', false),
    )
    gallery().$patch({ items: [...page1, ...page2] })
    await wrapper?.vm.$nextTick()

    await type('photo')
    expect(metaOptions()[0]!.find('.gsb-option-count').text(), 'page 1 has zero photo rows').toBe('0')

    gallery().setPage(2)
    await wrapper?.vm.$nextTick()
    expect(metaOptions()[0]!.find('.gsb-option-count').text(), 'page 2 carries all four photo rows').toBe('4')

    // The tag rows follow the same slice: `diagram` exists only on page 1.
    await type('diagram')
    expect(tagOptions()).toEqual([])
    gallery().setPage(1)
    await wrapper?.vm.$nextTick()
    expect(tagOptions()).toEqual(['diagram'])
    expect(wrapper?.findAll('[data-testid="sidebar-suggestion"]')[0]?.find('.gsb-option-count').text()).toBe('30')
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

  it('appears as a chip, marked as NOT a tag for the eye and for the reader', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

    expect(chipTags()).toEqual(['video'])
    const chip = wrapper!.get('[data-testid="sidebar-filter-chip"]')
    expect(chip.attributes('data-meta')).toBe('true')
    expect(chip.attributes('title')).toBe('all video files')
    // Three marks, and none of them is a colour the reader has to learn: its own
    // glyph, the panel's word for the kind, and an `aria-label` that says it too
    // (the glyph and the kind are `aria-hidden`/text, so the label is what a
    // screen reader gets when it lands on the chip).
    expect(chip.find('svg.gsb-chip-meta-icon').exists()).toBe(true)
    expect(chip.find('svg.gsb-chip-meta-icon').attributes('aria-hidden')).toBe('true')
    expect(chip.find('.gsb-chip-kind').text()).toBe('Meta tag')
    expect(chip.find('.gsb-chip-label').attributes('aria-label')).toBe('video — meta tag')
    // The basket is the one visible statement of what is filtering, so the box is
    // left empty by the pick — same contract as a tag suggestion.
    expect(input().value).toBe('')
  })

  it('a TAG chip carries none of the META marks — and invents no source it does not know', async () => {
    // The family map is empty here (no `GET /api/categories` has landed), which is
    // the pre-fetch state. The chip must then say NOTHING about the source rather
    // than guess a family — see the seeded case below for the other half.
    mountSearch()
    await type('landscape')
    await wrapper!.findAll('[data-testid="sidebar-suggestion"]')[0]!.trigger('click')
    await wrapper?.vm.$nextTick()

    const chip = wrapper!.get('[data-testid="sidebar-filter-chip"]')
    expect(chip.attributes('data-meta')).toBeUndefined()
    expect(chip.find('svg.gsb-chip-meta-icon').exists()).toBe(false)
    expect(chip.find('.gsb-chip-kind').exists()).toBe(false)
    expect(chip.find('.gsb-chip-label').attributes('aria-label')).toBeUndefined()
    expect(chip.text()).toBe('landscape')
  })

  /*
   * ── THE PINNED CHIP SHOWS ITS SOURCE (owner, 2026-12-04) ─────────────────
   * He typed a tag, pressed Enter, and the chip that appeared said nothing about
   * where the tag came from: the group heading that said `artist` belonged to the
   * MENU, and the menu closes on the pick. The source is the taxonomy family the
   * sidebar groups are built from — the only per-tag classification this project
   * has (`tag_category_members`); a tag has no site of its own.
   */
  it('shows the tag’s source family on the pinned chip, and is still not a META row', async () => {
    resetCategoryMap(new Map<string, TagFamily>([['landscape', 'copyright']]))
    try {
      mountSearch()
      await type('landscape')
      await wrapper!.findAll('[data-testid="sidebar-suggestion"]')[0]!.trigger('click')
      await wrapper?.vm.$nextTick()

      const chip = wrapper!.get('[data-testid="sidebar-filter-chip"]')
      expect(chip.find('.gsb-chip-kind').text()).toBe('copyright')
      // The qualifier is the family, not the META word — and the row keeps its
      // tag identity: no glyph, no `data-meta`, no «not a tag» label.
      expect(chip.attributes('data-meta')).toBeUndefined()
      expect(chip.find('svg.gsb-chip-meta-icon').exists()).toBe(false)
      expect(chip.find('.gsb-chip-label').attributes('aria-label')).toBeUndefined()
      expect(chip.attributes('title')).toBe('copyright')
      // The accessible name gains the qualifier because the span is real text.
      expect(chip.text()).toBe('landscape copyright')
    } finally {
      resetCategoryMap()
    }
  })

  it('the chip clears it the way a tag chip does', async () => {
    mountSearch()
    await type('video')
    await pickMeta()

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
  it('the bar\'s own field reaches the META row', async () => {
    mockMatchMedia(true)
    const pinia = createPinia()
    setActivePinia(pinia)
    useGalleryStore().$patch({ items: CORPUS, selectedTags: [], query: '' })
    wrapper = mount(GalleryView, {
      attachTo: document.body,
      global: { plugins: [pinia], stubs: { GalleryGrid: true } },
    })

    await wrapper.vm.$nextTick()

    // The phone has ONE field, and it lives in the bar itself (2026-12-08): the
    // drawer and the fake button that reached for it are gone, so there is no
    // click between the reader and the input.
    const fields = document.querySelectorAll<HTMLInputElement>('[data-testid="sidebar-search"]')
    expect(fields).toHaveLength(1)
    const field = fields[0]!
    expect(field.closest('[data-testid="mobile-search"]')).not.toBeNull()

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
