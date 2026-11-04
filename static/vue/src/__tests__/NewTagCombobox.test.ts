/**
 * Search v2 — the tag typeahead: debounce, request, pick, clear.
 *
 * Real timers, not fake ones: the component's `setTimeout` is the thing under
 * test, and `flushPromises()` itself settles on a timer, so faking both turns the
 * suite into a race. 250ms of real time per wait is a price worth paying for a
 * test that fails only when the debounce is wrong.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import TagCombobox from '../mediavault/views/new/components/TagCombobox.vue'
import type { TagStat } from '../mediavault/views/new/types'

const ROWS: TagStat[] = [
  { tag: 'reiko_kaneko', category: 'artist', count: 12 },
  { tag: 'reiko', category: 'general', count: 3 },
]

/** A little over the component's 250ms trailing edge. */
const PAST_DEBOUNCE = 300

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function mountField(searchTags: (query: string) => Promise<TagStat[]>, value: string | null = null): VueWrapper {
  return mount(TagCombobox, {
    props: { value, searchTags },
    global: { plugins: [i18n] },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('TagCombobox', () => {
  it('does not call /api/new/tags for every keystroke', async () => {
    const search = vi.fn().mockResolvedValue(ROWS)
    const wrapper = mountField(search)
    const input = wrapper.find('[data-testid="nw-tag-input"]')

    await input.setValue('rei')
    expect(search).not.toHaveBeenCalled()

    await input.setValue('reik')
    expect(search).not.toHaveBeenCalled()

    await wait(PAST_DEBOUNCE)
    await flushPromises()

    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('reik')
    wrapper.unmount()
  })

  it('trims the needle and asks for nothing when it is empty', async () => {
    const search = vi.fn().mockResolvedValue(ROWS)
    const wrapper = mountField(search)
    const input = wrapper.find('[data-testid="nw-tag-input"]')

    await input.setValue('   ')
    await wait(PAST_DEBOUNCE)
    await flushPromises()
    expect(search).not.toHaveBeenCalled()

    await input.setValue('  reiko  ')
    await wait(PAST_DEBOUNCE)
    await flushPromises()
    expect(search).toHaveBeenCalledWith('reiko')
    wrapper.unmount()
  })

  it('lists the matches with their LOCAL count, and picking emits the raw tag', async () => {
    const wrapper = mountField(vi.fn().mockResolvedValue(ROWS))
    await wrapper.find('[data-testid="nw-tag-input"]').setValue('reiko')
    await wait(PAST_DEBOUNCE)
    await flushPromises()

    const options = wrapper.findAll('[data-testid="nw-tag-option"]')
    expect(options).toHaveLength(2)
    expect(options[0].attributes('data-tag')).toBe('reiko_kaneko')
    expect(options[0].find('[data-testid="nw-tag-option-count"]').text()).toBe('12')

    await options[0].trigger('click')
    expect(wrapper.emitted('pick')).toEqual([['reiko_kaneko']])
    // The menu closes and the field holds the chosen tag — no second source of truth.
    expect(wrapper.find('[data-testid="nw-tag-menu"]').exists()).toBe(false)
    expect((wrapper.find('[data-testid="nw-tag-input"]').element as HTMLInputElement).value).toBe('reiko_kaneko')
    wrapper.unmount()
  })

  it('picks the first match on Enter, and arrows move the active option', async () => {
    const wrapper = mountField(vi.fn().mockResolvedValue(ROWS))
    const input = wrapper.find('[data-testid="nw-tag-input"]')
    await input.setValue('reiko')
    await wait(PAST_DEBOUNCE)
    await flushPromises()

    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(
      wrapper.findAll('[data-testid="nw-tag-option"]')[1].attributes('aria-selected'),
    ).toBe('true')

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('pick')).toEqual([['reiko']])
    wrapper.unmount()
  })

  it('Escape closes the menu without picking anything', async () => {
    const wrapper = mountField(vi.fn().mockResolvedValue(ROWS))
    const input = wrapper.find('[data-testid="nw-tag-input"]')
    await input.setValue('reiko')
    await wait(PAST_DEBOUNCE)
    await flushPromises()

    expect(wrapper.find('[data-testid="nw-tag-menu"]').exists()).toBe(true)
    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="nw-tag-menu"]').exists()).toBe(false)
    expect(wrapper.emitted('pick')).toBeUndefined()
    wrapper.unmount()
  })

  it('clears the field and reports `clear`, which is a different state from a tag', async () => {
    const wrapper = mountField(vi.fn().mockResolvedValue(ROWS), 'reiko_kaneko')
    await wrapper.find('[data-testid="nw-tag-clear"]').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
    expect((wrapper.find('[data-testid="nw-tag-input"]').element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })

  it('follows the parent: a tag chosen elsewhere lands in the field', async () => {
    const wrapper = mountField(vi.fn().mockResolvedValue(ROWS))
    await wrapper.setProps({ value: 'touhou' })
    expect((wrapper.find('[data-testid="nw-tag-input"]').element as HTMLInputElement).value).toBe('touhou')
    wrapper.unmount()
  })

  it('a dead typeahead degrades to “no matches”, not to a thrown render', async () => {
    const wrapper = mountField(vi.fn().mockRejectedValue(new Error('HTTP 500')))
    await wrapper.find('[data-testid="nw-tag-input"]').setValue('reiko')
    await wait(PAST_DEBOUNCE)
    await flushPromises()

    expect(wrapper.findAll('[data-testid="nw-tag-option"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="nw-tag-menu"]').text()).not.toBe('')
    wrapper.unmount()
  })
})
