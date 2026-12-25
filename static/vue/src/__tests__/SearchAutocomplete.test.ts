/**
 * Search autocomplete dropdown — Obsidian redesign contract.
 *
 * The old dropdown capped at 240px (clipping the 20 items the endpoint
 * returns), had cramped rows and no listbox semantics. These tests pin the new
 * behaviour: all returned items are rendered in a scrollable 320px list,
 * aligned under the field, full tag text with a `title`, keyboard navigation
 * still works, and the Obsidian layer styles it with tokens and focus-visible.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import ContentSearchSearchBar from '../mediavault/components/ContentSearchSearchBar.vue'
import { cssBlock, declaration } from './galleryCss'

const SEARCH_BAR_SRC = readFileSync(
  join(process.cwd(), 'src/mediavault/components/ContentSearchSearchBar.vue'),
  'utf8',
)
const SEARCH_CSS = readFileSync(
  join(process.cwd(), 'src/mediavault/views/search/search-obsidian.css'),
  'utf8',
)

const TAGS = Array.from({ length: 20 }, (_, i) => `tag_${String(i).padStart(2, '0')}_long_name`)

function json(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data }
}

async function mountWithSuggestions(tags: string[] = TAGS): Promise<{ wrapper: VueWrapper; calls: string[] }> {
  const calls: string[] = []
  const fetchMock = vi.fn((url: string | URL | Request) => {
    const u = String(url)
    calls.push(u)
    if (u.startsWith('/api/tags/autocomplete')) return Promise.resolve(json(tags))
    return Promise.resolve(json({}, 404))
  })
  vi.stubGlobal('fetch', fetchMock)

  const wrapper = mount(ContentSearchSearchBar, { props: { searchInput: 'tag' } })
  // Focus triggers the immediate (undebounced) fetch path; no fake timers needed.
  await wrapper.find('input.cs-input').trigger('focus')
  await flushPromises()
  return { wrapper, calls }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ContentSearchSearchBar autocomplete dropdown', () => {
  it('renders every returned item in a listbox aligned under the input', async () => {
    const { wrapper, calls } = await mountWithSuggestions()
    expect(calls.some(u => u.startsWith('/api/tags/autocomplete?q=tag'))).toBe(true)

    const list = wrapper.find('.cs-autocomplete')
    expect(list.exists()).toBe(true)
    expect(list.attributes('role')).toBe('listbox')
    expect(list.attributes('id')).toBe('cs-autocomplete-list')

    const items = wrapper.findAll('.cs-autocomplete-item')
    expect(items).toHaveLength(20)
    expect(items[0]!.text()).toBe(TAGS[0])
    expect(items[19]!.text()).toBe(TAGS[19])
    for (const item of items) {
      expect(item.attributes('role')).toBe('option')
      expect(item.attributes('title')).toBe(item.text())
      expect(item.find('.cs-autocomplete-text').text()).toBe(item.text())
    }

    const input = wrapper.find('input.cs-input')
    expect(input.attributes('role')).toBe('combobox')
    expect(input.attributes('aria-expanded')).toBe('true')
    expect(input.attributes('aria-controls')).toBe('cs-autocomplete-list')

    wrapper.unmount()
  })

  it('moves the active highlight with ArrowDown/ArrowUp and selects with Enter', async () => {
    const { wrapper } = await mountWithSuggestions()
    const input = wrapper.find('input.cs-input')

    await input.trigger('keydown', { key: 'ArrowDown' })
    let items = wrapper.findAll('.cs-autocomplete-item')
    expect(items[0]!.classes()).toContain('cs-autocomplete-highlight')
    expect(items[0]!.attributes('aria-selected')).toBe('true')
    expect(input.attributes('aria-activedescendant')).toBe('cs-autocomplete-opt-0')

    await input.trigger('keydown', { key: 'ArrowDown' })
    items = wrapper.findAll('.cs-autocomplete-item')
    expect(items[1]!.classes()).toContain('cs-autocomplete-highlight')
    expect(items[0]!.attributes('aria-selected')).toBe('false')

    await input.trigger('keydown', { key: 'ArrowUp' })
    items = wrapper.findAll('.cs-autocomplete-item')
    expect(items[0]!.classes()).toContain('cs-autocomplete-highlight')

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:searchInput')?.at(-1)).toEqual([TAGS[0]])
    expect(wrapper.emitted('search')?.at(-1)).toEqual([TAGS[0]])
    expect(wrapper.find('.cs-autocomplete').exists()).toBe(false)

    wrapper.unmount()
  })

  it('closes on Escape and on a mousedown pick', async () => {
    const { wrapper } = await mountWithSuggestions(['alpha_one', 'beta_two'])
    const input = wrapper.find('input.cs-input')

    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.cs-autocomplete').exists()).toBe(false)

    await input.trigger('focus')
    await flushPromises()
    await wrapper.findAll('.cs-autocomplete-item')[1]!.trigger('mousedown')
    expect(wrapper.emitted('search')?.at(-1)).toEqual(['beta_two'])
    expect(wrapper.find('.cs-autocomplete').exists()).toBe(false)

    wrapper.unmount()
  })

  it('declares an aligned, scrollable 320px list with ellipsis and focus-visible', () => {
    const list = cssBlock(SEARCH_BAR_SRC, '.cs-autocomplete')
    expect(declaration(list, 'position')).toBe('absolute')
    expect(declaration(list, 'left')).toBe('0')
    expect(declaration(list, 'right')).toBe('auto')
    // Compact content-sized panel, not a full-width empty sheet; never clips.
    expect(declaration(list, 'width')).toBe('max-content')
    expect(declaration(list, 'max-width')).toBe('100%')
    expect(declaration(list, 'max-height')).toBe('320px')
    expect(declaration(list, 'overflow-y')).toBe('auto')
    expect(declaration(list, 'overflow-x')).toBe('hidden')

    const item = cssBlock(SEARCH_BAR_SRC, '.cs-autocomplete-item')
    expect(declaration(item, 'min-height')).toBe('36px')
    expect(declaration(item, 'padding')).toBe('8px 12px')

    const text = cssBlock(SEARCH_BAR_SRC, '.cs-autocomplete-text')
    expect(declaration(text, 'white-space')).toBe('normal')
    expect(text).toContain('overflow-wrap: anywhere')

    const focus = cssBlock(SEARCH_BAR_SRC, '.cs-autocomplete-item:focus-visible')
    expect(focus).not.toBe('')

    // Obsidian layer: tokenized surfaces and an active highlight
    expect(SEARCH_CSS).toContain("html[data-gv-theme='obsidian'] .cs-autocomplete")
    expect(SEARCH_CSS).toContain("html[data-gv-theme='obsidian'] .cs-autocomplete-highlight")
    expect(SEARCH_CSS).toContain('var(--ob-raise)')
  })
})


describe('Search autocomplete — clipping diagnosis', () => {
  it('the search container never clips the absolute dropdown (overflow visible)', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/mediavault/components/ContentSearch.vue'),
      'utf8',
    )
    const container = cssBlock(src, '.cs-container')
    // Previously `overflow-y: auto` on this content-height box clipped the
    // dropdown until result cards made it tall. `.mv-main` is the scroller.
    expect(declaration(container, 'overflow')).toBe('visible')
    expect(container).not.toContain('overflow-y: auto')
  })
})
