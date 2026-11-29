/**
 * SFW mode — the three mediavault surfaces the first pass missed.
 *
 * ── WHAT THIS SUITE ADDS ────────────────────────────────────────────────────
 * The mask shipped with the gallery wall, the shared lightbox, content-mgmt and
 * admin. Three mediavault screens were left visible, and the owner reported all
 * three in use:
 *
 *   1. «Новое» (`views/new/components/WallTile.vue`) — «в режиме новое нету блюра»
 *   2. the search grid (`components/ContentSearchCard.vue`) — «фото в поиске не
 *      скрыто, в лайтбоксе там да» (the shared lightbox already answers)
 *   3. the comics catalog (`views/ComicsCatalogView.vue`) — «превью комиксов не
 *      скрыто»
 *
 * Each one asserts the same three things: masked while the switch is on, the
 * FIRST activation lifts the plate and performs no navigation, and the surface
 * is untouched while the switch is off. The chips are asserted to stay in the
 * DOM — the sheet blurs them, it never substitutes symbols or removes them.
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * There is no layout engine and no paint. "Masked" is asserted as the state that
 * makes the stylesheet match (`html[data-sfw]` + `data-sfw-mask`) plus the
 * declaration in the sheet. The browser pass (Firefox 1440x900) is what proves
 * the pixels; see the report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'

import i18n from '../i18n'
import WallTile from '../mediavault/views/new/components/WallTile.vue'
import ContentSearchCard from '../mediavault/components/ContentSearchCard.vue'
import ComicsCatalogView from '../mediavault/views/ComicsCatalogView.vue'
import { createMediaVaultRouter } from '../mediavault/router'
import { isSfwMasked, resetSfwForTests, setSfwEnabled } from '../shared/sfw'
import type { WallPost } from '../mediavault/views/new/types'
import { orderTileChips } from '../mediavault/views/new/wall-logic'
import type { CsResultWithSource } from '../mediavault/hooks/useSearch'
import type { Comic } from '../mediavault/stores/useMediaVaultStore'
import { atRuleBody, cssBlock, declaration, stripComments } from './galleryCss'

/* ── the sheet under test ─────────────────────────────────────────────────── */

const MV_CSS = stripComments(
  readFileSync(join(process.cwd(), 'src', 'mediavault', 'style.css'), 'utf8'),
)

const MEDIA_RULE = [
  "html[data-sfw='true'] .cs-results .cs-card[data-sfw-mask='true'] .cs-card-thumb img,",
  "html[data-sfw='true'] .cc-root .cc-card[data-sfw-mask='true'] .cc-cover-img",
].join('\n')

const CHIP_RULE = [
  "html[data-sfw='true'] .cs-results .cs-card[data-sfw-mask='true'] .cs-tag-chip",
].join('\n')

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const POST: WallPost = {
  source: 'rule34',
  id: '4711',
  post_date: 1_767_323_645,
  thumb: 'https://cdn.example.test/4711.jpg',
  file_url: 'https://cdn.example.test/4711.full.jpg',
  page_url: 'https://rule34.xxx/index.php?page=post&s=view&id=4711',
  tags: ['alpha', 'beta', 'gamma', 'delta'],
  already_local: false,
  date_known: true,
  matched_tags: [],
}

const RESULT: CsResultWithSource = {
  _source: 'r34',
  id: 90210,
  preview_url: 'https://cdn.example.test/90210.jpg',
  tags_by_category: { general: ['alpha', 'beta'] },
}

const COMICS: Comic[] = [
  {
    id: 1,
    title: 'My Comic',
    cover: 'Comics/My Comic/001.png',
    created_at: '2026-01-01',
    source: 'local',
    page_count: 2,
  },
]

let mounted: VueWrapper[] = []

function track<T extends VueWrapper>(wrapper: T): T {
  mounted.push(wrapper)
  return wrapper
}

