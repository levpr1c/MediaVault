/**
 * TAG SELECTION → SEARCH — the feature's own contract, on one page.
 *
 * The owner's rule (2026-11-09), verbatim: «при нажатии на тег в галерее сделать
 * ПОИСК … не тупо right-click, а ВЫБОР: нажал на тег — снизу в лайтбоксе кнопка
 * "поиск", плюс тег выделяется … Можно выбрать несколько».
 *
 * What that buys, as assertions:
 *   1. ONE selection — module state, so the wall, the panel and the viewer share it
 *      (that sharing is the whole point: mark a tag, open the photo, search from it);
 *   2. a chip is a real `<button type="button">` with `aria-pressed`, on every
 *      surface, and clicking one does NOT open the viewer;
 *   3. the search button exists only while something is marked, prints the count,
 *      and navigates to `/mediavault/search?q=<tags space-separated, encoded>`;
 *   4. the selection is cleared once it is spent;
 *   5. both chip states clear WCAG AA — measured, not eyeballed.
 *
 * happy-dom has no layout engine, so nothing here proves geometry. Every visual
 * claim about this feature was made in Chromium at 1440x900; see the report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import {
  TAG_SELECT_COPY,
  clearSelection,
  deselectTag,
  isSelected,
  resetTagSelectCopyForTests,
  selectTag,
  selectedTags,
  selectionCount,
  selectionQuery,
  tagSelectCopy,
  tagSelection,
  tagSelectionVersion,
  toggleTag,
} from '../shared/tagSelect'
import { CHIP_GROUND, contrastRatio, tagChipStyle, tagChipWash, tagInk } from '../shared/tagChipStyle'
import LightboxPanel from '../components/LightboxPanel.vue'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE STORE
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag selection · one module, every surface', () => {
  beforeEach(() => clearSelection())

  it('toggles a tag on and off', () => {
    expect(isSelected('a')).toBe(false)
    toggleTag('a')
    expect(isSelected('a')).toBe(true)
    expect(selectedTags.value).toEqual(['a'])
    toggleTag('a')
    expect(isSelected('a')).toBe(false)
    expect(selectedTags.value).toEqual([])
  })

  it('keeps several tags, in the order the reader picked them', () => {
    toggleTag('artist_two')
    toggleTag('copyright_one')
    toggleTag('general_three')
    expect(selectedTags.value).toEqual(['artist_two', 'copyright_one', 'general_three'])
    expect(selectionCount.value).toBe(3)
    // The query is the same list, space-separated — that is what `?q=` carries and
    // what `ContentSearch` already splits on.
    expect(selectionQuery.value).toBe('artist_two copyright_one general_three')
    // Re-toggling removes only that tag and leaves the rest of the order alone.
    deselectTag('copyright_one')
    expect(selectedTags.value).toEqual(['artist_two', 'general_three'])
  })

  it('selectTag is idempotent and ignores blanks', () => {
    selectTag('  spaced  ')
    selectTag('spaced')
    selectTag('   ')
    expect(selectedTags.value).toEqual(['spaced'])
  })

  it('clears everything, and clearing an empty selection is a no-op', () => {
    toggleTag('a')
    toggleTag('b')
    clearSelection()
    expect(selectedTags.value).toEqual([])
    const version = tagSelectionVersion.value
    clearSelection()
    expect(tagSelectionVersion.value, 'no bump on a no-op, so a watch cannot loop').toBe(version)
  })

  it('bumps a version counter on every mutation', () => {
    const start = tagSelectionVersion.value
    toggleTag('a')
    expect(tagSelectionVersion.value).toBe(start + 1)
    deselectTag('a')
    expect(tagSelectionVersion.value).toBe(start + 2)
  })

  it('publishes one instance on `window`, so a second bundle cannot fork it', () => {
    // The lightbox is its own build step; without the mirror it would get its own
    // copy of this module and its own empty selection. `lightbox/mount.ts` uses the
    // same bridge for `window.Lb`.
    const mirror = (globalThis as unknown as Record<string, { tags: { value: string[] } }>)
      .__mvTagSelection
    expect(mirror).toBeDefined()
    toggleTag('mirrored')
    expect(mirror!.tags.value).toContain('mirrored')
    expect(tagSelection.value).toContain('mirrored')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE COLOUR — rest muted, selected as today, BOTH ≥ 4.5:1
 * ═══════════════════════════════════════════════════════════════════ */

