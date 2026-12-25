/**
 * Tag panel ORDER — one contract for every surface.
 *
 * The owner's report: content-mgmt's comic viewer lists ARTIST / CHARACTER /
 * COPYRIGHT / GENERAL / META, while the mediavault search lightbox listed
 * GENERAL first for the same file. Cause: that panel iterated
 * `for (const cat in tagsByCategory)`, so the order was whatever the source
 * payload happened to build; the search payload puts GENERAL first.
 *
 * These tests pin the ORDER, not the grouping: they feed a deliberately
 * hostile insertion order and assert the rendered sequence.
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'

import LightboxPanel from '../components/LightboxPanel.vue'
import { CATEGORY_ORDER, compareCategories, sortCategoryNames } from '../shared/tagOrder'

/** The grouped-tags branch only runs when a file is present. */
function mountWith(tagsByCategory: Record<string, string[]>): ReturnType<typeof mount> {
  return mount(LightboxPanel, {
    props: {
      file: { path: 'x.jpg', name: 'x.jpg', tags: '' } as never,
      tagsByCategory,
      getCatListFn: () => [],
    },
    global: {
      stubs: { PhDownload: true },
    },
  })
}

/** Rendered category headers, in DOM order. */
function renderedOrder(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.lb-section-header').map((el) => el.text().trim())
}

describe('tag category order', () => {
  it('sorts the canonical categories most-specific-first', () => {
    expect(sortCategoryNames(['general', 'meta', 'copyright', 'character', 'artist'])).toEqual([
      'copyright',
      'character',
      'artist',
      'general',
      'meta',
    ])
  })

  it('ranks unknown categories after every known one, alphabetically', () => {
    expect(sortCategoryNames(['zeta', 'general', 'alpha', 'artist'])).toEqual([
      'artist',
      'general',
      'alpha',
      'zeta',
    ])
    expect(compareCategories('zzz', 'general')).toBeGreaterThan(0)
  })

  it('keeps CATEGORY_ORDER stable (content-mgmt parity)', () => {
    expect([...CATEGORY_ORDER].slice(0, 5)).toEqual([
      'copyright',
      'character',
      'artist',
      'general',
      'meta',
    ])
  })

  it('renders copyright/character/artist/general/meta regardless of payload order', () => {
    const wrapper = mountWith({
      general: ['1girl', 'solo'],
      meta: ['2026'],
      copyright: ['heltaker'],
      character: ['modeus_(heltaker)'],
      artist: ['orange_thejuice'],
    })
    expect(renderedOrder(wrapper)).toEqual(['copyright', 'character', 'artist', 'general', 'meta'])
  })

  it('ignores an empty category instead of leaving a blank header', () => {
    const wrapper = mountWith({ general: ['1girl'], artist: [], meta: ['2026'] })
    expect(renderedOrder(wrapper)).toEqual(['general', 'meta'])
  })
})
