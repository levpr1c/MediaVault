import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LightboxPanel from '../components/LightboxPanel.vue'
import { tagChipWash } from '../shared/tagChipStyle'
import { setSelection } from '../shared/tagSelect'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cssBlock, declaration, stripSfcComments } from './galleryCss'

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
    expect(headers.map(h => h.text().trim())).toEqual(['copyright', 'artist'])
    expect(headers[0]!.attributes('style')).toMatch(COLOR_RE('4488ff', '68,\\s*136,\\s*255'))
    expect(headers[1]!.attributes('style')).toMatch(COLOR_RE('ff4444', '255,\\s*68,\\s*68'))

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
    // tag2 has no category → the NEUTRAL chip, not an unpainted one. Until
    // 2026-11-10 this assertion was the opposite (`no color in style`), and the
    // miss is what the owner saw: `.tag-chip` declares no `color`/`background`,
    // so an unstyled chip wore the UA button face — «белый бейдж, чёрный текст».
    const tag2Chip = wrapper.findAll('.tag-chip').find(c => c.text() === 'tag2')!
    expect(tag2Chip.attributes('style')).toMatch(/color/i)
    expect(tag2Chip.attributes('style')).toContain(
      tagChipWash('#888888', false, 0.08).color,
    )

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

/* ───── The aspect-ratio AUTO tag is META, never a content tag ─────
 *
 * Owner, 2026-11-10: «тег соотношений сторон не ставится как мета». The panel
 * listed `2979:4096` in the uncategorised bucket, right under the META group,
 * with a chip that could be marked and searched like any other tag. The server
 * has always called that token META — `config.ASPECT_RATIO_TAG_RE`
 * (`^(?:ratio:)?\d+:\d+$`) behind `config.is_meta_tag()`, the SQL twin
 * `media_helpers._TAG_SURVIVES_SQL`, the row reader
 * `database._has_non_meta_tags` — so the panel was the odd surface out. It is
 * now dropped on BOTH grouping paths, from every bucket, because 5 rows on the
 * live DB had filed one into a content category (one of them `general`).
 */
describe('LightboxPanel.vue · the aspect-ratio tag is meta', () => {
  it('the payload path drops W:H and the legacy ratio:W:H from every bucket', () => {
    const wrapper = mountPanel({
      tagsByCategory: {
        meta: ['photo'],
        // the wrongly-filed row: an aspect tag inside a CONTENT bucket
        general: ['real_tag', '2979:4096'],
        uncategorized: ['16:9', 'ratio:3:4', 'plain_nc'],
      },
      getCatListFn: () => [
        { name: 'meta', color: '#888888' },
        { name: 'general', color: '#cccccc' },
      ],
    })

    const texts = wrapper.findAll('.tag-chip').map(c => c.text())
    expect(texts).toContain('real_tag')
    expect(texts).toContain('photo')
    expect(texts).toContain('plain_nc')
    for (const aspect of ['2979:4096', '16:9', 'ratio:3:4']) {
      expect(texts, `${aspect} is still rendered as a content tag`).not.toContain(aspect)
    }
    // The buckets that still have tags keep their headers; nothing is emptied away
    // as a side effect of the filter.
    expect(wrapper.findAll('.lb-section-header').map(h => h.text().trim())).toEqual(['general', 'meta'])

    wrapper.unmount()
  })

  it('a bucket that held ONLY the aspect tag renders no header at all', () => {
    const wrapper = mountPanel({
      tagsByCategory: { general: ['2048:1024'], meta: ['photo'] },
      getCatListFn: () => [
        { name: 'general', color: '#cccccc' },
        { name: 'meta', color: '#888888' },
      ],
    })

    expect(wrapper.findAll('.lb-section-header').map(h => h.text().trim())).toEqual(['meta'])
    expect(wrapper.findAll('.tag-chip').map(c => c.text())).toEqual(['photo'])

    wrapper.unmount()
  })

  it('the file.tags path drops it too, and leaves the meta tokens alone', () => {
    // `photo`/`video`/`sound`/`animated`/`gif` are NOT aspect tags: they stay
    // listed, they are the only hint in here that a tile is a video or a gif.
    const wrapper = mountPanel({
      file: { path: '/x.png', name: 'x.png', tags: 'photo,video,2979:4096,ratio:2:3,tag1' },
      getCatListFn: () => [{ name: 'general', color: '#cccccc' }],
      getTagCategoryNameFn: (t: string) => (t === 'tag1' ? 'general' : ''),
    })

    const texts = wrapper.findAll('.tag-chip').map(c => c.text())
    expect(texts).toEqual(expect.arrayContaining(['photo', 'video', 'tag1']))
    expect(texts).not.toContain('2979:4096')
    expect(texts).not.toContain('ratio:2:3')

    wrapper.unmount()
  })
})