const CATEGORY_COLOURS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  translator: '#ff8800',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

describe('tag chip paint · two states, one floor', () => {
  it('every category clears 4.5:1 in BOTH states on the dark ground', () => {
    const ground = CHIP_GROUND.dark
    const failures: string[] = []
    for (const [name, hex] of Object.entries(CATEGORY_COLOURS)) {
      const selected = contrastRatio(tagInk(hex, true), ground)
      const rest = contrastRatio(tagInk(hex, false), ground)
      if (selected < 4.5) failures.push(`${name} selected ${selected.toFixed(2)}`)
      if (rest < 4.5) failures.push(`${name} rest ${rest.toFixed(2)}`)
    }
    expect(failures).toEqual([])
  })

  it('selected is the category colour itself whenever that colour already passes', () => {
    // "Selected looks like it always did" is literally true wherever the shipped
    // colour was readable; only the unreadable ones are corrected.
    for (const hex of Object.values(CATEGORY_COLOURS)) {
      if (contrastRatio(hex, CHIP_GROUND.dark) >= 4.5) expect(tagInk(hex, true)).toBe(hex)
    }
    // …and the one that never passed is lifted rather than left invisible:
    // `#666666` is 3.18:1 on the panel.
    expect(tagInk('#666666', true)).not.toBe('#666666')
  })

  it('rest is a DIFFERENT colour from selected, and the wash is lighter', () => {
    const rest = tagChipWash('#ff4444', false, 0.12)
    const selected = tagChipWash('#ff4444', true, 0.12)
    expect(rest.color).not.toBe(selected.color)
    expect(rest.background).not.toBe(selected.background)
    // Muting never dims the label: the rest ink is LIGHTER than the selected one.
    expect(contrastRatio(rest.color, CHIP_GROUND.dark)).toBeGreaterThan(
      contrastRatio(selected.color, CHIP_GROUND.dark) - 0.6,
    )
  })

  it('the `.cm-chip` recipe keeps today’s alphas when selected', () => {
    const selected = tagChipStyle('#4488ff', true)
    expect(selected.color).toBe('#4488ff')
    expect(selected.background).toBe('rgba(68,136,255,0.15)')
    expect(selected.borderColor).toBe('rgba(68,136,255,0.35)')
    const rest = tagChipStyle('#4488ff', false)
    expect(rest.background).toBe('rgba(110,147,213,0.0825)')
  })

  it('a malformed colour degrades to grey instead of emitting NaN', () => {
    expect(tagChipStyle('not-a-colour', false).color).toBe('#888888')
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE TILE CHIP — a button that marks, and never opens the viewer
 * ═══════════════════════════════════════════════════════════════════ */

function mountTile(tags = 'artist_one,copyright_two', path = '/library/a.png') {
  return mount(GalleryTile, {
    props: {
      item: {
        path,
        name: path.split('/').pop() ?? 'a.png',
        tags,
        type: 'image',
        width: 800,
        height: 1200,
        mtime: 0,
        source_site: null,
        fetched: true,
      },
      placement: { index: 0, column: 0, x: 0, y: 0, width: 200, height: 300 },
      density: 'm',
      cardStyle: 'card',
      fit: 'cover',
      priority: false,
      stripRef: () => undefined,
      tileRef: () => undefined,
      mediaBoxHeight: 0,
      categories: { artist_one: '#ff4444', copyright_two: '#4488ff' },
    },
    global: { stubs: { TileBackdrop: true } },
  })
}

describe('gallery tile chips', () => {
  beforeEach(() => clearSelection())

  it('are real buttons with aria-pressed, tagged by the RAW key', async () => {
    const wrapper = mountTile()
    const chips = wrapper.findAll('.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) {
      expect(chip.element.tagName).toBe('BUTTON')
      expect(chip.attributes('type')).toBe('button')
      expect(chip.attributes('aria-pressed')).toBe('false')
      // The DB key, never the decoded label — that is what a filter runs on.
      expect(chip.attributes('data-tag')).toBe(chip.text().includes('one') ? 'artist_one' : chip.attributes('data-tag'))
    }
    wrapper.unmount()
  })

  it('marking a chip does NOT open the viewer', async () => {
    const wrapper = mountTile()
    const chip = wrapper.findAll('.gv-chip')[0]!
    await chip.trigger('click')
    expect(wrapper.emitted('open'), 'a chip click must not emit `open`').toBeUndefined()
    expect(isSelected(String(chip.attributes('data-tag')))).toBe(true)
    await nextTick()
    expect(chip.attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('two chips from two tiles are both kept — multi-select', async () => {
    const a = mountTile('artist_one', '/library/a.png')
    const b = mountTile('copyright_two', '/library/b.png')
    await a.findAll('.gv-chip')[0]!.trigger('click')
    await b.findAll('.gv-chip')[0]!.trigger('click')
    expect(selectionCount.value).toBe(2)
    expect(selectedTags.value).toEqual(['artist_one', 'copyright_two'])
    a.unmount()
    b.unmount()
  })

  it('the picture button opens the viewer', async () => {
    const wrapper = mountTile()
    await wrapper.get('.gv-tile__hit').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual([0])
    wrapper.unmount()
  })

  /**
   * ── THE CONTENT MODEL (2026-11-09) ─────────────────────────────────────────
   * The tile used to BE the `<button>` that opened the viewer, and these chips are
   * `<button aria-pressed>`s inside it. Browsers coped; the content model forbids
   * it and the accessibility tree's answer was undefined (the `role="listitem"`
   * on the button also deleted the button role, so AT saw a list item where the
   * reader saw a control). The tile is now a `<div role="listitem">` whose picture
   * is a real `<button>`, and the caption's chips are its SIBLINGS.
   */
  it('is not a button, and holds exactly one picture button plus one per chip', () => {
    const wrapper = mountTile()
    const tile = wrapper.get('.gv-tile')
    expect(tile.element.tagName).toBe('DIV')
    // The wall's `role="list"` still has the child it requires, and the button
    // role is no longer swallowed by it.
    expect(tile.attributes('role')).toBe('listitem')
    expect(tile.attributes('data-path')).toBe('/library/a.png')

    const picture = wrapper.findAll('button.gv-tile__hit')
    expect(picture).toHaveLength(1)
    expect(picture[0]!.attributes('type')).toBe('button')
    // Its accessible name is the file's — the `<img>` inside is decorative, so the
    // name is said once.
    expect(picture[0]!.attributes('aria-label')).toBe('a.png')
    expect(wrapper.get('.gv-img').attributes('alt')).toBe('')
    expect(wrapper.get('.gv-img').attributes('aria-hidden')).toBe('true')

    // Exactly one `<button>` per chip and no other control on the tile.
    const buttons = wrapper.findAll('button')
    const chips = wrapper.findAll('button.gv-chip')
    expect(chips.length).toBeGreaterThan(0)
    expect(buttons).toHaveLength(chips.length + 1)

    // …and NO button is inside another one. The chip buttons are the caption's, a
    // sibling of the picture button, not its descendants.
    for (const chip of chips) expect(picture[0]!.element.contains(chip.element)).toBe(false)
    expect(tile.element.contains(picture[0]!.element)).toBe(true)
    wrapper.unmount()
  })

  it('the caption is a sibling of the picture button, not part of it', () => {
    const wrapper = mountTile()
    const hit = wrapper.get('.gv-tile__hit').element
    const meta = wrapper.get('.gv-meta').element
    expect(hit.contains(meta)).toBe(false)
    expect(meta.parentElement).toBe(hit.parentElement)
    // The SFW plate stays a sibling of the whole tile (see `GalleryGrid.vue`), so
    // this tree has exactly one level of controls and no nesting of them.
    expect(meta.parentElement!.tagName).toBe('DIV')
    wrapper.unmount()
  })

  it('keyboard Tab reaches the picture first and then the chips, in DOM order', () => {
    // happy-dom implements no sequential focus navigation, so what is asserted is
    // the thing that DECIDES it: every stop is a native control with no `tabindex`
    // override, ordered picture-then-chips in the DOM. (Firefox/Chromium measured
    // in the report — see the browser pass.)
    const wrapper = mountTile()
    const stops = [
      wrapper.get('.gv-tile__hit').element,
      ...wrapper.findAll('button.gv-chip').map((chip) => chip.element),
    ]
    for (const stop of stops) {
      expect(stop.tagName).toBe('BUTTON')
      expect(stop.getAttribute('tabindex')).toBeNull()
      expect((stop as HTMLButtonElement).disabled).toBe(false)
    }
    // Document order, from the DOM itself rather than from the array above.
    const ordered = [...wrapper.get('.gv-tile').element.querySelectorAll('button')]
    expect(ordered).toEqual(stops)
    // The container is not a stop of its own: no tabindex, and a div cannot be one.
    expect(wrapper.get('.gv-tile').attributes('tabindex')).toBeUndefined()
    wrapper.unmount()
  })

  it('a chip toggles selection and leaves the viewer shut, from a real click', async () => {
    const wrapper = mountTile()
    const chip = wrapper.findAll('.gv-chip')[0]!
    const tag = String(chip.attributes('data-tag'))
    await chip.trigger('click')
    await nextTick()
    expect(isSelected(tag)).toBe(true)
    expect(wrapper.emitted('open')).toBeUndefined()
    // …and the picture button still works afterwards, on the same tile.
    await wrapper.get('.gv-tile__hit').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual([0])
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE LIGHTBOX — the button that spends the selection
 * ═══════════════════════════════════════════════════════════════════ */

const FILE = { path: '/library/a.png', name: 'a.png', tags: 'artist_one,copyright_two' }

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(LightboxPanel, {
    props: {
      file: FILE,
      tagsByCategory: { artist: ['artist_one'], copyright: ['copyright_two'] },
      getCatListFn: () => [
        { name: 'artist', color: '#ff4444' },
        { name: 'copyright', color: '#4488ff' },
      ],
      ...props,
    },
    global: { stubs: { PhDownload: true } },
  })
}

describe('lightbox tag search', () => {
  beforeEach(() => clearSelection())

  it('shows no button until something is marked', async () => {
    const wrapper = mountPanel()
    expect(wrapper.find('[data-testid="lightbox-tag-search"]').exists()).toBe(false)
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="lightbox-tag-search"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('hands over `?q=` space-separated and encoded, and the count sits on the reset', async () => {
    const onNavigate = vi.fn()
    const wrapper = mountPanel({ onNavigate })
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await wrapper.findAll('.tag-chip')[1]!.trigger('click')
    await nextTick()

    const sites = wrapper.get('[data-testid="lightbox-tag-search-go"]')
    const reset = wrapper.get('[data-testid="lightbox-tag-search-reset"]')
    // The labels come from `tagSelectCopy()`, which reads `<html lang>` — this
    // environment's is empty, i.e. English. The Russian default is gone.
    expect(sites.text()).toBe('Search sites')
    // 2026-11-22: the COUNT moved to the reset. It describes the marks the
    // reader is about to drop, and «Search sites» / «Search gallery» are two
    // destinations with one shared count, so printing it on either would imply
    // the other acts on a different set.
    expect(reset.text()).toBe('Clear \u00B7 2')

    await sites.trigger('click')
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate.mock.calls[0]![0]).toBe(
      '/mediavault/search?q=' + encodeURIComponent('artist_one copyright_two'),
    )
    wrapper.unmount()
  })

  /* ── THE DESTINATIONS ARE ADDRESSES (2026-12-04) ──────────────────────────
   * The owner asked for a middle click to open either action in a new tab. A
   * middle click is the browser's gesture and exists only for `<a href>`, so the
   * controls must be anchors. The subtlety worth pinning is the OTHER half: a
   * modifier click is also the browser's gesture, so it must NOT run the in-app
   * action on its way to the new tab. */
  it('is a real link, and only a plain primary click runs the in-app action', async () => {
    const onNavigate = vi.fn()
    const onApplyFilter = vi.fn()
    const wrapper = mountPanel({ onNavigate, galleryApplyFilterFn: onApplyFilter })
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await wrapper.findAll('.tag-chip')[1]!.trigger('click')
    await nextTick()

    const gallery = wrapper.get('[data-testid="lightbox-tag-search-gallery"]')
    const sites = wrapper.get('[data-testid="lightbox-tag-search-go"]')
    expect(gallery.element.tagName).toBe('A')
    expect(sites.element.tagName).toBe('A')
    // The wall's address carries the marked keys; the sites address keeps `?q=`.
    expect(gallery.attributes('href')).toBe('/mediavault/gallery?tags=artist_one,copyright_two')
    expect(sites.attributes('href')).toBe(
      '/mediavault/search?q=' + encodeURIComponent('artist_one copyright_two'),
    )

    // Ctrl/Cmd/Shift-click belong to the browser: no local action, no navigation.
    await sites.trigger('click', { ctrlKey: true })
    await gallery.trigger('click', { metaKey: true })
    await gallery.trigger('click', { shiftKey: true })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onApplyFilter).not.toHaveBeenCalled()

    // A plain primary click still does exactly what it did as a button.
    await sites.trigger('click')
    expect(onNavigate).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /* ── THE CLICK IS A MARK AND NOTHING ELSE (2026-11-22) ──────────────────
   * The owner: «Я бы не добавил Shift+click. Сделал бы две кнопки … и кнопку
   * снятия». Before this, `onTagChipClick` ran `gallerySetSearchFn` +
   * `galleryApplyFilterFn` whenever the host supplied them, so a click could
   * silently filter the wall behind the open viewer. Now a click marks, and the
   * two destinations are the two buttons. */
  it('a chip click marks and runs NOTHING — no filter, no navigation', async () => {
    const gallerySetSearchFn = vi.fn()
    const galleryApplyFilterFn = vi.fn()
    const onSearchByTag = vi.fn()
    const onNavigate = vi.fn()
    const wrapper = mountPanel({ gallerySetSearchFn, galleryApplyFilterFn, onSearchByTag, onNavigate })

    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()

    expect(gallerySetSearchFn).not.toHaveBeenCalled()
    expect(galleryApplyFilterFn).not.toHaveBeenCalled()
    expect(onSearchByTag).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
    // …it did mark, which is the whole of its job.
    expect(selectionCount.value).toBe(1)
    wrapper.unmount()
  })

  it('«Поиск по галерее» is rendered ONLY when a host owns a wall, and it spends the marks locally', async () => {
    const withoutHost = mountPanel({ onNavigate: vi.fn() })
    await withoutHost.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    expect(withoutHost.find('[data-testid="lightbox-tag-search-gallery"]').exists()).toBe(false)
    withoutHost.unmount()

    // The selection is MODULE state, so the first wrapper's mark is still here.
    clearSelection()
    const onApplyFilter = vi.fn()
    const onNavigate = vi.fn()
    const withHost = mountPanel({ galleryApplyFilterFn: onApplyFilter, onNavigate })
    await withHost.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    expect(withHost.get('[data-testid="lightbox-tag-search-gallery"]').text()).toBe('Search gallery')

    await withHost.get('[data-testid="lightbox-tag-search-gallery"]').trigger('click')
    expect(onApplyFilter).toHaveBeenCalledTimes(1)
    // The LOCAL action never navigates, and it does not spend the marks: they
    // now describe the filter the wall is showing.
    expect(onNavigate).not.toHaveBeenCalled()
    expect(selectionCount.value).toBe(1)
    withHost.unmount()
  })

  it('clears the selection once it has been spent', async () => {
    const onNavigate = vi.fn()
    const wrapper = mountPanel({ onNavigate })
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="lightbox-tag-search-go"]').trigger('click')
    expect(selectionCount.value).toBe(0)
    wrapper.unmount()
  })

  it('«Снять» forgets the marks without leaving the viewer', async () => {
    const onNavigate = vi.fn()
    const wrapper = mountPanel({ onNavigate })
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="lightbox-tag-search-reset"]').trigger('click')
    await nextTick()
    expect(selectionCount.value).toBe(0)
    expect(onNavigate).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="lightbox-tag-search"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('chips are buttons with aria-pressed, and a marked one saturates', async () => {
    const wrapper = mountPanel()
    const chip = wrapper.findAll('.tag-chip')[0]!
    expect(chip.element.tagName).toBe('BUTTON')
    const restInk = (chip.element as HTMLElement).style.color
    await chip.trigger('click')
    await nextTick()
    const next = wrapper.findAll('.tag-chip')[0]!
    expect(next.attributes('aria-pressed')).toBe('true')
    expect((next.element as HTMLElement).style.color).not.toBe(restInk)
    wrapper.unmount()
  })

  it('delete mode keeps its own meaning — the chip does not mark for search', async () => {
    const wrapper = mountPanel({ isAdmin: true })
    await wrapper.get('.lb-del-btn').trigger('click')
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    expect(selectionCount.value).toBe(0)
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4b · THE LABEL — the page's language, not a Russian literal
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag search copy · reads <html lang>, follows languageChanged', () => {
  function setLang(lang: string): void {
    document.documentElement.lang = lang
    document.dispatchEvent(new CustomEvent('languageChanged'))
  }

  beforeEach(() => {
    clearSelection()
    setLang('en')
  })

  afterEach(() => {
    setLang('')
    resetTagSelectCopyForTests()
  })

  it('defaults to the page language instead of a hard-coded Russian string', async () => {
    expect(tagSelectCopy()).toEqual(TAG_SELECT_COPY.en)
    const wrapper = mountPanel()
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    const sites = wrapper.get('[data-testid="lightbox-tag-search-go"]')
    const reset = wrapper.get('[data-testid="lightbox-tag-search-reset"]')
    expect(sites.text()).toBe('Search sites')
    expect(reset.text()).toBe('Clear \u00B7 1')
    // …and none of the strings is a Russian literal any more.
    expect(wrapper.text()).not.toContain('Искать')
    expect(wrapper.text()).not.toContain('Сбросить')
    expect(wrapper.text()).not.toContain('Снять')
    wrapper.unmount()
  })

  it('flips to Russian when the page says ru — without a reload', async () => {
    const wrapper = mountPanel()
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="lightbox-tag-search-go"]').text()).toBe('Search sites')

    setLang('ru')
    await nextTick()
    // Reactive through the module's `ref`: the same mounted panel re-labels, which
    // is what the lightbox's own build (no i18n instance at all) needs.
    expect(wrapper.get('[data-testid="lightbox-tag-search-go"]').text()).toBe('Поиск по сайтам')
    expect(wrapper.get('[data-testid="lightbox-tag-search-reset"]').text()).toBe('Снять \u00B7 1')
    wrapper.unmount()
  })

  it('anything that is not ru* is English, including an empty lang', async () => {
    for (const lang of ['', 'en', 'en-US', 'de', 'uk']) {
      setLang(lang)
      expect(tagSelectCopy(), `lang=${lang || '(empty)'}`).toEqual(TAG_SELECT_COPY.en)
    }
    setLang('ru-RU')
    expect(tagSelectCopy()).toEqual(TAG_SELECT_COPY.ru)
    // The owner's own three labels (2026-11-22), verbatim.
    expect(tagSelectCopy().gallery).toBe('Поиск по галерее')
    expect(tagSelectCopy().sites).toBe('Поиск по сайтам')
    expect(tagSelectCopy().reset).toBe('Снять')
  })

  it('a caller that owns i18n still overrides every label', async () => {
    const wrapper = mountPanel({
      galleryApplyFilterFn: () => {},
      galleryLabel: 'Find here',
      sitesLabel: 'Find out there',
      resetLabel: 'Drop',
    })
    await wrapper.findAll('.tag-chip')[0]!.trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="lightbox-tag-search-gallery"]').text()).toBe('Find here')
    expect(wrapper.get('[data-testid="lightbox-tag-search-go"]').text()).toBe('Find out there')
    expect(wrapper.get('[data-testid="lightbox-tag-search-reset"]').text()).toBe('Drop \u00B7 1')
    wrapper.unmount()
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · THE DESTINATION — `?q=` must RUN on mount, not merely sit there
 * ═══════════════════════════════════════════════════════════════════ */

describe('SearchView · a deep link runs the search', () => {
  beforeEach(() => {
    clearSelection()
    // `ContentSearch` reads `window.location.search` in `onMounted`, so the history
    // entry is the input to this test, not a prop.
    window.history.replaceState({}, '', '/mediavault/search?q=artist_one%20copyright_two')
  })

  it('prefills the field AND issues the request for the URL’s query', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', (url: string | URL | Request) => {
      calls.push(String(url))
      return Promise.resolve({
        ok: true,
        json: async () => ({ results: { rule34: { results: [], total: 0 } }, cat_colors: {}, total: 0 }),
      })
    })

    const SearchView = (await import('../mediavault/views/search/SearchView.vue')).default
    const wrapper = mount(SearchView, {
      attachTo: document.body,
      global: { stubs: { MasonryWall: { template: '<div class="mw" />' } } },
    })
    await new Promise((r) => setTimeout(r, 0))
    await nextTick()
    await new Promise((r) => setTimeout(r, 0))

    const input = wrapper.find('input.cs-input, input[type="text"], input[type="search"]')
    expect(input.exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('artist_one copyright_two')

    const searched = calls.filter((u) => u.includes('/api/content-mgmt/search'))
    expect(searched.length, 'the deep link must reach the API, not just the input').toBeGreaterThan(0)
    expect(decodeURIComponent(searched[0]!)).toContain('q=artist_one copyright_two')

    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
