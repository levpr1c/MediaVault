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

  it('Enter on the active option applies the TAG into the field text', async () => {
    const view = mountSearch()
    await type('s')
    await press('ArrowDown')
    await press('Enter')
    await view.vm.$nextTick()

    // The RAW key, not the label: `keiko_tanaka` filters and `keiko tanaka`
    // matches nothing. The field text itself is the visible statement of what is
    // filtering (booru-style), with no detached pill to remove.
    expect(store().selectedTags).toEqual(['seaside'])
    expect(input().value).toBe('seaside')
    expect(wrapper?.find('[data-testid="sidebar-filter-chip"]').exists()).toBe(false)
    expect(store().query).toBe('')
    expect(vi.getTimerCount()).toBe(0)
    expect(listboxOpen()).toBe(false)
  })

  it('Enter with nothing active applies what was typed as a TAG token', async () => {
    const view = mountSearch()
    await type('studio')
    expect(listboxOpen()).toBe(true)
    await press('Enter')
    await view.vm.$nextTick()

    // The field applies the typed word as its own filter token (not a substring
    // query, and not an implicit pick of the first suggestion).
    expect(store().selectedTags).toEqual(['studio'])
    expect(store().query).toBe('')
    expect(input().value).toBe('studio')
  })

  it('Enter normalises a multi-word tag to its underscore key inside the field', async () => {
    const view = mountSearch()
    await type('Big Breasts')
    await press('Enter')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['big_breasts'])
    expect(store().query).toBe('')
    expect(input().value).toBe('big_breasts')
    expect(input().tagName.toLowerCase()).toBe('textarea')
  })

  it('Escape closes the menu and NOTHING ELSE — the field keeps its text', async () => {
    const view = mountSearch()
    await type('kei')
    expect(listboxOpen()).toBe(true)

    await press('Escape')
    await view.vm.$nextTick()

    expect(listboxOpen()).toBe(false)
    expect(input().getAttribute('aria-expanded')).toBe('false')
    expect(input().value).toBe('kei')
    expect(store().query).toBe('')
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

  it('typing drives the menu immediately without writing store.query', async () => {
    const view = mountSearch()
    await type('rei')

    expect(listboxOpen()).toBe(true)
    expect(optionTags()).toEqual(['reiko_kaneko'])
    expect(store().query).toBe('')
    expect(store().selectedTags).toEqual([])

    vi.advanceTimersByTime(300)
    await view.vm.$nextTick()
    // No debounce: the field text is committed as tags only by Enter / a pick.
    expect(store().query).toBe('')
    expect(store().selectedTags).toEqual([])
  })

  it('a store-side `setQuery` from anywhere else closes the menu and reaches the box', async () => {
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
 * 3 · THE TAG TEXT IN THE SEARCH FIELD
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · selected tags are plain text in the field', () => {
  it('shows all selected tags as booru-style text, not removable pills', () => {
    mountSearch(['keiko_tanaka', LANA])

    // Decoded entities, underscores kept (`big_breasts`, not `big breasts`),
    // space-separated inside ONE textarea.
    expect(input().value).toBe("keiko_tanaka lana's_mother_(pokemon)")
    expect(wrapper?.findAll('[data-testid="sidebar-filter-chip"]')).toHaveLength(0)
    expect(wrapper?.findAll('.gsb-chip')).toHaveLength(0)
    expect(wrapper?.find('[data-testid="sidebar-filters"]').exists()).toBe(false)
  })

  it('removes a tag by editing the field text and pressing Enter', async () => {
    const view = mountSearch(['keiko_tanaka', 'reiko_kaneko', LANA])
    await type('keiko_tanaka')
    await press('Enter')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['keiko_tanaka'])
    expect(input().value).toBe('keiko_tanaka')
  })

  it('the clear button wipes the field text and the tag filter', async () => {
    const view = mountSearch(['keiko_tanaka', LANA])
    await wrapper?.get('[data-testid="sidebar-search-clear"]').trigger('click')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual([])
    expect(input().value).toBe('')
  })

  it('a tag selected OUTSIDE this block reaches the field text', async () => {
    const view = mountSearch([])
    expect(input().value).toBe('')

    store().toggleTag('studio')
    await view.vm.$nextTick()

    expect(input().value).toBe('studio')
  })

  it('renders an empty field while no tag is selected', () => {
    mountSearch([])
    expect(input().value).toBe('')
    expect(wrapper?.find('[data-testid="sidebar-filters"]').exists()).toBe(false)
    expect(wrapper?.find('[data-testid="sidebar-clear-tags"]').exists()).toBe(false)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE TEXTAREA FIELD — no pill row, no «Clear all» pill
 * ═══════════════════════════════════════════════════════════════════ */
describe('search block · the field is an auto-growing text query', () => {
  it('has no pill/chip controls and no separate clear-all button', () => {
    mountSearch(['keiko_tanaka', 'reiko_kaneko'])
    expect(wrapper?.find('[data-testid="sidebar-clear-tags"]').exists()).toBe(false)
    expect(wrapper?.find('.gsb-reset').exists()).toBe(false)
    expect(wrapper?.find('.gsb-chip').exists()).toBe(false)
    expect(input().value).toBe('keiko_tanaka reiko_kaneko')
    expect(input().closest('[data-testid="sidebar-search-row"]')).not.toBeNull()
  })

  it('applies several space-separated tags from one Enter', async () => {
    const view = mountSearch()
    await type('keiko_tanaka studio')
    await press('Enter')
    await view.vm.$nextTick()

    expect(store().selectedTags).toEqual(['keiko_tanaka', 'studio'])
    expect(input().value).toBe('keiko_tanaka studio')
  })

  it('keeps a focus ring on every control it adds', () => {
    mountSearch(['keiko_tanaka'])
    const rings = focusRings(stripComments(readUi('GallerySidebarSearch.vue')))
    for (const selector of ['.gsb-clear', '.gsb-input']) {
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

  it('is one auto-growing textarea — wraps downward, no inner scroll or pills', () => {
    const field = cssBlock(css, '.gsb-input')
    expect(declaration(field, 'resize')).toBe('none')
    expect(declaration(field, 'overflow-y')).toBe('hidden')
    expect(declaration(field, 'field-sizing')).toBe('content')
    expect(declaration(field, 'max-height')).toBeNull()
    // The tokens are text now: no pill styles in this sheet.
    expect(css).not.toContain('.gsb-chip')
    expect(css).not.toContain('.gsb-tokens')
    expect(css).not.toMatch(/9999px/)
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
    expect(declaration(cssBlock(css, '.gsb-input'), 'font-family')).toBe('inherit')
  })
})