/* ───── Every chip is painted; none may fall back to the UA button face ─────
 *
 * Owner, 2026-11-10: «белый бейдж, чёрный текст». `chipPaint()` returned
 * `undefined` for a tag with no category colour, and `.tag-chip` declares no
 * `color`/`background` of its own — so such a chip was a bare `<button>`:
 * `background: ButtonFace`, `color: ButtonText`, i.e. white badge with black
 * text in the light scheme. `chipPaint` now never returns `undefined`: an
 * unresolved tag is pushed through the SAME `tagChipWash` recipe with the
 * neutral `#888888`, so rest/selected, the desaturation and the 4.5:1 floor all
 * apply to it exactly as they do to a categorised tag.
 */
describe('LightboxPanel.vue · no chip is ever left unpainted', () => {
  it('a tag with no category colour gets the neutral chip, not the UA face', () => {
    const wrapper = mountPanel({
      tagsByCategory: { uncategorized: ['lonely_tag'] },
      getCatListFn: () => [],
    })

    const chip = wrapper.findAll('.tag-chip').find(c => c.text() === 'lonely_tag')!
    const style = (chip.attributes('style') || '').replace(/\s+/g, '')
    const expected = tagChipWash('#888888', false, 0.08)
    expect(style, 'the chip has no inline paint at all').not.toBe('')
    expect(style).toContain(expected.color.replace(/\s+/g, ''))
    expect(style).toContain(expected.background.replace(/\s+/g, ''))
    // …and the fallback is the SAME colour `tagChipStyle` degrades to on an
    // unreadable hex, reached through the public helper rather than a literal.
    expect(tagChipWash('#888888', false, 0.08)).toEqual(tagChipWash('not-a-colour', false, 0.08))

    wrapper.unmount()
  })

  it('every chip carries an ink and a wash — including the grouped ones', () => {
    const wrapper = mountPanel({
      tagsByCategory: { artist: ['artist:a'], uncategorized: ['no_cat'] },
      getCatListFn: () => [{ name: 'artist', color: '#ff4444' }],
    })

    for (const chip of wrapper.findAll('.tag-chip')) {
      const style = (chip.attributes('style') || '').replace(/\s+/g, '')
      expect(style, `unpainted chip: ${chip.text()}`).toMatch(/(^|;)color:/)
      expect(style, `no wash: ${chip.text()}`).toMatch(/background:/)
    }

    wrapper.unmount()
  })

  it('the chip CSS declares its own background and ink, and the panel ground is read', () => {
    // Source contract: happy-dom does not inject the SFC <style>.
    const sfc = readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8')
    const css = stripSfcComments(sfc)
    const chip = cssBlock(css, '.tag-chip')
    expect(declaration(chip, 'background')).toBe('transparent')
    expect(declaration(chip, 'color')).toBe('inherit')
    // The ground is READ off the panel, not assumed: `<html data-theme>` answers a
    // different question (the panel keeps its dark glass in both themes).
    expect(sfc).toContain("getComputedStyle(el).backgroundColor")
    expect(sfc).not.toContain("documentElement.dataset.theme")
  })

  it('the neutral is named once, in code', () => {
    const sfc = readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8')
    // Comments quote the colour, so count in the comment-stripped source.
    const matches = stripSfcComments(sfc).match(/#888888/gi) ?? []
    // ONE: `CHIP_NEUTRAL`. The colour itself lives in `shared/tagChipStyle.ts`
    // (private `NEUTRAL`, not exported), so this module names it once and every
    // chip paint goes through `tagChipWash` from there.
    expect(matches).toHaveLength(1)
  })
})

/* ───── The type-ahead's match state, and the bar's plate (2026-11-22) ─────
 *
 * Owner: matching tags must LIGHT UP while a word is being spelled over the
 * photo («у меня выделится тег Наруто, который тут есть»), and the bar under the
 * tag list must stop letting chips show through it («серч просто плавает над
 * тегами … на некую подложку положить эту кнопку»).
 */
describe('LightboxPanel.vue · type-ahead matching', () => {
  it('marks every substring match, best-first, and scrolls the best into view', async () => {
    const scrolled: Element[] = []
    ;(Element.prototype as unknown as { scrollIntoView: (arg: unknown) => void }).scrollIntoView =
      function (this: Element) { scrolled.push(this) }

    const wrapper = mountPanel({
      tagsByCategory: {
        character: ['naruto', 'narutomaki', 'sakura'],
        copyright: ['naruto_shippuden'],
      },
    })
    // The buffer GROWS from empty in the real viewer, which is what fires the
    // scroll-into-view watcher; setting it at mount time would not.
    await wrapper.setProps({ typeQuery: 'NARU' })
    await nextTick()

    const matches = wrapper.findAll('.tag-chip.match')
    // Case-insensitive substring, over EVERY category, in the panel's own order
    // (copyright before character — `shared/tagOrder.ts`), and `sakura` is not one.
    expect(matches.map((c) => c.text())).toEqual(['naruto_shippuden', 'naruto', 'narutomaki'])
    // Exactly one chip is the best match: the first in the panel's own order.
    const best = wrapper.findAll('.tag-chip.match--best')
    expect(best).toHaveLength(1)
    expect(best[0]!.text()).toBe('naruto_shippuden')
    // …and it was brought into view without moving the list to the top.
    expect(scrolled.map((el) => (el as HTMLElement).dataset.tag)).toEqual(['naruto_shippuden'])

    wrapper.unmount()
  })

  it('no query, no matches — and the state never touches `selected`', async () => {
    const wrapper = mountPanel({ tagsByCategory: { character: ['naruto'] }, typeQuery: '' })
    await nextTick()
    expect(wrapper.findAll('.tag-chip.match')).toHaveLength(0)
    // A match is NOT a mark: `aria-pressed` stays false until Enter or a click.
    expect(wrapper.get('.tag-chip').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })

  it('the match ring is a THIRD state, distinct from selected', () => {
    const sfc = readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8')
    const css = stripSfcComments(sfc)
    const match = cssBlock(css, '.tag-chip.match')
    expect(match).not.toBe('')
    // Dashed for "also matches", solid for "this is what Enter takes".
    expect(declaration(match, 'outline')).toContain('dashed')
    expect(declaration(cssBlock(css, '.tag-chip.match--best'), 'outline')).toContain('solid')
    // The best-match wash is a background IMAGE: the chip's colour is written
    // inline by `chipPaint`, and an inline `background` would win.
    expect(declaration(cssBlock(css, '.tag-chip.match--best'), 'background-image')).toContain('linear-gradient')
  })
})

describe('LightboxPanel.vue · the action bar sits on an opaque plate', () => {
  it('is opaque, full-bleed, flush to the bottom, and separated by a rule', () => {
    const sfc = readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8')
    const bar = cssBlock(stripSfcComments(sfc), '.lb-tagsel')
    // The defect: `background: inherit` over translucent panel glass.
    expect(declaration(bar, 'background')).toBe('var(--surface, #1e1e1e)')
    expect(declaration(bar, 'background')).not.toBe('inherit')
    expect(declaration(bar, 'position')).toBe('sticky')
    expect(declaration(bar, 'bottom')).toBe('-16px')
    expect(declaration(bar, 'border-top')).toContain('1px solid')
    // Full width and flush: cancels the panel's 16px padding on both axes that
    // matter, and keeps `margin-top: auto` so a short list still pins it low.
    expect(declaration(bar, 'margin')).toBe('auto -16px -16px')
    expect(declaration(bar, 'padding')).toBe('12px 16px')
    // The ladder (4/8/12/16/20/24), not an off-ladder 10px or 14px.
    expect(declaration(bar, 'gap')).toBe('8px')
  })

  it('never lets a label wrap — the bar has rows for that', () => {
    const sfc = readFileSync(join(process.cwd(), 'src', 'components', 'LightboxPanel.vue'), 'utf8')
    const btn = cssBlock(stripSfcComments(sfc), '.lb-tagsel__btn')
    expect(declaration(btn, 'white-space')).toBe('nowrap')
  })
})


describe('LightboxPanel.vue · Obsidian selected tag plate', () => {
  it('uses the solid white/silver accent plate instead of the category hue or outline', async () => {
    ;(document.documentElement.dataset as Record<string, string>).gvTheme = 'obsidian'
    setSelection([])
    const wrapper = mountPanel({
      tagsByCategory: { artist: ['artist:a'] },
      getCatListFn: () => [{ name: 'artist', color: '#ff4444' }],
    })
    const chip = wrapper.findAll('.tag-chip')[0]!
    await chip.trigger('click')
    await nextTick()
    const selected = wrapper.findAll('.tag-chip')[0]!
    expect(selected.attributes('aria-pressed')).toBe('true')
    const style = (selected.attributes('style') || '').replace(/\s+/g, '')
    expect(style).toContain('background:var(--ob-accent')
    expect(style).toContain('color:var(--ob-accent-ink')
    expect(style).not.toMatch(/#ff4444|255,\s*68,\s*68/)
    wrapper.unmount()
    setSelection([])
    delete (document.documentElement.dataset as Record<string, string>).gvTheme
  })
})
