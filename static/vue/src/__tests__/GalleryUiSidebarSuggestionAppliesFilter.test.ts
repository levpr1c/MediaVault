/**
 * CHOOSING A SUGGESTION IS A FILTER — the regression suite for owner report
 * «когда я в поиске пишу тег и жму enter, выбираю в выпадающем меню, ОН ПОЧЕМУ НЕ
 * ВЫБИРАЕТСЯ и НЕ ОТОБРАЖАЕТСЯ чуть ниже».
 *
 * ── THE DEFECT, IN ONE SENTENCE ──────────────────────────────────────────────
 * `GallerySidebarSearch.vue:141-142` used to write `draft = chip.tag` and commit it
 * as a TEXT QUERY. The wall filtered on a substring, the chip row under the field
 * stayed empty, and the two halves of one panel said different things: the box
 * read `seaside`, the basket said «nothing is filtered». The owner asked for the
 * chip because clicking that same tag in the group list below ALREADY produces
 * one (`GallerySidebar.vue:199` → `store.toggleTag`) — two entry points into one
 * vocabulary with two different outcomes.
 *
 * ── THE MODEL THIS SUITE PINS: (a), the FIELD IS A PICKER ────────────────────
 * Choosing a suggestion calls `store.toggleTag(chip.tag)` — the identical action
 * a group chip's click calls — and clears the needle. Three consequences, each
 * asserted below rather than argued:
 *   · ONE statement of what is filtering. The chips are a projection of
 *     `store.selectedTags`, so the basket is the whole truth and the field is
 *     only ever a needle for the menu.
 *   · NO double filter. Model (b) — tag equality AND a substring query — is what
 *     §4 below rules out by construction: the pick wipes `store.query`, so the
 *     box and the wall can never answer two different questions at once.
 *   · the debounce can never resurrect a needle the reader has already replaced
 *     with a tag, which is the one race a `draft` holder could have introduced
 *     here (`vi.getTimerCount()` is asserted to be 0 after every pick).
 *
 * ── TOGGLE, NOT IDEMPOTENT-ADD ───────────────────────────────────────────────
 * Re-picking a tag already in the basket REMOVES it, because that is what
 * `store.toggleTag` means and what the group chip in the same panel means. The
 * alternative — "picking an already-selected suggestion does nothing" — would
 * give the same tag two meanings depending on which of the two surfaces answered,
 * which is precisely the class of defect this panel's header is written against.
 * Because removal is the outcome, an option that is already filtering SAYS SO:
 * `data-filtered` for the eye and an `aria-label` suffix for the reader, since
 * `aria-selected` is already spoken for (it is the ACTIVE option, not the
 * filtered one — see `GalleryUiSidebarSearchCombobox.test.ts:204-208`).
 *
 * ── PAGE-SCOPED SUGGESTIONS (owner, 2026-12-26) ─────────────────────────────
 * `GallerySidebarSearch.vue` now counts `store.paged`, so after a tag filter is
 * applied the menu offers only tags that exist on that filtered page. Tests that
 * need a second tag to remain offered after the first pick therefore use a
 * corpus where the two tags coexist on a row (the intersection is non-empty);
 * with the default fixture each tag lives on its own rows, so only the active
 * tag remains suggested — asserted explicitly in §2.
 *
 * ── WHAT happy-dom CANNOT PROVE ──────────────────────────────────────────────
 * Store state, the chip row's identity, the combobox ARIA and the stylesheet's
 * declarations. It proves nothing about paint, geometry or a real menu's
 * position; `GallerySidebarSearch.vue` has never been seen in a browser at any
 * width and this suite does not change that.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GallerySidebarSearch from '../mediavault/views/gallery/ui/GallerySidebarSearch.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'

/* ── fixtures ───────────────────────────────────────────────────────────────
   Distinct counts so the ranking is deterministic, and the real corpus's
   ENTITY-ESCAPED key so the raw/decoded split is exercised end to end. */

function row(name: string, tags: string) {
  return {
    path: `gallery/${name}`,
    name,
    tags,
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
  }
}

/** The key as `files.tags` really stores it, and what therefore filters. */
const FRIEREN = "frieren_beyond_journey&#039;s_end"

const CORPUS = [
  row('keiko.jpg', 'keiko_tanaka'),
  row('keiko2.jpg', 'keiko_tanaka'),
  row('reiko.jpg', 'reiko_kaneko'),
  row('reiko2.jpg', 'reiko_kaneko'),
  row('reiko3.jpg', 'reiko_kaneko'),
  row('frieren.jpg', FRIEREN),
  row('studio.jpg', 'studio'),
]

