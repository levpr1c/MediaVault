import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import LightboxPanel from '../components/LightboxPanel.vue'
import { tagChipWash } from '../shared/tagChipStyle'

/* ───── Mount helper ───── */
function mountPanel(props: Record<string, unknown> = {}): VueWrapper {
  return mount(LightboxPanel, {
    props: {
      file: { path: '/x.png', name: 'x.png', tags: 'file_tag' },
      ...props,
    },
    global: {
      stubs: { PhDownload: true },
    },
  })
}

/* ───── Color matchers (happy-dom: color → hex, background → rgba) ───── */
const COLOR_RE = (hex: string, rgb: string) => new RegExp(hex + '|' + rgb)

describe('LightboxPanel.vue tagsByCategory prop', () => {
  it('(a) with prop: groups render in prop order with prop colors, tags outside file.tags included', () => {
    const wrapper = mountPanel({
      tagsByCategory: {
        artist: ['artist:a'],
        copyright: ['series:z'],
        uncategorized: ['plain_nc'],
      },
      getCatListFn: () => [
        { name: 'artist', color: '#ff4444' },
        { name: 'copyright', color: '#4488ff' },
      ],
    })

    const headers = wrapper.findAll('.lb-section-header')
    expect(headers.map(h => h.text().trim())).toEqual(['artist', 'copyright'])
    expect(headers[0]!.attributes('style')).toMatch(COLOR_RE('ff4444', '255,\\s*68,\\s*68'))
    expect(headers[1]!.attributes('style')).toMatch(COLOR_RE('4488ff', '68,\\s*136,\\s*255'))

    const texts = wrapper.findAll('.tag-chip').map(c => c.text())
    expect(texts).toContain('artist:a')
    expect(texts).toContain('series:z')
    expect(texts).toContain('plain_nc')
    // file.tags entries are NOT rendered — the prop is the source of truth
    expect(texts).not.toContain('file_tag')

    wrapper.unmount()
  })

  it('(a2) chip color follows the group color (background rgba + text stroke)', () => {
    const wrapper = mountPanel({
      tagsByCategory: { artist: ['artist:a'] },
      getCatListFn: () => [{ name: 'artist', color: '#ff4444' }],
    })

    const chip = wrapper.findAll('.tag-chip').find(c => c.text() === 'artist:a')!
    const style = chip.attributes('style') || ''
    // 2026-11-09: an UNSELECTED chip is the muted pair from `shared/tagChipStyle`
    // — same hue, 55% of the chroma (`#d56e6e` for `#ff4444`) and 55% of the wash.
    // The selected state is the group colour itself; both are asserted in
    // `TagSelect.test.ts`, so this one now pins the rest state only.
    const REST = tagChipWash('#ff4444', false, 0.08)
    expect(style).toMatch(/d56e6e|213,\s*110,\s*110/)
    expect(style.replace(/\s+/g, '')).toContain(REST.background.replace(/\s+/g, ''))
    // -webkit-text-stroke не сериализуется happy-dom (vendor-prefixed CSSOM property)

    wrapper.unmount()
  })

  it('(b) without prop: legacy groupedTags from file.tags (regression)', () => {
    const wrapper = mountPanel({
      file: { path: '/x.png', name: 'x.png', tags: 'tag1,tag2' },
      getCatListFn: () => [{ name: 'general', color: '#cccccc' }],
      getTagCategoryNameFn: (t: string) => (t === 'tag1' ? 'general' : ''),
    })

    const headers = wrapper.findAll('.lb-section-header')
    expect(headers.map(h => h.text().trim())).toEqual(['general'])
    expect(headers[0]!.attributes('style')).toMatch(COLOR_RE('cccccc', '204,\\s*204,\\s*204'))

    const texts = wrapper.findAll('.tag-chip').map(c => c.text())
    expect(texts).toContain('tag1')
    expect(texts).toContain('tag2')
    // tag2 has no category → neutral noCat chip (no color in style)
    const tag2Chip = wrapper.findAll('.tag-chip').find(c => c.text() === 'tag2')!
    expect(tag2Chip.attributes('style') || '').not.toMatch(/color/i)

    wrapper.unmount()
  })

  it('(c) empty tagsByCategory {} falls back to file.tags grouping', () => {
    const wrapper = mountPanel({
      file: { path: '/x.png', name: 'x.png', tags: 'tag1' },
      tagsByCategory: {},
      getCatListFn: () => [{ name: 'general', color: '#cccccc' }],
      getTagCategoryNameFn: (t: string) => (t === 'tag1' ? 'general' : ''),
    })

    const texts = wrapper.findAll('.tag-chip').map(c => c.text())
    expect(texts).toContain('tag1')
    expect(wrapper.findAll('.lb-section-header').map(h => h.text().trim())).toEqual(['general'])

    wrapper.unmount()
  })

  it('(d) category missing from catList and fallback map → #888, no crash', () => {
    const wrapper = mountPanel({
      tagsByCategory: { xyz_custom: ['custom_tag'] },
      getCatListFn: () => [],
    })

    const header = wrapper.find('.lb-section-header')
    expect(header.exists()).toBe(true)
    expect(header.text().trim()).toBe('xyz_custom')
    expect(header.attributes('style')).toMatch(/888|136,\\s*136,\\s*136/)

    wrapper.unmount()
  })
})
