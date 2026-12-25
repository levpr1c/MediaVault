/**
 * The sidebar's search block: the TAG SUGGESTION COMBOBOX (owner todo 7) and the
 * REMOVABLE FILTER CHIPS that replaced «Reset all tags» (owner todo 8).
 *
 * ── THE SINGLE-HOLDER RULE, AND WHY IT IS THE FIRST ASSERTION HERE ───────────
 * `GallerySidebarSearch.vue` is the only writer of `query` in the sidebar, and its
 * header already accepts ONE local holder — `draft`, the PENDING WRITE for the
 * 300ms the store has not accepted yet — while calling a second one a bug: «a
 * second holder is how the sidebar's tag chip and the input end up disagreeing
 * about what is being searched, with neither one wrong».
 *
 * Everything this file adds therefore holds NO TEXT AND NO TAG LIST:
 *   · the chips are a `computed` PROJECTION of `store.selectedTags`, and the ✕
 *     calls `store.toggleTag` — the same action the sidebar group chip's click
 *     calls. Flip a tag from the group chip and a chip appears in the search block
 *     with no local anything to sync, which is asserted below;
 *   · a suggestion calls the same `store.toggleTag` a sidebar group chip's click
 *     calls and leaves the box empty — the field is a picker, the basket is the
 *     one visible statement of what is filtering. `GalleryUiSidebarSuggestionAppliesFilter.test.ts`
 *     owns that contract in full, including the repeat pick and the raw/decoded split;
 *   · the open/active state is transient VIEW state, not a value. `open` is a
 *     flag, `active` is an index, neither is persisted, neither is read outside
 *     this template and neither outlives the component.
 *
 * ── WHAT HAPPY-DOM PROVES AND WHAT IT DOES NOT ──────────────────────────────
 * It proves the MARKUP contract (roles, ids, `aria-*` wiring, which option is
 * active), the STATE MACHINE (keys → which option is active → what the store
 * holds afterwards) and the STYLESHEET's declarations, read off disk through the
 * repo's `cssBlock` helper because `vitest.config.ts` has no `css: true`. It
 * proves nothing about paint or geometry. The menu has never been seen in a
 * browser.
 */

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GallerySidebarSearch from '../mediavault/views/gallery/ui/GallerySidebarSearch.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration, readUi, stripComments } from './galleryCss'

/* ── fixtures ───────────────────────────────────────────────────────────────
   `studio`/`seaside` both carry count 1 so the alphabetical tie-break is
   exercised; the two rows the real corpus really contains — an ENTITY-ESCAPED key
   and a META tag — are here so neither can be offered anywhere. */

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

const LANA = "lana&#039;s_mother_(pokemon)"

const CORPUS = [
  row('keiko.jpg', 'keiko_tanaka'),
  row('keiko2.jpg', 'keiko_tanaka'),
  row('reiko.jpg', 'reiko_kaneko'),
  row('reiko2.jpg', 'reiko_kaneko'),
  row('reiko3.jpg', 'reiko_kaneko'),
  row('studio.jpg', 'studio'),
  row('seaside.jpg', 'seaside'),
  row('photo.jpg', 'photo'),
  row('lana.jpg', LANA),
  row('big.jpg', 'big_breasts'),
]

/** The listbox id the input's `aria-controls` must name. */
const LISTBOX_ID = 'gsb-suggestions'

let wrapper: VueWrapper | null = null

function mountSearch(selected: string[] = []): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useGalleryStore()
  store.$patch({ items: CORPUS, selectedTags: selected, query: '' })
  wrapper = mount(GallerySidebarSearch, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  return wrapper
}

function input(): HTMLInputElement {
  const el = wrapper?.element.querySelector('[data-testid="sidebar-search"]')
  if (!(el instanceof HTMLInputElement)) throw new Error('the search input is not an <input>')
  return el
}

async function type(text: string): Promise<void> {
  await wrapper?.find('[data-testid="sidebar-search"]').setValue(text)
}

async function press(key: string): Promise<void> {
  await wrapper?.find('[data-testid="sidebar-search"]').trigger('keydown', { key })
}

function store() {
  return useGalleryStore()
}

