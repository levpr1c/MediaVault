/**
 * Tag text is rendered DECODED and rendered WHOLE — the gallery tile and the
 * sidebar chip, together.
 *
 * ── THE TWO DEFECTS, AND THEY ARE SEPARATE ───────────────────────────────────
 *
 *   (a) INACCURATE. `files.tags` is a CSV column straight out of the live DB, and
 *       a scraper that HTML-escaped a name put the ESCAPE in the key. Measured on
 *       the live corpus: `lana&#039;s_mother_(pokemon)`,
 *       `frieren_beyond_journey&#039;s_end`. Every surface that printed that key
 *       printed `&#039;` to a reader, which is a serialisation artefact rendered as
 *       if it were the tag's name. The key must stay EXACTLY that string — it is
 *       what `store.toggleTag` and every filter query send — so this is a
 *       DISPLAY-ONLY decode, never a normalisation.
 *
 *   (b) INCOMPLETE. `.gv-chip` (both sheets) carried `white-space: nowrap` +
 *       `overflow: hidden` + `text-overflow: ellipsis` under `max-width: 100%`, so
 *       a label physically wider than its own chip box was silently cut. Measured
 *       in Chromium at 1440x900, `below`: 66/90 tiles clipped at `s` (131 tags
 *       invisible), 42/90 at `m` (72), 69/90 at `l` (144). The owner's rule is that
 *       content is never dropped to fit, so the ellipsis goes and the chip WRAPS.
 *
 * ── WHY THE WRAP IS SAFE FOR THE PACKER ──────────────────────────────────────
 * A wrapping chip is a TALLER chip, so the caption could outgrow the box the
 * packer reserved. It cannot: `use-gallery-caption-measure.ts` measures every
 * painted `.gv-chips` box with one shared `ResizeObserver` and
 * `galleryCaptionHeightFor` prefers that measurement over the chip-count estimate.
 * The reservation follows the paint, so this suite pins that the tile paints the
 * measured height AND grows its own box by the same number — a caption reserved
 * shorter than it paints is exactly the overlap the reservation exists to prevent.
 *
 * ── WHAT THIS SUITE DELIBERATELY DOES NOT CLAIM ───────────────────────────────
 * happy-dom has no layout engine. Nothing below proves a chip's text actually
 * reached the screen at 160px; what it proves is that NO DECLARATION in either
 * sheet can shorten it, and that the painted text node is the full decoded label.
 * `GalleryUiCaptionMeasure.test.ts` owns the paint residue.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { cssBlock, declaration, readUi, stripComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import GallerySidebar from '../mediavault/views/gallery/ui/GallerySidebar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import {
  decodeTagEntities,
  ensureCategoryMap,
  sidebarGroups,
  tagDisplayName,
} from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import {
  ensureTagCounts,
  pickPriorityTags,
  resetPriorityTags,
} from '../mediavault/views/gallery/ui/use-gallery-priority-tags'
import {
  GALLERY_CAPTION_STRIP_MARGIN,
  GALLERY_CHIP_ROW_HEIGHT,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { Density, GalleryFile } from '../mediavault/views/gallery/core/types'

const TILE_CSS = stripComments(readUi('GalleryTile.vue'))
const SIDEBAR_CSS = stripComments(readUi('GallerySidebar.css'))

/* ── the live values this suite exists for ─────────────────────────────────── */

const LANA = "lana&#039;s_mother_(pokemon)"
const FRIEREN = "frieren_beyond_journey&#039;s_end"
/** Long, and physically wider than the 148px content box of a 160px tile. */
const KONO = 'kono_subarashii_sekai_ni_shukufuku_wo!'
const SONO = 'sono_bisque_doll_wa_koi_wo_suru'

const CAT_MAP = {
  [LANA]: 'character',
  [FRIEREN]: 'copyright',
  [KONO]: 'general',
  [SONO]: 'artist',
} as const

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ cat_map: CAT_MAP }) })),
  )
  resetPriorityTags()
  await ensureCategoryMap()
  ensureTagCounts(CORPUS)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 277, height: 199, column: 0 }

