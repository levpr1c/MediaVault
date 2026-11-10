/**
 * The feed strip's thumb: what it says, and what it refuses to say.
 *
 * Three things are pinned here because each is a claim the page makes out loud:
 *
 *   · the SOURCE badge, because a merged strip is otherwise unreadable (the owner's
 *     «на данбору вышло 10, на р34 9 и 8» only makes sense if each thumb says where
 *     it came from);
 *   · «уже у тебя», because the whole point of the page is what is NEW, and a
 *     downloaded post must be marked rather than hidden;
 *   · the SFW plate, because these are unclassified remote files: with the mode on
 *     the rating is `null` and the mask therefore fails CLOSED.
 *
 * happy-dom has no layout and no paint. "Plated" is asserted as the state that makes
 * the stylesheet match (`html[data-sfw]` + `data-sfw-mask`) plus the declaration in
 * the component's own sheet — the browser pass is what proves the pixels.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'

import i18n from '../i18n'
import FeedThumb from '../mediavault/views/new/components/FeedThumb.vue'
import { resetSfwForTests, setSfwEnabled } from '../shared/sfw'
import type { FeedPost } from '../mediavault/views/new/types'

const POST: FeedPost = {
  id: 4711,
  source: 'rule34',
  post_date: 1_793_055_204,
  thumb: 'https://img.rule34.xxx/4711.jpg',
  file_url: 'https://img.rule34.xxx/4711.full.jpg',
  page_url: 'https://rule34.xxx/index.php?page=post&s=view&id=4711',
  tags: ['reiko_kaneko', 'blue_eyes'],
  already_local: false,
  date_known: true,
}

function mountThumb(overrides: Partial<FeedPost> = {}) {
  return mount(FeedThumb, {
    props: { post: { ...POST, ...overrides } },
    global: { plugins: [i18n] },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setSfwEnabled(false)
})

afterEach(() => {
  resetSfwForTests()
})

describe('FeedThumb — what it says', () => {
  it('draws the preview and names its source', () => {
    const wrapper = mountThumb()
    expect(wrapper.get('img').attributes('src')).toBe(POST.thumb)
    expect(wrapper.get('[data-testid="nwf-thumb"]').attributes('data-source')).toBe('rule34')
    expect(wrapper.text()).toContain('rule34')
  })

  it('proxies a CDN that browsers cannot reach directly', () => {
    const wrapper = mountThumb({ thumb: 'https://cdn.donmai.us/xyz.jpg' })
    expect(wrapper.get('img').attributes('src')).toBe('/api/cdn?url=' + encodeURIComponent('https://cdn.donmai.us/xyz.jpg'))
  })

  it('marks an already-downloaded post, and does not hide it', () => {
    const wrapper = mountThumb({ already_local: true })
    expect(wrapper.find('[data-testid="nwf-thumb-local"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="nwf-thumb"]').attributes('data-local')).toBe('true')
    // Still on screen, still clickable: «скачанное не исчезает».
    expect(wrapper.find('img').exists()).toBe(true)
  })

  it('says nothing about ownership when the post is new', () => {
    const wrapper = mountThumb()
    expect(wrapper.find('[data-testid="nwf-thumb-local"]').exists()).toBe(false)
  })

  it('prints a date only when the source published one', () => {
    expect(mountThumb().get('[data-testid="nwf-thumb-date"]')).toBeTruthy()
    const undated = mountThumb({ date_known: false, post_date: null })
    expect(undated.find('[data-testid="nwf-thumb-date"]').exists()).toBe(false)
  })

  it('a missing thumb URL is a state, not a broken <img>', () => {
    const wrapper = mountThumb({ thumb: '' })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('[data-testid="nwf-thumb-broken"]').exists()).toBe(true)
  })

  it('swallows a preview that fails to load', async () => {
    const wrapper = mountThumb()
    await wrapper.get('img').trigger('error')
    expect(wrapper.find('[data-testid="nwf-thumb-broken"]').exists()).toBe(true)
  })

  it('opens on activation', async () => {
    const wrapper = mountThumb()
    await wrapper.get('[data-testid="nwf-thumb"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })
})

describe('FeedThumb — SFW', () => {
  it('is untouched while the mode is off', () => {
    const wrapper = mountThumb()
    expect(wrapper.get('[data-testid="nwf-thumb"]').attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.find('[data-testid="sfw-veil"]').exists()).toBe(false)
  })

  it('is PLATED while the mode is on, because a feed post has no rating', () => {
    setSfwEnabled(true)
    const wrapper = mountThumb()
    expect(wrapper.get('[data-testid="nwf-thumb"]').attributes('data-sfw-mask')).toBe('true')
    expect(wrapper.find('[data-testid="sfw-veil"]').exists()).toBe(true)
  })

  it('the first click lifts the plate and does NOT open the viewer', async () => {
    setSfwEnabled(true)
    const wrapper = mountThumb()
    await wrapper.get('[data-testid="nwf-thumb"]').trigger('click')
    expect(wrapper.emitted('open')).toBeUndefined()
    expect(wrapper.get('[data-testid="nwf-thumb"]').attributes('data-sfw-mask')).toBe('false')
  })

  it('the second click opens it', async () => {
    setSfwEnabled(true)
    const wrapper = mountThumb()
    await wrapper.get('[data-testid="nwf-thumb"]').trigger('click')
    await wrapper.get('[data-testid="nwf-thumb"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  it('the tags are never blurred — the sheet carries no chip rule at all', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'mediavault', 'views', 'new', 'components', 'FeedThumb.vue'),
      'utf8',
    )
    const style = source.slice(source.indexOf('<style scoped>'))
    // The mask is drawn on the PICTURE. A chip filter here would re-introduce the
    // defect the owner reported on 2026-11-10 («теги НЕ НАДО БЛЮРИТЬ»).
    expect(style).toMatch(/html\[data-sfw='true'\] \.nwf-thumb\[data-sfw-mask='true'\] \.nwf-thumb-img/)
    expect(style).not.toMatch(/nwf-thumb-tag|chip.*filter: blur/)
  })

  it('every transition it declares is gated by reduced motion', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'mediavault', 'views', 'new', 'components', 'FeedThumb.vue'),
      'utf8',
    )
    expect(source).toContain('@media (prefers-reduced-motion: reduce)')
  })
})