/** A real click event, so `preventDefault` can be observed. */
function clickEvent(el: Element): MouseEvent {
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
  el.dispatchEvent(ev)
  return ev
}

/* ── harnesses ────────────────────────────────────────────────────────────── */

function mountPost(post: WallPost = POST): VueWrapper {
  return track(
    mount(WallTile, {
      props: {
        post,
        placement: { index: 0, column: 0, x: 0, y: 0, width: 220, height: 300 },
        captionHeight: 22,
        chips: orderTileChips(post.tags, () => 'general', () => '#888888'),
        selectedTags: [],
        owned: false,
        phase: 'idle',
        detail: '',
        downloadAllowed: true,
        eager: false,
      },
      global: { plugins: [i18n] },
    }),
  )
}

function mountResult(item: CsResultWithSource = RESULT): VueWrapper {
  return track(
    mount(ContentSearchCard, {
      props: {
        item,
        catColors: {},
        sourceLabels: { r34: 'Rule34' },
        loaded: true,
      },
      global: { plugins: [i18n] },
    }),
  )
}

function mountCatalog(): VueWrapper {
  const fetchMock = vi.fn(async (url: string) => {
    if (String(url).includes('/api/comics/get')) {
      return { ok: true, status: 200, json: async () => ({ title: 'My Comic', pages: [] }) }
    }
    return { ok: true, status: 200, json: async () => COMICS }
  })
  vi.stubGlobal('fetch', fetchMock)
  const router = createMediaVaultRouter(createMemoryHistory())
  return track(
    mount(ComicsCatalogView, { global: { plugins: [createPinia(), i18n, router] } }),
  )
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  document.documentElement.lang = 'en'
  resetSfwForTests()
  delete document.documentElement.dataset.sfw
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.documentElement.lang = 'en'
  delete document.documentElement.dataset.sfw
  resetSfwForTests()
})

/* ── 1 · «НОВОЕ» ──────────────────────────────────────────────────────────── */

describe('sfw · the «Новое» wall tile', () => {
  it('masks the preview and keeps the tag chips in the DOM', () => {
    setSfwEnabled(true)
    const w = mountPost()

    expect(w.get('.nww-img').attributes('data-sfw-mask')).toBe('true')
    // Chips stay rendered — the sheet blurs the picture, it never swaps a tag for
    // a symbol, and the caption is not a photograph.
    expect(w.findAll('.nww-chip').length).toBeGreaterThan(0)
    expect(w.get('.nww-chip').text()).toBe('alpha')
  })

  it('the first click lifts the plate and opens nothing; the second opens the post', async () => {
    setSfwEnabled(true)
    const w = mountPost()
    const key = `${POST.source}:${POST.id}`

    await w.get('[data-testid="nww-open"]').trigger('click')
    expect(w.emitted('open'), 'a masked tile must not open the media it is covering').toBeUndefined()
    expect(isSfwMasked(key, 'tile')).toBe(false)
    expect(w.get('.nww-img').attributes('data-sfw-mask')).toBe('false')

    await w.get('[data-testid="nww-open"]').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
  })

  it('with the switch off nothing is masked and the first click opens', async () => {
    const w = mountPost()

    expect(w.get('.nww-img').attributes('data-sfw-mask')).toBe('false')
    await w.get('[data-testid="nww-open"]').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
  })
})

/* ── 2 · THE SEARCH GRID ──────────────────────────────────────────────────── */