function row(name: string, tags: string): GalleryFile {
  return {
    path: `gallery/${name}`,
    name,
    tags,
    type: 'image',
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
  }
}

/** Escaped keys in two of the four named slots. */
const ENTITY_ROW = row('entity.jpg', `${LANA},${FRIEREN},${KONO}`)
/** Two unescaped keys, one of which is physically long. */
const LONG_ROW = row('long.jpg', `${KONO},${SONO},absurdres`)
/** All four slots filled, escaped and long at once. */
const FOUR_ROW = row('four.jpg', `${LANA},${FRIEREN},${KONO},${SONO}`)

const CORPUS: readonly GalleryFile[] = [ENTITY_ROW, LONG_ROW, FOUR_ROW]

function mountTile(item: GalleryFile, overrides: Record<string, unknown> = {}) {
  return mount(GalleryTile, {
    props: {
      item,
      placement: PLACEMENT,
      fit: 'cover' as const,
      priority: false,
      categories: {},
      ...overrides,
    },
  })
}

type Tile = ReturnType<typeof mountTile>

/** The tile's painted chip TEXT, in DOM order — exactly what a reader reads. */
function paintedText(wrapper: Tile): string[] {
  return wrapper.get('.gv-chips').findAll('.gv-chip').map((chip) => chip.text())
}