/** The menu's rows, in render order, by raw tag. */
function optionTags(): string[] {
  return (wrapper?.findAll('[data-testid="sidebar-suggestion"]') ?? []).map(
    (node) => node.attributes('data-tag') ?? '',
  )
}

/** The active option, or `null` when nothing is pointed at. */
function activeOption(): { attributes: (name: string) => string | undefined } | null {
  // `find` returns an EMPTY wrapper rather than `null` when nothing matches, so
  // the existence check is what makes "nothing is pointed at" observable — and
  // printable, since vitest cannot serialise an empty DOMWrapper for a diff.
  const found = wrapper?.find('[aria-selected="true"]')
  return found !== undefined && found.exists() ? found : null
}

/** The panel exists in the DOM only while it is open — nothing is merely hidden. */
function listboxOpen(): boolean {
  return wrapper?.find(`#${LISTBOX_ID}`).exists() ?? false
}

/** `selector → body` for every `:focus-visible` rule, comma lists split per part. */
function focusRings(css: string): string[] {
  const out: string[] = []
  let start = 0
  let depth = 0
  let openAt = 0
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === '{') {
      if (depth === 0) openAt = i
      depth += 1
    } else if (css[i] === '}' && --depth === 0) {
      const prelude = css.slice(start, openAt).trim()
      const body = css.slice(openAt + 1, i)
      start = i + 1
      if (!prelude.includes(':focus-visible')) continue
      if (!body.includes('outline') && !body.includes('box-shadow')) continue
      for (const part of prelude.split(',')) {
        out.push(part.trim().replace(/:focus-visible$/, '').trim())
      }
    }
  }
  return out
}

