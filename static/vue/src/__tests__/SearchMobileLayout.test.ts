/**
 * The phone search surface — the owner's three complaints of 2026-11-29, pinned.
 *
 * ── WHAT THIS FILE IS ALLOWED TO SAY ────────────────────────────────────────
 * happy-dom has no layout engine: no box, no wrap, no overflow. So geometry is
 * asserted on the STYLESHEET (source-read, the `galleryCss` idiom) and the
 * phone/desktop decision is asserted on the mounted tree (a `<details>`'s own
 * `open` attribute is state, not geometry). Anything about WHERE a control lands
 * at 390px comes from the browser pass recorded in the session report, never
 * from here — a green run of this file proves the rules exist, not that they fit.
 *
 * ── THE THREE PINS ──────────────────────────────────────────────────────────
 *  1. «мне не надо показывать сайдбар» — on a phone the filters panel is a
 *     `<details>` that starts CLOSED; on a desktop it is open and has no
 *     summary at all.
 *  2. The page searches the SITES, never the local vault — there is no Library
 *     pill in `STATIC_SOURCES` and no idle plate standing in for results.
 *     (`video` / `photo` are META tags; that mapping now belongs to the
 *     gallery, and `tests/test_search_meta_tags.py` pins it server-side.)
 *  3. The layout is one row of field + button, 44px targets, and a pager that
 *     shows a readout instead of seven numbers.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ContentSearch from '../mediavault/components/ContentSearch.vue'
import ContentSearchSourceBar from '../mediavault/components/ContentSearchSourceBar.vue'
import ContentSearchSearchBar from '../mediavault/components/ContentSearchSearchBar.vue'
import { STATIC_SOURCES } from '../mediavault/views/search/ContentSearchShared'
import { atRuleBody, cssBlock, declaration } from './galleryCss'

const COMPONENTS_DIR = join(import.meta.dirname, '..', 'mediavault', 'components')

function readComponent(name: string): string {
  try {
    return readFileSync(join(COMPONENTS_DIR, name), 'utf8')
  } catch {
    return ''
  }
}

const SOURCE_BAR = readComponent('ContentSearchSourceBar.vue')
const SEARCH_BAR = readComponent('ContentSearchSearchBar.vue')
const PAGINATION = readComponent('ContentSearchPagination.vue')

const PHONE = '@media (max-width: 599.98px)'

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. The sidebar: a disclosure, closed on a phone and open on a desktop
 * ═══════════════════════════════════════════════════════════════════════════ */

function sourceBarProps(overrides: Record<string, unknown> = {}) {
  const sourceState: Record<string, boolean> = {}
  for (const source of STATIC_SOURCES) sourceState[source.id] = source.checked
  return {
    staticSources: STATIC_SOURCES,
    sourceState,
    allChecked: STATIC_SOURCES.every((s) => s.checked),
    aiFilter: false,
    // Literal-типы обязательны: без `as const` они расширяются до `string`/`number`,
    // и `vue-tsc` ругается на `cardSize: string` против `CardSize`, `pageSize: number`
    // против объединения 30|60|90. Это тип-ошибка теста, а не компонента.
    cardSize: 's' as const,
    pageSize: 30 as const,
    samplesOpen: false,
    samplesLabel: 'Sample',
    samplesHint: 'Show the sample previews',
    ...overrides,
  }
}