/** The `below` caption's inline height, as the browser is told to paint it. */
function paintedCaptionHeight(wrapper: Tile): number {
  return Number(/height:\s*(\d+)px/.exec(wrapper.get('.gv-meta').attributes('style') ?? '')?.[1] ?? 0)
}

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE DECODER — pure, total, and the ONLY place decoding happens
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag labels · the decoder', () => {
  it('DECIMAL numeric references resolve to the character', () => {
    expect(decodeTagEntities(LANA)).toBe("lana's_mother_(pokemon)")
    expect(decodeTagEntities(FRIEREN)).toBe("frieren_beyond_journey's_end")
    expect(decodeTagEntities('a&#38;b')).toBe('a&b')
    expect(decodeTagEntities('&#233;')).toBe('é')
  })

  it('HEXADECIMAL numeric references resolve, in either `x` case', () => {
    expect(decodeTagEntities('a&#x26;b')).toBe('a&b')
    expect(decodeTagEntities('a&#X26;b')).toBe('a&b')
    expect(decodeTagEntities("frieren_beyond_journey&#x27;s_end")).toBe(
      "frieren_beyond_journey's_end",
    )
    // Above the BMP: `String.fromCodePoint`, not `fromCharCode`.
    expect(decodeTagEntities('&#x1F600;')).toBe('\u{1F600}')
  })

  it('the COMMON NAMED references resolve', () => {
    // The five an HTML escaper emits for tag punctuation, plus the non-breaking
    // space and the typographic marks a scraped title actually carries.
    expect(decodeTagEntities('a&amp;b')).toBe('a&b')
    expect(decodeTagEntities('&lt;tag&gt;')).toBe('<tag>')
    expect(decodeTagEntities('&quot;quoted&quot;')).toBe('"quoted"')
    expect(decodeTagEntities('&apos;')).toBe("'")
    expect(decodeTagEntities('a&nbsp;b')).toBe('a\u00a0b')
    expect(decodeTagEntities('a&hellip;b')).toBe('a…b')
    expect(decodeTagEntities('a&mdash;b')).toBe('a—b')
    expect(decodeTagEntities('a&ndash;b')).toBe('a–b')
    expect(decodeTagEntities('&rsquo;')).toBe('’')
    expect(decodeTagEntities('&lsquo;')).toBe('‘')
    expect(decodeTagEntities('&ldquo;')).toBe('“')
    expect(decodeTagEntities('&rdquo;')).toBe('”')
    expect(decodeTagEntities('&middot;')).toBe('·')
    expect(decodeTagEntities('&copy;&reg;&trade;')).toBe('©®™')
  })

  it('an UNKNOWN or MALFORMED sequence is left exactly as it was', () => {
    // Total, not best-effort: a tag is a DB key, so a decode that guessed at an
    // unrecognised sequence would be inventing text the corpus never had.
    expect(decodeTagEntities('&notarealentity;')).toBe('&notarealentity;')
    expect(decodeTagEntities('&#;')).toBe('&#;')
    expect(decodeTagEntities('&#x;')).toBe('&#x;')
    expect(decodeTagEntities('&#xZZ;')).toBe('&#xZZ;')
    // Above the Unicode range, and in the lone-surrogate hole: neither is a scalar
    // value, and emitting either would put U+FFFD on the tile — worse than the
    // text the corpus actually has.
    expect(decodeTagEntities('&#1114112;')).toBe('&#1114112;')
    expect(decodeTagEntities('&#xd800;')).toBe('&#xd800;')
  })

  it('text with no reference in it is returned UNCHANGED, by identity', () => {
    // Not merely equal — the same string. A chip strip renders four of these per
    // tile across 30–90 tiles, so the common case must not allocate.
    for (const plain of ['', 'shexyo', KONO, SONO, 'night_hair', '9:16']) {
      expect(decodeTagEntities(plain)).toBe(plain)
    }
  })

  it('a decoded label is a FIXED POINT — decoding it again changes nothing', () => {
    // The pipeline decodes once, at the label boundary. This pins that a label
    // handed back through the same boundary (a re-key, a cache, a future second
    // consumer) is stable rather than decoded a second time.
    for (const raw of [LANA, FRIEREN, 'a&amp;b', 'plain_tag']) {
      const once = decodeTagEntities(raw)
      expect(decodeTagEntities(once)).toBe(once)
    }
  })

  it('the decoder is SAFE: an escaped HTML payload paints as TEXT, not as an element', () => {
    // `v-html` would make a decoded label an injection surface, and the tag
    // column is scraped. Text interpolation is the whole guarantee, and the
    // only way to prove it is to render one and look at the DOM: the decoded
    // payload must arrive as a text node, and no `<img>` may exist inside the
    // strip. A source grep for `v-html` passes if the sink is spelled
    // `innerHTML` instead; this row cannot.
    const PAYLOAD = '&lt;img src=x onerror=alert(1)&gt;'
    expect(decodeTagEntities(PAYLOAD)).toBe('<img src=x onerror=alert(1)>')

    const wrapper = mountTile(row('xss.jpg', `${PAYLOAD},1girls`))
    expect(wrapper.get('.gv-chips').findAll('img')).toHaveLength(0)
    expect(paintedText(wrapper)).toContain('<img src=x onerror=alert(1)>')
    // The decoded text is the chip's text content, i.e. it went through
    // interpolation and not through any HTML-capable directive.
    for (const chip of wrapper.get('.gv-chips').findAll('.gv-chip')) {
      expect(chip.element.children).toHaveLength(0)
    }
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · IDENTITY IS UNTOUCHED — only the label moves
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag labels · the DB key a filter runs on is never decoded', () => {
  it('`pickPriorityTags` still returns the RAW key, byte for byte', () => {
    const slots = pickPriorityTags(ENTITY_ROW, {})
    const tags = slots.map((slot) => slot.tag)
    expect(tags).toContain(LANA)
    expect(tags).toContain(FRIEREN)
    // No member of the interface carries a prettified form — the decode is added
    // by the TILE, not by the picker, so the picker's contract is unchanged.
    for (const slot of slots) expect(Object.keys(slot).sort()).toEqual(['colour', 'family', 'tag'])
  })

  it('`sidebarGroups` keys and colours by the raw tag and labels it decoded', () => {
    const groups = sidebarGroups(CORPUS, { [LANA]: '#5555ff' }, new Map())
    const chip = groups.flatMap((group) => group.chips).find((c) => c.tag === LANA)
    expect(chip).toBeDefined()
    expect(chip!.tag).toBe(LANA)
    // The SIDEBAR label is `tagDisplayName`: decoded, THEN prettified — the
    // underscores collapse and the trailing qualifier goes, which is what this
    // chip has always done (`geulimykun_(skkbyunea413)` → `geulimykun`). The tile
    // deliberately does NOT prettify (§4); the two surfaces differ and that
    // difference is the pre-existing contract, not something this change invented.
    expect(chip!.label).toBe("lana's mother")
    // The colour lookup key is the identity too, not the label.
    expect(chip!.colour).toBe('#5555ff')
  })

  it('the sidebar chip filters on the RAW key and paints the decoded label', async () => {
    // Mounted: the two halves of `tagDisplayName` have to be exercised on the
    // surface that consumes them. A grep of the template proves the binding was
    // WRITTEN; this proves the click sends the raw DB key (the string a filter
    // runs on) while the reader sees the decoded, prettified label.
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useGalleryStore()
    store.$patch({ items: [ENTITY_ROW] as never })
    const wrapper = mount(GallerySidebar, { global: { plugins: [pinia] } })

    const chip = wrapper
      .findAll('[data-testid="sidebar-chip"]')
      .find((c) => c.attributes('data-tag') === LANA)
    expect(chip, 'the escaped key must be the chip identity').toBeDefined()
    expect(chip!.text()).toContain("lana's mother")

    await chip!.trigger('click')
    expect(store.selectedTags).toEqual([LANA])

    // …and the tile keys its `v-for` on the identity for the same reason: a
    // second escaped key paints a second chip rather than collapsing into one.
    expect(paintedText(mountTile(FOUR_ROW))).toHaveLength(4)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · `tagDisplayName` — the decode is ADDITIVE, the rest is unchanged
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag labels · the qualifier handling survives the decode', () => {
  it('a plain tag still collapses underscores and drops the trailing qualifier', () => {
    expect(tagDisplayName('geulimykun_(skkbyunea413)')).toBe('geulimykun')
    expect(tagDisplayName('reiko_kaneko')).toBe('reiko kaneko')
    // A tag that IS nothing but a qualifier keeps a non-empty label.
    expect(tagDisplayName('_(series)')).toBe('(series)')
  })

  it('an escaped tag decodes AND keeps the qualifier rule intact', () => {
    // Decoding runs FIRST, so the qualifier the rule matches is the qualifier the
    // reader is shown: `lana's_mother_(pokemon)` → `lana's mother`.
    expect(tagDisplayName(LANA)).toBe("lana's mother")
    expect(tagDisplayName(FRIEREN)).toBe("frieren beyond journey's end")
    // And a tag whose only content is an escape still renders something.
    expect(tagDisplayName('&#039;')).toBe("'")
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · WHAT THE TILE PAINTS
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag labels · the tile paints decoded text', () => {
  it('an escaped tag paints its DECODED label, qualifier and underscores intact', () => {
    // The tile's label is the key with its entities resolved — NOT
    // `tagDisplayName`. The underscores and the `(pokemon)` qualifier are part of
    // what this strip has always painted verbatim; prettifying them here would be
    // a second, unrequested transform.
    const text = paintedText(mountTile(ENTITY_ROW))
    expect(text).toContain("lana's_mother_(pokemon)")
    expect(text).toContain("frieren_beyond_journey's_end")
    expect(text.join(' ')).not.toContain('&#039;')
    expect(text.join(' ')).not.toContain('&amp;')
  })

  it('a plain tag paints EXACTLY the key it always painted', () => {
    expect(paintedText(mountTile(LONG_ROW))).toEqual([SONO, KONO])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 5 · NO DECLARATION IN EITHER SHEET CAN SHORTEN A LABEL
 * ═══════════════════════════════════════════════════════════════════ */

const SHEETS = [
  { name: 'tile', css: TILE_CSS },
  { name: 'sidebar', css: SIDEBAR_CSS },
] as const

describe('contract snapshot: the sheets cannot ellipsize a tag', () => {
  // A stylesheet is the artefact here: `text-overflow` / `overflow` / `-webkit-line-clamp`
  // have no DOM behaviour and `getComputedStyle` is `''` under this config, so
  // "the declaration is absent" is the only assertion available — and it is the
  // right one, because a wrapping chip is what the reader gets.
  for (const sheet of SHEETS) {
    it(`${sheet.name} .gv-chip has no truncation mechanism at all`, () => {
      const chip = cssBlock(sheet.css, '.gv-chip')
      expect(chip).not.toBe('')
      expect(declaration(chip, 'text-overflow')).toBeNull()
      expect(declaration(chip, '-webkit-line-clamp')).toBeNull()
      // `overflow: hidden` was only ever the other half of the ellipsis; with the
      // ellipsis gone it is pure content loss.
      expect(declaration(chip, 'overflow')).toBeNull()
      // `nowrap` must be stated as `normal`, not merely left out:
      // `corners.css:69` still declares a GLOBAL `.gv-chip { white-space: nowrap }`
      // and it is in the cascade. Silence here would inherit it.
      expect(declaration(chip, 'white-space')).toBe('normal')
      // `anywhere`, not `break-word`: the sidebar chip is a FLEX item whose
      // automatic minimum size is its min-content, so only `anywhere` lets a long
      // unbreakable label shrink into `max-width` and wrap there at all.
      expect(declaration(chip, 'overflow-wrap')).toBe('anywhere')
    })

    it(`${sheet.name} .gv-chip keeps its width constraint — it may not widen its tile`, () => {
      // The constraint MOVED, it did not disappear: the chip still may not be
      // wider than the strip it sits in. What changed is that reaching the limit
      // now produces a second line instead of a missing character.
      expect(declaration(cssBlock(sheet.css, '.gv-chip'), 'max-width')).toBe('100%')
    })
  }

  /* The chip's own geometry (`12px` / `400` / `2px 6px` / `4px`, the `5px` right
   * margin that makes the rendered pitch 6px, and `chipBox === rowHeight`) lives in
   * `GalleryTileChipSidebarGeometry.test.ts`, which asserts it against the SIDEBAR's
   * own sheet — the reference. It was duplicated here to keep the label-length
   * argument visible; a second copy of an equality is a second thing to drift, and
   * the argument is prose, not an assertion. What is unique to THIS suite is the row
   * below: the density ladder may change the TYPE and nothing else. */

  it('density `s` still shrinks the TYPE, never the content', () => {
    const base = Number.parseFloat(declaration(cssBlock(TILE_CSS, '.gv-chip'), 'font-size') ?? '')
    const narrow = Number.parseFloat(
      declaration(cssBlock(TILE_CSS, ".gv-tile[data-density='s'] .gv-chip"), 'font-size') ?? '',
    )
    expect(narrow).toBeGreaterThan(0)
    expect(narrow).toBeLessThan(base)
  })

  it('no density-scoped rule reintroduces a one-line budget of its own', () => {
    // The base `.gv-chip` is asserted above; this is the other place a budget can
    // hide. A density override that re-added `nowrap` or `overflow: hidden` would
    // satisfy the base row and still cut the label at the densities the owner
    // measured — so the absence is asserted at each of them.
    for (const density of ['s', 'm', 'l'] as const) {
      const chip = cssBlock(TILE_CSS, `.gv-tile[data-density='${density}'] .gv-chip`)
      expect(declaration(chip, 'text-overflow'), density).toBeNull()
      expect(declaration(chip, 'white-space'), density).not.toBe('nowrap')
      expect(declaration(chip, 'overflow'), density).toBeNull()
    }
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 6 · DENSITIES `s` AND `m` PAINT THE WHOLE LABEL
 * ═══════════════════════════════════════════════════════════════════ */

describe('tag labels · 160px and 220px paint every tag whole', () => {
  const DENSITIES: readonly Density[] = ['s', 'm']

  for (const density of DENSITIES) {
    it(`density ${density} paints all four slots and their full decoded text`, () => {
      // The acceptance case, at the two densities the owner measured: a 160px tile
      // has 148px of inner width after `.gv-meta`'s 6px padding, and
      // `kono_subarashii_sekai_ni_shukufuku_wo!` alone is wider than that. It must
      // wrap onto a second line and be READ IN FULL, not clipped at the edge.
      const text = paintedText(mountTile(FOUR_ROW, { density }))
      expect(text).toHaveLength(4)
      expect(text).toContain("lana's_mother_(pokemon)")
      expect(text).toContain("frieren_beyond_journey's_end")
      expect(text).toContain(KONO)
      expect(text).toContain(SONO)
    })
  }
})

/* ═══════════════════════════════════════════════════════════════════
 * 7 · THE PACKER STILL RESERVES WHAT THE TILE PAINTS
 * ═══════════════════════════════════════════════════════════════════ */

const ROW = GALLERY_CHIP_ROW_HEIGHT

describe('tag labels · a wrapped chip is a TALLER chip, and the wall reserves it', () => {
  it('the tile paints the measured strip height and grows its box by the same', () => {
    // Three rows is what a wrapped `kono_subarashii_sekai_ni_shukufuku_wo!`
    // produces at 160px. Both numbers come from the same measurement, so the box
    // cannot be shorter than the space the packer cleared after it.
    const measured = 3 * ROW
    const wrapper = mountTile(LONG_ROW, { cardStyle: 'below', density: 's', stripHeight: measured })
    const expected = measured + GALLERY_CAPTION_STRIP_MARGIN
    expect(paintedCaptionHeight(wrapper)).toBe(expected)
    expect(wrapper.get('.gv-tile').attributes('style')).toContain(
      `height: ${PLACEMENT.height + expected}px`,
    )
  })

  it('the reservation follows the painted strip, not the chip count', () => {
    // Two rows and three rows of the SAME row reserve differently, and the only
    // thing that can tell them apart is the measurement.
    const two = mountTile(LONG_ROW, { cardStyle: 'below', stripHeight: 2 * ROW })
    const three = mountTile(LONG_ROW, { cardStyle: 'below', stripHeight: 3 * ROW })
    expect(paintedCaptionHeight(three)).toBeGreaterThan(paintedCaptionHeight(two))
  })

  it('contract snapshot: wrapping did not cost the tile its keyboard reveal or its a11y floor', () => {
    // The reveal hangs off `.gv-tile` itself and the chips are content in the
    // accessibility tree; the wrap changed geometry only.
    //
    // `:focus-within`, not `:focus-visible`, since 2026-11-09: the tile is a
    // `<div role="listitem">` now (its picture is a `<button>` of its own), and a
    // div can never match `:focus-visible`. The container-level question is "is a
    // keyboard user standing on any control of this tile" — the picture button or
    // a chip — which is exactly what `:focus-within` asks and what the picture
    // button being a real control makes reachable.
    //
    // Both claims are stylesheet claims and cannot be mounted: happy-dom has no
    // cascade, so a `:focus-within` reveal and an inherited `visibility` are
    // invisible to it. The chips staying in the tree is what the rule below
    // guarantees, and it is the reason the reveal needs no second copy.
    expect(TILE_CSS).toMatch(/\.gv-tile\[data-card-style='simple'\]:focus-within \.gv-meta/)
    expect(cssBlock(TILE_CSS, '.gv-chips')).not.toMatch(/display:\s*none|visibility:\s*hidden/)
  })
})