/** Every row carrying `tag`, in corpus order — what the wall must show for it. */
function rowsFor(tag: string, corpus: readonly (typeof CORPUS)[number][] = CORPUS): string[] {
  return corpus.filter((r) => r.tags.split(',').includes(tag)).map((r) => r.name)
}

/**
 * A corpus where `reiko_kaneko` and `keiko_tanaka` coexist on `both.jpg`:
 * enough `reiko_kaneko` rows that it still ranks first, and a `keiko_tanaka`
 * row inside the reiko-filtered page so the page-scoped menu keeps it.
 */
const TWO_TAGS: readonly (typeof CORPUS)[number][] = [
  row('both.jpg', 'reiko_kaneko,keiko_tanaka'),
  row('reiko2.jpg', 'reiko_kaneko'),
  row('reiko3.jpg', 'reiko_kaneko'),
  row('keiko-only.jpg', 'keiko_tanaka'),
  row('studio.jpg', 'studio'),
]

let wrapper: VueWrapper | null = null

function mountSearch(
  selected: string[] = [],
  items: readonly (typeof CORPUS)[number][] = CORPUS,
): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items, selectedTags: selected, query: '' })
  wrapper = mount(GallerySidebarSearch, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  return wrapper
}

function gallery() {
  return useGalleryStore()
}

function input(): HTMLTextAreaElement {
  const el = wrapper?.element.querySelector('[data-testid="sidebar-search"]')
  if (!(el instanceof HTMLTextAreaElement)) throw new Error('the search field is not a <textarea>')
  return el
}

async function type(text: string): Promise<void> {
  await wrapper?.find('[data-testid="sidebar-search"]').setValue(text)
}

async function press(key: string): Promise<void> {
  await wrapper?.find('[data-testid="sidebar-search"]').trigger('keydown', { key })
}

/** Let the 300ms search debounce fire, so the store genuinely holds the needle. */
async function settleDebounce(): Promise<void> {
  vi.advanceTimersByTime(300)
  await wrapper?.vm.$nextTick()
}

function optionTags(): string[] {
  return (wrapper?.findAll('[data-testid="sidebar-suggestion"]') ?? []).map(
    (node) => node.attributes('data-tag') ?? '',
  )
}

function optionAt(index: number) {
  return wrapper?.findAll('[data-testid="sidebar-suggestion"]')[index]
}

/** The visible tags in the field text, split the way the field writes them. */
function fieldTags(): string[] {
  return input().value.split(/[\s,]+/).filter(Boolean)
}

/** Choose the suggestion at `index` with the pointer, and settle the render. */
async function pick(index = 0): Promise<void> {
  const option = optionAt(index)
  if (option === undefined) throw new Error(`no suggestion at index ${index}: ${optionTags().join(', ')}`)
  await option.trigger('click')
  await wrapper?.vm.$nextTick()
}