function stubMatchMedia(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

describe('the filters panel is the sidebar, and a phone does not get one', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is OPEN on a desktop, with no summary to press', async () => {
    const wrapper = mount(ContentSearchSourceBar, { props: sourceBarProps() })
    await flushPromises()

    const details = wrapper.find('details.cs-filters')
    expect(details.exists()).toBe(true)
    expect((details.element as HTMLDetailsElement).open).toBe(true)
    // Desktop hides the summary outright: it is the page's chrome there, and a
    // disclosure triangle over a permanently-open panel is a dead control.
    expect(declaration(cssBlock(SOURCE_BAR, '.cs-filters-summary'), 'display')).toBe('none')

    wrapper.unmount()
  })

  it('is CLOSED on a phone, behind one 44px summary row', async () => {
    stubMatchMedia(true)
    const wrapper = mount(ContentSearchSourceBar, { props: sourceBarProps() })
    await flushPromises()

    const details = wrapper.find('details.cs-filters')
    expect((details.element as HTMLDetailsElement).open).toBe(false)
    expect(wrapper.find('[data-testid="cs-filters-summary"]').exists()).toBe(true)

    // The summary is a real target on a phone, and it says what is selected.
    const phoneRules = atRuleBody(SOURCE_BAR, PHONE)
    const summary = cssBlock(phoneRules, '.cs-filters-summary')
    expect(declaration(summary, 'display')).toBe('flex')
    expect(declaration(summary, 'min-height')).toBe('44px')
    const value = cssBlock(phoneRules, '.cs-filters-summary-value')
    expect(value).not.toBe('')

    wrapper.unmount()
  })

  it('a phone opens it on demand — the controls are not deleted, only folded', async () => {
    stubMatchMedia(true)
    const wrapper = mount(ContentSearchSourceBar, { props: sourceBarProps() })
    await flushPromises()

    const details = wrapper.find('details.cs-filters')
    await wrapper.find('[data-testid="cs-filters-summary"]').trigger('click')
    // happy-dom does not run the native toggle off a summary click, so the
    // state transition is driven the way the element does it.
    const el = details.element as HTMLDetailsElement
    el.open = true
    el.dispatchEvent(new Event('toggle'))
    await flushPromises()

    expect(el.open).toBe(true)
    expect(wrapper.findAll('.cs-source-pill').length).toBe(STATIC_SOURCES.length + 1)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. The phone layout: one row, 44px, no sideways overflow
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('the phone layout is one row of controls, not a wall of chips', () => {
  it('the field and the button share a row — the stacked full-width button is gone', () => {
    const phoneRules = atRuleBody(SEARCH_BAR, PHONE)

    expect(phoneRules).not.toBe('')
    // The defect was `flex-direction: column` under 768px, which put a
    // full-width Search button beneath a full-width field.
    expect(phoneRules).not.toContain('flex-direction: column')
    expect(cssBlock(SEARCH_BAR, '.cs-search-box')).toContain('display: flex')
  })

  it('the field is a real search input on a real form, 16px so a phone does not zoom', () => {
    const input = cssBlock(SEARCH_BAR, '.cs-input')

    expect(declaration(input, 'font-size')).toBe('max(16px, 1em)')
    expect(declaration(input, 'min-height')).toBe('40px')
    const phoneInput = cssBlock(atRuleBody(SEARCH_BAR, PHONE), '.cs-input')
    expect(declaration(phoneInput, 'min-height')).toBe('44px')
  })

  it('the primary action is a submit button with a 44px target', () => {
    const button = cssBlock(SEARCH_BAR, '.cs-search-btn')

    expect(declaration(button, 'min-height')).toBe('44px')
    expect(declaration(button, 'min-width')).toBe('44px')
    // The phone hides its LABEL visually, not semantically: clipped text keeps
    // the button's accessible name, `display: none` would not.
    const phoneLabel = cssBlock(atRuleBody(SEARCH_BAR, PHONE), '.cs-search-btn-label')
    expect(declaration(phoneLabel, 'clip-path')).toBe('inset(50%)')
  })

  it('every source pill and size button is a 44px target on a phone', () => {
    const phoneRules = atRuleBody(SOURCE_BAR, PHONE)

    expect(declaration(cssBlock(phoneRules, '.cs-source-pill'), 'min-height')).toBe('44px')
    expect(declaration(cssBlock(phoneRules, '.cs-page-size-btn'), 'min-height')).toBe('44px')
    expect(declaration(cssBlock(phoneRules, '.cs-samples-btn'), 'min-height')).toBe('44px')
    // Sources become ONE sideways line; a wrapped wall of ten pills is the
    // screenshot the owner sent.
    const pills = cssBlock(phoneRules, '.cs-pills')
    expect(declaration(pills, 'flex-wrap')).toBe('nowrap')
    expect(declaration(pills, 'overflow-x')).toBe('auto')
  })

  it('the sample action owns a line of its own on a phone', () => {
    const actions = cssBlock(atRuleBody(SOURCE_BAR, PHONE), '.cs-sources-actions')

    expect(declaration(actions, 'flex-direction')).toBe('column')
    expect(declaration(actions, 'align-items')).toBe('stretch')
  })

  it('the pager shows a readout instead of seven numbers plus a jump box', () => {
    const phoneRules = atRuleBody(PAGINATION, PHONE)

    expect(declaration(cssBlock(phoneRules, '.cs-page-numbers'), 'display')).toBe('none')
    expect(declaration(cssBlock(phoneRules, '.cs-page-jump'), 'display')).toBe('none')
    expect(cssBlock(phoneRules, '.cs-page-compact')).toContain('display: block')
    const prev = cssBlock(phoneRules, '.cs-page-prev-next')
    expect(declaration(prev, 'min-height')).toBe('44px')
    // Desktop keeps its number list: the readout is the phone's alone.
    expect(cssBlock(PAGINATION, '.cs-page-compact')).toContain('display: none')
  })

  it('nothing in the three files reads the viewport width in JS', () => {
    for (const source of [SOURCE_BAR, SEARCH_BAR, PAGINATION]) {
      expect(source).not.toContain('innerWidth')
    }
    expect(SOURCE_BAR).toContain('(max-width: 599.98px)')
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. The search itself: one request per gesture, sites only
 * ═══════════════════════════════════════════════════════════════════════════ */

interface FetchRecorder {
  calls: string[]
}

function stubApi(): FetchRecorder {
  const recorder: FetchRecorder = { calls: [] }
  const fn = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    recorder.calls.push(u)
    if (u.includes('/api/settings')) return Promise.resolve({ ok: true, json: async () => ({}) })
    if (u.includes('/api/tags/autocomplete')) return Promise.resolve({ ok: true, json: async () => [] })
    return Promise.resolve({ ok: true, json: async () => ({ results: {}, total: 0, cat_colors: {} }) })
  })
  vi.stubGlobal('fetch', fn)
  return recorder
}

function mountSearch(): VueWrapper {
  return mount(ContentSearch, { attachTo: document.body, global: { stubs: { teleport: true } } })
}

describe('the search asks the sites, and only the sites', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn(), close: vi.fn() }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('the button searches exactly ONCE (the form must not submit on top of it)', async () => {
    const recorder = stubApi()
    const wrapper = mountSearch()
    await flushPromises()

    await wrapper.find('.cs-input').setValue('video')
    await wrapper.find('.cs-search-btn').trigger('click')
    await flushPromises()

    expect(recorder.calls.filter((u) => u.includes('/api/content-mgmt/search?')).length).toBe(1)

    wrapper.unmount()
  })

  it('Enter searches exactly once too, and never during IME composition', async () => {
    const recorder = stubApi()
    const wrapper = mountSearch()
    await flushPromises()

    const input = wrapper.find('.cs-input')
    await input.setValue('photo')

    // A confirming Enter of an IME candidate: `isComposing` is true for it.
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    await flushPromises()
    expect(recorder.calls.filter((u) => u.includes('/api/content-mgmt/search?')).length).toBe(0)

    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(recorder.calls.filter((u) => u.includes('/api/content-mgmt/search?')).length).toBe(1)

    wrapper.unmount()
  })
})

describe('the search field is a labelled search control', () => {
  it('is type=search, named, labelled, and asks the keyboard for "search"', () => {
    const wrapper = mount(ContentSearchSearchBar, { props: { searchInput: '' } })
    const input = wrapper.find('input.cs-input')

    expect(input.attributes('type')).toBe('search')
    expect(input.attributes('name')).toBe('q')
    expect(input.attributes('enterkeyhint')).toBe('search')
    expect(input.attributes('autocorrect')).toBe('off')
    expect(input.attributes('spellcheck')).toBe('false')
    expect(wrapper.find(`label[for="${input.attributes('id')}"]`).exists()).toBe(true)
    // A search landmark, and a form so Enter has one native path.
    expect(wrapper.find('form[role="search"]').exists()).toBe(true)
    expect(wrapper.find('button[type="submit"]').exists()).toBe(true)

    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 4. AI Filter — a real checkbox styled as an app switch
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('AI Filter switch', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps checkbox semantics, label, title and emits ai-filter on change', async () => {
    const wrapper = mount(ContentSearchSourceBar, { props: sourceBarProps() })
    await flushPromises()

    const label = wrapper.find('label.cs-ai-toggle')
    expect(label.exists()).toBe(true)
    expect(label.attributes('title')).toContain('Exclude AI')

    const input = label.find('input.cs-ai-toggle-input')
    expect(input.exists()).toBe(true)
    expect(input.attributes('type')).toBe('checkbox')
    expect(input.attributes('role')).toBe('switch')
    expect(input.attributes('data-testid')).toBe('cs-ai-toggle')
    expect(label.text()).toContain('AI Filter')
    expect(label.find('.cs-ai-toggle-track').exists()).toBe(true)
    expect(label.find('.cs-ai-toggle-thumb').exists()).toBe(true)

    await input.setValue(true)
    expect(wrapper.emitted('ai-filter')?.at(-1)).toEqual([true])
    await input.setValue(false)
    expect(wrapper.emitted('ai-filter')?.at(-1)).toEqual([false])

    wrapper.unmount()
  })

  it('styles the switch with tokens, focus-visible, 44px phone row and a reduced-motion gate', () => {
    const toggle = cssBlock(SOURCE_BAR, '.cs-ai-toggle')
    expect(declaration(toggle, 'min-height')).toBe('34px')

    const input = cssBlock(SOURCE_BAR, '.cs-ai-toggle-input')
    // visually hidden, not display:none — stays focusable/announced
    expect(declaration(input, 'display')).toBeNull()
    expect(declaration(input, 'opacity')).toBe('0')

    const track = cssBlock(SOURCE_BAR, '.cs-ai-toggle-track')
    expect(declaration(track, 'width')).toBe('40px')
    expect(declaration(track, 'border-radius')).toBe('999px')
    expect(track).toContain('var(--ob-rule, var(--border')

    const thumb = cssBlock(SOURCE_BAR, '.cs-ai-toggle-thumb')
    expect(thumb).toContain('border-radius: 50%')

    expect(SOURCE_BAR).toContain('.cs-ai-toggle-input:focus-visible + .cs-ai-toggle-track')
    expect(SOURCE_BAR).not.toContain('transition: all')

    // Obsidian layer restyles the same selectors
    expect(readFileSync(join(COMPONENTS_DIR, '..', 'views', 'search', 'search-obsidian.css'), 'utf8'))
      .toContain(".cs-ai-toggle-input:focus-visible + .cs-ai-toggle-track")

    const gated = atRuleBody(SOURCE_BAR, '@media (prefers-reduced-motion: reduce)')
    expect(gated).toContain('.cs-ai-toggle-track')
    expect(gated).toContain('.cs-ai-toggle-thumb')
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 5. Source bar layout — a calm two-row grid with equal-height controls
 * ═══════════════════════════════════════════════════════════════════════════ */

describe('SourceBar layout', () => {
  it('is a two-row grid: sources + Samples action, then options behind a hairline', () => {
    const sources = cssBlock(SOURCE_BAR, '.cs-sources')
    expect(declaration(sources, 'display')).toBe('grid')
    expect(sources).toContain('"pills action"')
    expect(sources).toContain('"options options"')

    const options = cssBlock(SOURCE_BAR, '.cs-sources-options')
    expect(declaration(options, 'display')).toBe('flex')
    expect(declaration(options, 'border-top')).toContain('1px solid')

    // the divider between size clusters lives on the cluster, not a free span
    const pageSize = cssBlock(SOURCE_BAR, '.cs-sizes .cs-top-page-size')
    expect(declaration(pageSize, 'border-left')).toContain('1px solid')
    expect(SOURCE_BAR).not.toContain('cs-sources-sep')

    // phone stacks in reading order: sources, options, action
    const phone = atRuleBody(SOURCE_BAR, PHONE)
    expect(cssBlock(phone, '.cs-sources')).toContain('"pills"')
    expect(cssBlock(phone, '.cs-sources')).toContain('"action"')
    expect(cssBlock(phone, '.cs-sources-options')).toContain('flex-direction: column')
  })

  it('uses one 34px control height across pills, sizes, switch and Samples action', () => {
    expect(declaration(cssBlock(SOURCE_BAR, '.cs-source-pill'), 'min-height')).toBe('34px')
    expect(declaration(cssBlock(SOURCE_BAR, '.cs-page-size-btn'), 'min-height')).toBe('34px')
    expect(declaration(cssBlock(SOURCE_BAR, '.cs-ai-toggle'), 'min-height')).toBe('34px')
    expect(declaration(cssBlock(SOURCE_BAR, '.cs-samples-btn'), 'min-height')).toBe('34px')
    // phone bumps every target to 44px
    const phone = atRuleBody(SOURCE_BAR, PHONE)
    expect(declaration(cssBlock(phone, '.cs-source-pill'), 'min-height')).toBe('44px')
    expect(declaration(cssBlock(phone, '.cs-ai-toggle'), 'min-height')).toBe('44px')
    expect(declaration(cssBlock(phone, '.cs-page-size-btn'), 'min-height')).toBe('44px')
    expect(declaration(cssBlock(phone, '.cs-samples-btn'), 'min-height')).toBe('44px')
  })
})
