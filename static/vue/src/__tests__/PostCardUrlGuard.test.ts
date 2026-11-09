/**
 * PostCard link guard (I3).
 *
 * `post.url` comes from a remote booru JSON feed and Vue does not sanitise
 * `href`. A `javascript:` value must never reach the anchor: it would execute
 * on this origin when the card is clicked. Only absolute http(s) URLs pass.
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'

import i18n from '../i18n'
import PostCard from '../mediavault/views/new/components/PostCard.vue'
import type { NewPost } from '../mediavault/views/new/types'

const BASE: NewPost = {
  source: 'rule34',
  id: 1,
  url: 'https://rule34.xxx/index.php?p=post&id=1',
  preview_url: 'https://img.rule34.xxx/1.jpg',
  file_url: 'https://img.rule34.xxx/1.png',
  tags: ['solo'],
  score: 3,
  created_at: 1_761_955_200,
  width: 1200,
  height: 900,
  is_ai: false,
}

function mountCard(url: string) {
  return mount(PostCard, {
    props: { post: { ...BASE, url } },
    global: { plugins: [i18n] },
  })
}

describe('PostCard href guard', () => {
  it('keeps a normal http(s) post URL', () => {
    const wrapper = mountCard('https://danbooru.donmai.us/posts/42')
    // The card itself opens the lightbox now; the post page lives in the foot's
    // dedicated anchor, which is the href this guard is about.
    expect(wrapper.get('[data-testid="nw-card-source-link"]').attributes('href')).toBe(
      'https://danbooru.donmai.us/posts/42',
    )
  })

  it('renders a javascript: URL as an inert #', () => {
    const wrapper = mountCard('javascript:alert(document.cookie)')
    expect(wrapper.get('[data-testid="nw-card-source-link"]').attributes('href')).toBe('#')
  })

  it('renders a data: URL as an inert #', () => {
    const wrapper = mountCard('data:text/html,<script>alert(1)</script>')
    expect(wrapper.get('[data-testid="nw-card-source-link"]').attributes('href')).toBe('#')
  })

  it('renders an empty URL as an inert #', () => {
    const wrapper = mountCard('')
    expect(wrapper.get('[data-testid="nw-card-source-link"]').attributes('href')).toBe('#')
  })
})
