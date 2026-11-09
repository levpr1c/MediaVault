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

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount } from '@vue/test-utils'

import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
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

const TILE = readUi('GalleryTile.vue')
const TILE_CSS = stripComments(TILE)
const TILE_CODE = stripSfcComments(TILE).replace(/<!--[\s\S]*?-->/g, '')
const SIDEBAR = readUi('GallerySidebar.vue')
const SIDEBAR_CSS = stripComments(readUi('GallerySidebar.css'))
/** `corners.css` — the GLOBAL `.gv-chip`, i.e. `static/css/base.css:241` verbatim. */
const CORNERS_CHIP_CSS = stripComments(
  readFileSync(join(import.meta.dirname, '..', 'mediavault', 'corners.css'), 'utf8'),
)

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

  it('the decoder is SAFE: plain text out, and no HTML sink anywhere near it', () => {
    // `v-html` would make a decoded label an injection surface, and the tag
    // column is scraped. Text interpolation is the whole guarantee.
    expect(decodeTagEntities('&lt;img src=x onerror=alert(1)&gt;')).toBe('<img src=x onerror=alert(1)>')
    expect(TILE_CODE).not.toContain('v-html')
    expect(stripSfcComments(SIDEBAR)).not.toContain('v-html')
    // And the tile renders through interpolation, not through a directive.
    expect(TILE_CODE).toMatch(/\{\{ chip\.label \}\}/)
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

  it('the sidebar chip filters on `chip.tag` and renders `chip.label`', () => {
    const template = SIDEBAR.slice(SIDEBAR.indexOf('<template'), SIDEBAR.lastIndexOf('</template>'))
    expect(template).toMatch(/:data-tag="chip\.tag"/)
    // The click still hands the RAW key to the store — it goes through
    // `onChipClick` since 2026-11-09 (the click also marks the tag for the shared
    // search selection), and that handler passes `tag` straight to `store.toggleTag`.
    expect(template).toMatch(/@click="onChipClick\(chip\.tag\)"/)
    expect(SIDEBAR).toMatch(/function onChipClick\(tag: string\)[\s\S]{0,200}store\.toggleTag\(tag\)/)
    expect(template).toMatch(/\{\{ chip\.label \}\}/)
    // The tile keys its `v-for` on the identity for the same reason.
    expect(TILE_CODE).toMatch(/:key="chip\.tag"/)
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

describe('tag labels · the sheets cannot ellipsize a tag', () => {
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

  it('the tile chip is the SIDEBAR chip — same geometry, so a tag cannot be lost to width', () => {
    // STALE-PIN REWRITE, 2026-10-14, the OWNER'S REVERSAL. This row has now been
    // rewritten twice and both premises are recorded, because they are the reason
    // the current values are the ones that matter:
    //
    //   v1 pinned legacy's tile-level cap `font-size: 10px` / `margin: 0 2px 0 0`
    //      (`mediavault.css:133-135` and `:131`). The owner sent the gallery back
    //      to the vision2f pill (`.v2c-chip`, `HomeVision2f.vue:636-648`).
    //   v2 pinned that pill: `4px 12px` / `11px` / `600` / `0.04em` / `20px` /
    //      `0 10px 0 0`. The owner then REJECTED it: «теги делай не pills, а как в
    //      сайдбаре» and «всё равно место не хватает».
    //   v3 — this one — pins the SIDEBAR's chip, which is `corners.css:60-71`'s
    //      verbatim reproduction of `static/css/base.css:241`'s `.tag-chip`:
    //      `2px 6px` / `12px` / `500` / `4px`, at the sidebar's rendered 6px pitch
    //      (`GallerySidebar.css:409-412`: `gap: 4px` plus `margin: 1px` a side),
    //      which is why the right margin is `5px` and not `1px` — this strip is a
    //      block of inline-blocks, so the flex `gap` has no row to live on.
    //
    // This row is the ONE that matters for THIS suite, and that is why it moved with
    // the owner rather than being left alone: the whole file exists because
    // `kono_subarashii_sekai_ni_shukufuku_wo!` (~150px of text) has to survive a
    // 148px content box at density `s`. The pill spent 24px of horizontal padding
    // and a 10px pitch on a 160px tile; the sidebar's chip spends 12px and 6px,
    // which is the ~22px per chip that lets a SECOND long chip fit on the line
    // instead of wrapping — or, at worst, wraps with a caption the measurement
    // already accounts for.
    //
    // `GalleryTileChipSidebarGeometry.test.ts` owns the geometry and asserts it
    // against the sidebar's own sheet; this row keeps the values visible here,
    // where the label-length argument lives.
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(declaration(chip, 'font-size')).toBe('12px')
    expect(declaration(chip, 'font-weight')).toBe('400')
    expect(declaration(chip, 'padding')).toBe('2px 6px')
    expect(declaration(chip, 'border-radius')).toBe('4px')
    expect(declaration(chip, 'margin')).toBe('1px 5px 1px 1px')
    // …and against the reference's OWN declarations, so the two chips cannot
    // drift. Padding and type come from `corners.css` (the global `.gv-chip`) and
    // the radius from the sidebar's own sheet, which restates it; asking the wrong
    // sheet for either returns `null` and would compare `null` to `null`.
    expect(declaration(chip, 'padding')).toBe(
      declaration(cssBlock(CORNERS_CHIP_CSS, '.gv-chip'), 'padding'),
    )
    expect(declaration(chip, 'font-size')).toBe(
      declaration(cssBlock(CORNERS_CHIP_CSS, '.gv-chip'), 'font-size'),
    )
    expect(declaration(chip, 'border-radius')).toBe(
      declaration(cssBlock(SIDEBAR_CSS, '.gv-chip'), 'border-radius'),
    )
    expect(declaration(chip, 'font-weight')).toBe(
      declaration(cssBlock(SIDEBAR_CSS, '.gv-chip'), 'font-weight'),
    )
    // The height contract, asserted against the sheets rather than as a number
    // someone remembered to update in two places. It is TWO relations now, because
    // the strip's row pitch and the chip's own box became separate declarations on
    // 2026-10-27 (owner: the tags overlapped):
    //   · `.gv-chips`'s `line-height` IS the row pitch — `GALLERY_CHIP_ROW_HEIGHT`;
    //   · the chip's margin box, `12 + 2 + 2 + 1 + 1 = 18`, must FIT inside one
    //     row, because a chip taller than its row is the overlap itself.
    const pad = 2 * Number.parseFloat(declaration(chip, 'padding')!.split(' ')[0]!)
    const margin = Number.parseFloat(declaration(chip, 'margin')!)
    const chipBox = Number.parseFloat(declaration(chip, 'line-height')!) + pad + margin * 2
    expect(chipBox).toBe(18)
    expect(chipBox).toBeLessThanOrEqual(GALLERY_CHIP_ROW_HEIGHT)
    expect(Number.parseFloat(declaration(cssBlock(TILE_CSS, '.gv-chips'), 'line-height')!)).toBe(
      GALLERY_CHIP_ROW_HEIGHT,
    )
    expect(declaration(chip, 'display')).toBe('inline-block')
  })

  it('density `s` still shrinks the TYPE, never the content', () => {
    const base = Number.parseFloat(declaration(cssBlock(TILE_CSS, '.gv-chip'), 'font-size') ?? '')
    const narrow = Number.parseFloat(
      declaration(cssBlock(TILE_CSS, ".gv-tile[data-density='s'] .gv-chip"), 'font-size') ?? '',
    )
    expect(narrow).toBeGreaterThan(0)
    expect(narrow).toBeLessThan(base)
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
      // No density-scoped rule reintroduces a one-line budget of its own.
      const chip = cssBlock(TILE_CSS, `.gv-tile[data-density='${density}'] .gv-chip`)
      expect(declaration(chip, 'text-overflow')).toBeNull()
      expect(declaration(chip, 'white-space')).not.toBe('nowrap')
      expect(declaration(chip, 'overflow')).toBeNull()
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

  it('wrapping did not cost the tile its keyboard reveal or its a11y floor', () => {
    // The reveal hangs off `.gv-tile` itself and the chips are content in the
    // accessibility tree; the wrap changed geometry only.
    //
    // `:focus-within`, not `:focus-visible`, since 2026-11-09: the tile is a
    // `<div role="listitem">` now (its picture is a `<button>` of its own), and a
    // div can never match `:focus-visible`. The container-level question is "is a
    // keyboard user standing on any control of this tile" — the picture button or
    // a chip — which is exactly what `:focus-within` asks and what the picture
    // button being a real control makes reachable.
    expect(TILE_CSS).toMatch(/\.gv-tile\[data-card-style='simple'\]:focus-within \.gv-meta/)
    expect(cssBlock(TILE_CSS, '.gv-chips')).not.toMatch(/display:\s*none|visibility:\s*hidden/)
  })
})