describe('sfw · the search grid', () => {
  it('masks the card and keeps its chips in the DOM', () => {
    setSfwEnabled(true)
    const w = mountResult()

    expect(w.get('.cs-card').attributes('data-sfw-mask')).toBe('true')
    expect(w.find('[data-testid="sfw-veil"]').exists()).toBe(true)
    expect(w.findAll('.cs-tag-chip').length).toBe(2)
    expect(w.get('.cs-tag-chip').text()).toBe('alpha')
  })

  it('the first click reveals and emits nothing; the second selects', async () => {
    setSfwEnabled(true)
    const w = mountResult()
    const key = `${RESULT._source}:${RESULT.id}`

    await w.get('.cs-card').trigger('click')
    expect(w.emitted('select'), 'a masked card must not open the viewer').toBeUndefined()
    expect(isSfwMasked(key)).toBe(false)
    expect(w.get('.cs-card').attributes('data-sfw-mask')).toBe('false')

    await w.get('.cs-card').trigger('click')
    expect(w.emitted('select')).toHaveLength(1)
  })

  it('with the switch off the first click selects', async () => {
    const w = mountResult()

    expect(w.get('.cs-card').attributes('data-sfw-mask')).toBe('false')
    expect(w.find('[data-testid="sfw-veil"]').exists()).toBe(false)
    await w.get('.cs-card').trigger('click')
    expect(w.emitted('select')).toHaveLength(1)
  })
})

/* ── 3 · THE COMICS CATALOG ───────────────────────────────────────────────── */

describe('sfw · the comics catalog', () => {
  it('masks the cover and reveals on the first activation, not the second', async () => {
    setSfwEnabled(true)
    const w = mountCatalog()
    await flushPromises()

    expect(w.get('.cc-card').attributes('data-sfw-mask')).toBe('true')
    expect(w.find('.cc-cover [data-testid="sfw-veil"]').exists()).toBe(true)
    expect(w.find('.cc-cover-img').exists()).toBe(true)

    await w.get('.cc-card').trigger('click')
    expect(isSfwMasked(COMICS[0].cover), 'the cover path is itself the key').toBe(false)
    expect(w.get('.cc-card').attributes('data-sfw-mask')).toBe('false')
    expect(document.querySelector('.cmv-panel'), 'the reader must not open yet').toBeNull()

    await w.get('.cc-card').trigger('click')
    await flushPromises()
    expect(document.querySelector('.cmv-panel')).not.toBeNull()
  })

  it('with the switch off the cover is clear and the first activation opens the reader', async () => {
    const w = mountCatalog()
    await flushPromises()

    expect(w.get('.cc-card').attributes('data-sfw-mask')).toBe('false')
    expect(w.find('[data-testid="sfw-veil"]').exists()).toBe(false)

    await w.get('.cc-card').trigger('click')
    await flushPromises()
    expect(document.querySelector('.cmv-panel')).not.toBeNull()
  })
})

/* ── 4 · THE SHEET: A FILTER, NEVER A REMOVAL ─────────────────────────────── */

describe('sfw · the mask is a filter, never a removal', () => {
  it('mediavault/style.css blurs the two surfaces it still names', () => {
    const rule = cssBlock(MV_CSS, MEDIA_RULE)
    expect(rule, 'no masked-media rule in mediavault/style.css').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
  })

  it('the wall tile carries its own rule, scoped to its own class', () => {
    // The wall is a different build surface than the `.nw-card` sheet, so its mask
    // lives in its own scoped block — with the same `filter` (a box that
    // disappears re-flows the wall under the pointer).
    const sfc = readFileSync(
      join(process.cwd(), 'src', 'mediavault', 'views', 'new', 'components', 'WallTile.vue'),
      'utf8',
    )
    expect(sfc).toContain("html[data-sfw='true'] .nww-img[data-sfw-mask='true']")
    expect(sfc).toMatch(/filter:\s*blur\(22px\)/)
  })

  it('blurs the chips with `filter` + `user-select`, keeping them rendered', () => {
    const rule = cssBlock(MV_CSS, CHIP_RULE)
    expect(rule, 'no masked-chip rule in mediavault/style.css').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
    expect(declaration(rule, 'user-select')).toBe('none')
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
  })

  it('every transition it adds is gated for reduced motion', () => {
    const gate = atRuleBody(MV_CSS, '@media (prefers-reduced-motion: reduce)')
    expect(gate).toContain('.cs-tag-chip')
  })
})