beforeEach(() => {
  window.localStorage?.clear()
  // The store fires `load()` from its setup body; a promise that never settles
  // parks that walk on its first `await`, so the seeded rows are the only rows.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  vi.useFakeTimers()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE BUG — a chosen suggestion never reached the filter
 * ═══════════════════════════════════════════════════════════════════ */
describe('a chosen suggestion applies as a tag filter', () => {
  it('puts the RAW tag in `selectedTags` and in the field text', async () => {
    mountSearch()
    // Count-descending, so index 0 is `reiko_kaneko` (3 rows) over `keiko_tanaka`.
    await type('k')
    expect(optionTags()).toEqual(['reiko_kaneko', 'keiko_tanaka'])

    await pick()

    expect(gallery().selectedTags).toEqual(['reiko_kaneko'])
    expect(gallery().query).toBe('')
    expect(input().value).toBe('reiko_kaneko')
  })

  it('replaces the typed needle with the chosen tag and leaves no query behind', async () => {
    mountSearch()
    await type('k')
    expect(gallery().query).toBe('')

    await pick()

    expect(gallery().query).toBe('')
    expect(input().value).toBe('reiko_kaneko')
    expect(gallery().selectedTags).toEqual(['reiko_kaneko'])
  })

  it('typing never schedules a debounce write; only Enter/pick commits tags', async () => {
    mountSearch()
    await type('k')
    expect(vi.getTimerCount()).toBe(0)

    await pick()
    expect(vi.getTimerCount()).toBe(0)

    // Let any stray timer run out: nothing may revive the old needle.
    await settleDebounce()
    expect(gallery().query).toBe('')
    expect(gallery().selectedTags).toEqual(['reiko_kaneko'])
  })

  it('the field text is decoded while the RAW key is what filters', async () => {
    mountSearch()
    await type('frieren')
    expect(optionTags()).toEqual([FRIEREN])

    await pick()

    expect(gallery().selectedTags).toEqual([FRIEREN])
    expect(fieldTags()).toEqual(["frieren_beyond_journey's_end"])
    expect(input().value).not.toContain('&#039;')
    expect(gallery().filtered.map((file) => file.name)).toEqual(rowsFor(FRIEREN))
  })

  it('the wall shows exactly the rows the field names', async () => {
    mountSearch([], TWO_TAGS)
    await type('k')
    await pick(0)
    expect(gallery().filtered.map((file) => file.name)).toEqual(rowsFor('reiko_kaneko', TWO_TAGS))

    // Append a second partial token after the first tag's text and pick the
    // coexisting `keiko_tanaka` (ranked below `reiko_kaneko` on this page).
    await type('reiko_kaneko k')
    expect(optionTags()).toEqual(['reiko_kaneko', 'keiko_tanaka'])
    await pick(1)
    // Both tags now: the predicate is AND, so the set is the intersection.
    expect(gallery().selectedTags).toEqual(['reiko_kaneko', 'keiko_tanaka'])
    expect(input().value).toBe('reiko_kaneko keiko_tanaka')
    expect(gallery().filtered.map((file) => file.name)).toEqual(['both.jpg'])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE REPEAT — choosing the same suggestion twice
 * ═══════════════════════════════════════════════════════════════════ */
describe('choosing the same suggestion twice', () => {
  it('REMOVES the tag, because it toggles the applied set', async () => {
    mountSearch()
    await type('rei')
    await pick()
    expect(gallery().selectedTags).toEqual(['reiko_kaneko'])
    expect(input().value).toBe('reiko_kaneko')

    // Second round, same needle, same option.
    await type('rei')
    await pick()

    expect(gallery().selectedTags).toEqual([])
    expect(input().value).toBe('')
    expect(gallery().query, 'the removal leaves no text query behind either').toBe('')
    expect(gallery().filtered).toHaveLength(CORPUS.length)
  })

  it('removes a tag that was selected from the GROUP LIST, not just one picked here', async () => {
    mountSearch(['reiko_kaneko'])
    expect(fieldTags()).toEqual(['reiko_kaneko'])

    await type('k')
    expect(optionTags()).toEqual(['reiko_kaneko'])
    await pick(0)

    expect(gallery().selectedTags).toEqual([])
    expect(input().value).toBe('')
    expect(gallery().filtered).toHaveLength(CORPUS.length)
  })

  it('says so before the click: an already-filtering option is marked for eye and reader', async () => {
    const tied = [
      row('shared-1.jpg', 'keiko_tanaka,reiko_kaneko'),
      row('shared-2.jpg', 'keiko_tanaka,reiko_kaneko'),
    ]
    mountSearch(['keiko_tanaka'], tied)
    await type('k')
    expect(optionTags()).toEqual(['keiko_tanaka', 'reiko_kaneko'])

    const marked = optionAt(0)
    expect(marked?.attributes('data-filtered')).toBe('true')
    expect(marked?.attributes('aria-label')).toContain('already filtering')
    expect(marked?.find('svg').attributes('aria-hidden')).toBe('true')

    const untouched = optionAt(1)
    expect(untouched?.attributes('data-filtered')).toBeUndefined()
    expect(untouched?.attributes('aria-label')).toBeUndefined()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · VISIBLE STATE == APPLIED STATE, and cannot drift
 * ═══════════════════════════════════════════════════════════════════ */
describe('the visible state and the applied state cannot diverge', () => {
  it('the field text IS `selectedTags` — same order, same keys, after add and remove', async () => {
    const view = mountSearch([], TWO_TAGS)
    await type('k')
    await pick(0)
    await type('reiko_kaneko k')
    await pick(1)

    expect(gallery().selectedTags).toEqual(['reiko_kaneko', 'keiko_tanaka'])
    expect(fieldTags()).toEqual([...gallery().selectedTags])
    expect(input().value).toBe('reiko_kaneko keiko_tanaka')

    // Editing the text to one tag and pressing Enter removes the other through
    // the same store write.
    await type('keiko_tanaka')
    await press('Enter')
    await view.vm.$nextTick()

    expect(gallery().selectedTags).toEqual(['keiko_tanaka'])
    expect(input().value).toBe('keiko_tanaka')
    expect(gallery().filtered.map((file) => file.name)).toEqual(rowsFor('keiko_tanaka', TWO_TAGS))
  })

  it('a pick, an edited field text and the wall settle on ONE answer', async () => {
    mountSearch([], TWO_TAGS)
    await type('rei')
    await pick()
    expect(input().value).toBe('reiko_kaneko')

    await type('reiko_kaneko k')
    await pick(1)

    expect(gallery().query, 'nothing may resurrect the needle').toBe('')
    expect(input().value).toBe('reiko_kaneko keiko_tanaka')
    expect(gallery().selectedTags).toEqual(['reiko_kaneko', 'keiko_tanaka'])
    expect(fieldTags()).toEqual([...gallery().selectedTags])
    expect(gallery().filtered.map((file) => file.name)).toEqual(['both.jpg'])
  })

  it('holds no pill tokens — applied tags are plain text in the field', () => {
    const source = stripSfcComments(readUi('GallerySidebarSearch.vue'))
    expect(source).not.toMatch(/selectedChips|sidebar-filter-chip|gsb-chip/)
    expect(source).not.toMatch(/ref\s*\(\s*store\.selectedTags/)
    expect(source).toMatch(/store\.setTags\(/)
    expect(source).toMatch(/tokensOf\(/)
  })

  it('every basket mutation in the block goes through the store, never a local write', () => {
    const source = stripSfcComments(readUi('GallerySidebarSearch.vue'))
    const actions = new Set(source.match(/store\.(?:toggleTag|clearTags|setTags|setQuery)\b/g) ?? [])
    // The field applies the whole text through `setTags`, and clears any legacy
    // substring `query`; no parallel local basket exists.
    expect([...actions].sort()).toEqual(['store.setQuery', 'store.setTags'])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE COMBOBOX CONTRACT, AFTER THE CHANGE
 * ═══════════════════════════════════════════════════════════════════ */
describe('the combobox contract survives the filter change', () => {
  it('keeps its roles and its active-descendant wiring', async () => {
    mountSearch()
    const el = input()
    expect(el.getAttribute('role')).toBe('combobox')
    expect(el.getAttribute('aria-autocomplete')).toBe('list')
    expect(el.getAttribute('aria-expanded')).toBe('false')
    expect(el.getAttribute('aria-controls')).toBe('gsb-suggestions')
    expect(el.hasAttribute('aria-activedescendant')).toBe(false)

    await type('rei')
    expect(el.getAttribute('aria-expanded')).toBe('true')
    expect(wrapper?.find('#gsb-suggestions').attributes('role')).toBe('listbox')
    expect(optionAt(0)?.attributes('role')).toBe('option')
    expect(['true', 'false']).toContain(optionAt(0)?.attributes('aria-selected'))

    await press('ArrowDown')
    expect(el.getAttribute('aria-activedescendant')).toBe('gsb-suggestion-0')

    await press('Enter')
    expect(wrapper?.find('#gsb-suggestions').exists()).toBe(false)
    expect(input().hasAttribute('aria-activedescendant')).toBe(false)
    expect(gallery().selectedTags).toEqual(['reiko_kaneko'])
    expect(input().value).toBe('reiko_kaneko')
  })

  it('Enter with nothing pointed at applies the typed word as a tag token', async () => {
    mountSearch()
    await type('studio')

    await press('Enter')

    // The owner's rule (2026-12-26): Enter in the tag field is a TAG query, not
    // a substring search; the field text is the visible filter.
    expect(gallery().query).toBe('')
    expect(gallery().selectedTags).toEqual(['studio'])
    expect(input().value).toBe('studio')
  })

  it('Escape still closes only the menu and keeps the needle', async () => {
    const view = mountSearch()
    await type('rei')
    await press('Escape')
    await view.vm.$nextTick()

    expect(wrapper?.find('#gsb-suggestions').exists()).toBe(false)
    expect(input().value).toBe('rei')
    expect(gallery().selectedTags).toEqual([])
  })

  it('never opens on an empty field', async () => {
    mountSearch()
    await type('')
    expect(wrapper?.find('#gsb-suggestions').exists()).toBe(false)
    expect(input().getAttribute('aria-expanded')).toBe('false')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE STYLESHEET — the "already filtering" mark
 * ═══════════════════════════════════════════════════════════════════ */
describe('the already-filtering mark', () => {
  const css = stripComments(readUi('GallerySidebarSearch.vue'))

  it('is its own class, so the pinned `.gsb-chip*` rules are untouched', () => {
    const mark = cssBlock(css, '.gsb-option-mark')
    expect(mark, '.gsb-option-mark rule not found').not.toBe('')
    expect(declaration(mark, 'flex-shrink')).toBe('0')
  })

  it('owes no motion gate, like the rest of the file', () => {
    // `GalleryUiFxMotionGates` pins this file's gate count at exactly 0, so a
    // `transition` here would have to be paid for by a new reduced-motion block.
    expect(css).not.toMatch(/transition\s*:/)
    expect(css).not.toMatch(/animation\s*[:@]/)
  })
})