beforeEach(() => {
  window.localStorage?.clear()
  // The store fires `load()` from its setup body. A promise that NEVER settles parks
  // that walk on its first `await`, so the rows seeded into `store.items` are the rows
  // the component sees — no flush, no race, no timing inside a test.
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
 * 1 · THE COMBOBOX CONTRACT
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · the combobox contract', () => {
  it('the input is a combobox that owns a listbox', async () => {
    mountSearch()
    const el = input()

    expect(el.getAttribute('role')).toBe('combobox')
    expect(el.getAttribute('aria-autocomplete')).toBe('list')
    expect(el.getAttribute('aria-expanded')).toBe('false')
    expect(el.getAttribute('aria-controls')).toBe(LISTBOX_ID)
    // Nothing is active while the panel is shut, so the attribute is ABSENT rather
    // than naming an option that is not rendered.
    expect(el.hasAttribute('aria-activedescendant')).toBe(false)
    expect(el.getAttribute('data-testid')).toBe('sidebar-search')
    // The placeholder and the accessible name stay the reader's word for the field.
    expect((el.getAttribute('aria-label') ?? '').trim().length).toBeGreaterThan(0)

    await type('ke')
    expect(el.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(LISTBOX_ID)).not.toBeNull()
  })

  it('the panel is a listbox of options, and each option says whether it is selected', async () => {
    mountSearch()
    await type('s')

    expect(wrapper?.find(`#${LISTBOX_ID}`).attributes('role')).toBe('listbox')

    const options = wrapper?.findAll('[data-testid="sidebar-suggestion"]') ?? []
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) {
      expect(option.attributes('role')).toBe('option')
      // `aria-selected` IS the active state, so it needs no second holder.
      expect(['true', 'false']).toContain(option.attributes('aria-selected'))
    }
    // Typed alone, nothing is pointed at: a menu that highlights a suggestion the
    // reader never aimed at is picking for them, and Enter would then take it.
    expect(activeOption()).toBeNull()
  })

  it('never opens on an empty field, and never renders an empty listbox', async () => {
    mountSearch()
    await type('')
    expect(listboxOpen()).toBe(false)
    expect(input().getAttribute('aria-expanded')).toBe('false')

    // A needle the vocabulary does not contain is a SHUT panel, not an empty one —
    // an empty `role="listbox"` announces "suggestions" as a listbox.
    await type('z')
    expect(listboxOpen()).toBe(false)

    await type('ke')
    expect(listboxOpen()).toBe(true)
  })

  it('never offers the META tag the live corpus is 96% made of — as a TAG', async () => {
    // SUPERSEDED IN PART, 2026-11-29. This used to assert that typing `photo`
    // opened NOTHING, because `countTags` drops `META_TAGS` and `photo` was
    // therefore absent from the vocabulary. The owner then typed `video` and
    // `photo` himself and got an empty menu, and ruled that both belong here —
    // see `GalleryUiSidebarMetaSearch.test.ts` for the META group's own suite.
    //
    // What survives is the half that was always about the SIDEBAR: `photo` is
    // never a chip in a tag group and never a TAG suggestion, because 96% of the
    // corpus carries it and a pill on almost every card says nothing. On `photo`
    // the menu is now one META row and NO tag rows at all.
    mountSearch()
    await type('photo')
    expect(listboxOpen()).toBe(true)
    expect(optionTags(), 'no TAG row may be offered for a META word').toEqual([])
    expect(wrapper?.findAll('[data-testid="sidebar-suggestion-meta"]')).toHaveLength(1)
  })

  it('offers each tag once, ranked count-descending then alphabetically', async () => {
    mountSearch()
    // Both match `k` — whole-tag for `keiko_tanaka`, second word for
    // `reiko_kaneko` — which has 3 rows against `keiko_tanaka`'s 2. (`ko` would
    // match NEITHER: it is a suffix of `reiko`/`keiko`, and the rule is a prefix
    // rule.)
    await type('k')
    expect(optionTags()).toEqual(['reiko_kaneko', 'keiko_tanaka'])

    // A count tie at 1: alphabetical decides, exactly as the sidebar groups do.
    await type('s')
    expect(optionTags()).toEqual(['seaside', 'studio'])
    expect(new Set(optionTags()).size).toBe(optionTags().length)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE STATE MACHINE
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · keyboard is complete', () => {
  it('ArrowDown opens the menu, activates the first option and clamps at the last', async () => {
    mountSearch()
    await type('s')
    expect(optionTags()).toEqual(['seaside', 'studio'])
    expect(activeOption()).toBeNull()

    await press('ArrowDown')
    expect(activeOption()?.attributes('data-tag')).toBe('seaside')
    expect(input().getAttribute('aria-activedescendant')).toBe('gsb-suggestion-0')

    await press('ArrowDown')
    expect(activeOption()?.attributes('data-tag')).toBe('studio')
    expect(input().getAttribute('aria-activedescendant')).toBe('gsb-suggestion-1')

    // Clamped, not wrapped: a menu that jumps to the other end on one more press
    // is a menu a reader overshoots.
    await press('ArrowDown')
    expect(activeOption()?.attributes('data-tag')).toBe('studio')
  })

  it('ArrowUp walks back and clamps at the first', async () => {
    mountSearch()
    await type('s')

    await press('ArrowDown')
    await press('ArrowDown')
    await press('ArrowUp')
    expect(activeOption()?.attributes('data-tag')).toBe('seaside')

    await press('ArrowUp')
    expect(activeOption()?.attributes('data-tag')).toBe('seaside')
  })

  it('shows nothing when the field is empty, whatever the arrow keys do', async () => {
    // The asymmetry is deliberate: an empty field may not throw the whole page's
    // tag vocabulary at a reader who has not asked a question yet.
    mountSearch()
    await type('')
    await press('ArrowDown')
    expect(listboxOpen()).toBe(false)
    expect(activeOption()).toBeNull()
  })

  it('Enter on the active option applies the TAG — immediately, past the debounce', async () => {
    const view = mountSearch()
    await type('s')
    await press('ArrowDown')
    await press('Enter')
    await view.vm.$nextTick()

    // The RAW key, not the label: `keiko_tanaka` filters and `keiko tanaka`
    // matches nothing — the split `GallerySidebar.vue` documents about `chip.label`.
    // It lands in `selectedTags`, exactly where the sidebar's own group chip puts
    // it, so choosing here and clicking there are one action with one outcome.
    expect(store().selectedTags).toEqual(['seaside'])
    expect(
      wrapper?.findAll('[data-testid="sidebar-filter-chip"]')[0]?.attributes('data-tag'),
      'the chip under the field is the whole visible statement of what is filtering',
    ).toBe('seaside')
    // The box is left EMPTY, because the field is a picker: a needle left beside a
    // tag filter would be two filters at once and the reader could not tell which
    // emptied the wall.
    expect(input().value).toBe('')
    expect(store().query).toBe('')
    // Selecting is a SUBMIT: no pending timer, so the store is written once and the
    // box cannot be seen disagreeing with it for 300ms after the reader committed.
    expect(vi.getTimerCount()).toBe(0)
    expect(listboxOpen()).toBe(false)
  })

  it('Enter with nothing active applies what was typed as a TAG token', async () => {
    const view = mountSearch()
    await type('studio')
    expect(listboxOpen()).toBe(true)
    await press('Enter')
    await view.vm.$nextTick()

    // The menu is open but nothing is pointed at, so Enter applies the typed
    // word as its own filter token (not a substring query, and not an implicit
    // pick of the first suggestion).
    expect(store().selectedTags).toEqual(['studio'])
    expect(store().query).toBe('')
    expect(input().value).toBe('')
    expect(
      wrapper?.findAll('[data-testid="sidebar-filter-chip"]')[0]?.attributes('data-tag'),
    ).toBe('studio')
  })

  it('Enter normalises a multi-word tag to its underscore key inside the field', async () => {
    const view = mountSearch()
    await type('Big Breasts')
    await press('Enter')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['big_breasts'])
    expect(store().query).toBe('')
    const chip = wrapper?.findAll('[data-testid="sidebar-filter-chip"]')[0]
    expect(chip?.attributes('data-tag')).toBe('big_breasts')
    expect(chip?.text()).toBe('big_breasts')
    // The token lives INSIDE the search field box, before the input.
    expect(chip?.element.closest('.gsb-input-wrap')).not.toBeNull()
  })

  it('Escape closes the menu and NOTHING ELSE — the field keeps its text', async () => {
    const view = mountSearch()
    await type('kei')
    expect(listboxOpen()).toBe(true)

    await press('Escape')
    await view.vm.$nextTick()

    expect(listboxOpen()).toBe(false)
    expect(input().getAttribute('aria-expanded')).toBe('false')
    // Not cleared. Escape is a MENU key here; wiping the query is the ✕ and the
    // clear button's job, and both are visible controls.
    expect(input().value).toBe('kei')
    expect(store().query).toBe('')
    // Focus comes back to the field, so the reader can carry on typing.
    expect(document.activeElement).toBe(input())
  })

  it('leaving the field closes the menu, which is what Tab does', async () => {
    mountSearch()
    await type('kei')
    expect(listboxOpen()).toBe(true)

    await wrapper?.find('[data-testid="sidebar-search"]').trigger('blur')

    expect(listboxOpen()).toBe(false)
    expect(input().value).toBe('kei')
  })

  it('the 300ms debounce is untouched: the menu is immediate, the store write is late', async () => {
    mountSearch()
    await type('rei')

    // The MENU reads the draft, so it is open before the store has been written.
    expect(listboxOpen()).toBe(true)
    expect(optionTags()).toEqual(['reiko_kaneko'])
    expect(store().query).toBe('')

    vi.advanceTimersByTime(300)
    await wrapper?.vm.$nextTick()

    expect(store().query).toBe('rei')
    // …and the menu is STILL open across the commit: the debounce wrote the store
    // without touching the panel.
    expect(listboxOpen()).toBe(true)
  })

  it('a store-side `setQuery` from anywhere else closes the menu and reaches the box', async () => {
    // The toolbar owns the other half of `query`. A commit that moves the store
    // somewhere `draft` is not has to re-sync the box AND put the menu away, or the
    // menu would go on suggesting a prefix the reader can no longer see.
    const view = mountSearch()
    await type('kei')
    expect(listboxOpen()).toBe(true)

    store().setQuery('studio')
    await view.vm.$nextTick()

    expect(input().value).toBe('studio')
    expect(listboxOpen()).toBe(false)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE FILTER CHIPS (owner todo 8)
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · selected tags render as removable chips', () => {
  it('renders one booru-style token per selected tag, inside the search field', async () => {
    mountSearch(['keiko_tanaka', LANA])

    const chips = wrapper?.findAll('[data-testid="sidebar-filter-chip"]') ?? []
    expect(chips).toHaveLength(2)
    // Tokens show the column's own identity spelling: decoded entities, but
    // underscores kept (`big_breasts`, not `big breasts`) and no family label.
    expect(chips[0]?.text()).toBe('keiko_tanaka')
    expect(chips[1]?.text()).toContain("lana's_mother_(pokemon)")
    // …and the chip keeps the RAW key, because that is what filters.
    expect(chips[1]?.attributes('data-tag')).toBe(LANA)
    // The field box encloses the tokens; the box is what grows downward.
    expect(chips[0]?.element.closest('.gsb-input-wrap')).not.toBeNull()
    expect(
      wrapper?.find('[data-testid="sidebar-filters"]')?.element.closest('[data-testid="sidebar-search-row"]'),
    ).not.toBeNull()
  })

  it('the ✕ removes exactly that one tag and leaves the rest', async () => {
    const view = mountSearch(['keiko_tanaka', 'reiko_kaneko', LANA])
    const removes = wrapper?.findAll('[data-testid="sidebar-filter-remove"]') ?? []
    expect(removes).toHaveLength(3)

    await removes[1]?.trigger('click')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['keiko_tanaka', LANA])
    expect(wrapper?.findAll('[data-testid="sidebar-filter-chip"]')).toHaveLength(2)
  })

  it('the ✕ is a real button whose accessible name says which tag it removes', async () => {
    mountSearch([LANA])
    const remove = wrapper!.get('[data-testid="sidebar-filter-remove"]')

    expect(remove.element.tagName).toBe('BUTTON')
    expect(remove.attributes('type')).toBe('button')
    const name = (remove.attributes('aria-label') ?? '').trim()
    expect(name.length).toBeGreaterThan(0)
    expect(name).toContain("lana's_mother_(pokemon)")
    // The glyph is decorative; the name above is the control.
    expect(remove.find('svg').attributes('aria-hidden')).toBe('true')
    // A chip is a `<span>`, never a button containing a button: nesting interactive
    // elements is what makes a chip's own keyboard behaviour undefined.
    expect(wrapper!.get('[data-testid="sidebar-filter-chip"]').element.tagName).toBe('SPAN')
  })

  it('a tag selected OUTSIDE this block gets a chip with no local sync at all', async () => {
    // The whole "no second source of truth" argument in one assertion: the sidebar
    // group chip's `@click` calls `store.toggleTag` directly, and this component
    // holds no list to reconcile.
    const view = mountSearch([])
    expect(wrapper?.findAll('[data-testid="sidebar-filter-chip"]')).toHaveLength(0)

    store().toggleTag('studio')
    await view.vm.$nextTick()

    const chips = wrapper?.findAll('[data-testid="sidebar-filter-chip"]') ?? []
    expect(chips).toHaveLength(1)
    expect(chips[0]?.text()).toBe('studio')
  })

  it('renders nothing at all while no tag is selected', () => {
    mountSearch([])
    expect(wrapper?.find('[data-testid="sidebar-filters"]').exists()).toBe(false)
    expect(wrapper?.find('[data-testid="sidebar-clear-tags"]').exists()).toBe(false)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE TOKEN FIELD — no separate chip row, no «Clear all» pill
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · tokens live in the field itself', () => {
  it('has no separate clear-all control; each token removes itself', () => {
    mountSearch(['keiko_tanaka', 'reiko_kaneko'])
    expect(wrapper?.find('[data-testid="sidebar-clear-tags"]').exists()).toBe(false)
    expect(wrapper?.find('.gsb-reset').exists()).toBe(false)
    // The token strip is a child of the bordered search box, not a row below it.
    const tokens = wrapper!.get('[data-testid="sidebar-filters"]')
    expect(tokens.classes()).toContain('gsb-tokens')
    expect(tokens.element.parentElement?.classList.contains('gsb-input-wrap')).toBe(true)
    expect(tokens.element.closest('[data-testid="sidebar-search-row"]')).not.toBeNull()
  })

  it('removing one token leaves the rest in order', async () => {
    const view = mountSearch(['keiko_tanaka', 'reiko_kaneko', LANA])
    const removes = wrapper?.findAll('[data-testid="sidebar-filter-remove"]') ?? []
    await removes[1]?.trigger('click')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['keiko_tanaka', LANA])
  })

  it('keeps a focus ring on every control it adds', () => {
    mountSearch(['keiko_tanaka'])
    const rings = focusRings(stripComments(readUi('GallerySidebarSearch.vue')))
    for (const selector of ['.gsb-clear', '.gsb-chip-x']) {
      expect(rings, `no :focus-visible ring for ${selector}`).toContain(selector)
    }
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE STYLESHEET
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · the sheet', () => {
  const source = readUi('GallerySidebarSearch.vue')
  const css = stripComments(source)

  it('a tag label is never truncated — it wraps', () => {
    // `corners.css:69` declares a GLOBAL `.gv-chip { white-space: nowrap }` and the
    // panel's own `.gv-chip` restates `white-space: normal` to outrank it
    // (`GallerySidebar.css:496-497`). A third label surface in the same panel keeps
    // the same contract, for the same reason.
    const label = cssBlock(css, '.gsb-chip-label')
    expect(declaration(label, 'white-space')).toBe('normal')
    expect(declaration(label, 'overflow-wrap')).toBe('anywhere')

    const chip = cssBlock(css, '.gsb-chip')
    // The constraint stays; the failure mode is what changed.
    expect(declaration(chip, 'max-width')).toBe('100%')
    for (const property of ['text-overflow', 'overflow', 'white-space']) {
      expect(declaration(chip, property), `.gsb-chip must not declare ${property}`).toBeNull()
    }
  })

  it("the chips speak the panel's own chip vocabulary, not a third style", () => {
    const chip = cssBlock(css, '.gsb-chip')
    // The sidebar's chips are `border-radius: 4px` at `font-weight: 500`
    // (`GallerySidebar.css:489-499`). `9999px` is a standing owner ban over every
    // gallery sheet and is counted at zero by `MediaVaultCorners.test.ts`.
    expect(declaration(chip, 'border-radius')).toBe('4px')
    expect(declaration(chip, 'font-weight')).toBe('500')
    expect(css).not.toMatch(/9999px/)
  })

  it('the search box is a wrapping token field that grows downward', () => {
    const wrap = cssBlock(css, '.gsb-input-wrap')
    expect(declaration(wrap, 'flex-wrap')).toBe('wrap')
    // No height cap and no clipping: more rows of tokens make the box taller.
    expect(declaration(wrap, 'max-height')).toBeNull()
    expect(declaration(wrap, 'overflow')).toBeNull()
    expect(declaration(wrap, 'overflow-y')).toBeNull()
    const tokens = cssBlock(css, '.gsb-tokens')
    expect(declaration(tokens, 'flex-wrap')).toBe('wrap')
    // The border moved from the bare input to the wrapper that holds the tokens.
    expect(declaration(cssBlock(css, '.gsb-input'), 'border')).toBe('0')
    expect(declaration(wrap, 'border')).not.toBeNull()
  })

  it('declares NO motion, so the file owes no reduced-motion gate', () => {
    expect(css).not.toMatch(/transition\s*:/)
    expect(css).not.toMatch(/animation\s*[:@]/)
    // `GalleryUiFxMotionGates` pins this file's gate count at exactly 0.
    expect(source.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).toHaveLength(0)
  })

  it('is not gated behind a banned viewport API, and adds no blur', () => {
    expect(source).not.toMatch(/innerWidth|innerHeight|matchMedia/)
    expect(css).not.toMatch(/backdrop-filter|backdrop-blur/)
  })

  it('the search input keeps `font-family: inherit`, which is why it follows the page', () => {
    // `GalleryUiFontPurity.test.ts` pins this declaration by LINE; the rule, not the
    // number, is what that suite is about.
    expect(declaration(cssBlock(css, '.gsb-input'), 'font-family')).toBe('inherit')
  })
})