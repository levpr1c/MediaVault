/**
 * The gallery tile's FIXED FOUR-SLOT tag strip, as it is actually RENDERED —
 * the wiring half of `GalleryPriorityTags.test.ts`, which proves the pure picker
 * and never touches a DOM.
 *
 * ── WHY A SECOND SUITE AND NOT A THIRD BLOCK IN THE PICKER'S ──────────────────
 * `GalleryPriorityTags.test.ts` answers "which tags". This one answers "what the
 * tile does with them": the RENDER ORDER, the CSS line budget, and the height
 * `below` hands the packer. Those three are exactly the places a refactor can
 * leave the picker correct and still ship a tile that lies — a strip whose chips
 * are in CSV order again, a clamp that truncates the fourth tag, or a caption
 * whose reserved height is one constant while its painted height is not.
 *
 * ── THE TAXONOMY IS SEEDED OVER THE REAL FETCH ────────────────────────────────
 * `pickPriorityTags` takes the family map as a PARAMETER and the picker's suite
 * passes one. The TILE does not: it makes the two-argument call, so the family
 * map comes from the module cache — and only `ensureCategoryMap()` fills that.
 * Left alone the cache is empty, every tag merges into `general`
 * (`use-gallery-sidebar-groups.ts`'s own merge), and the tile would render one
 * popular chip while every ordering assertion here passed vacuously. So `fetch`
 * is stubbed at the seam and the real loader runs, exactly as it does in the
 * browser.
 *
 * ── WHY `0/0` IS THE INTERESTING ROW ─────────────────────────────────────────
 * All 85 videos in the live corpus are `0/0` and the column default is `0`, so
 * UNKNOWN is the common case, not an edge one. `orientationOf` returns
 * `undefined` for it, and the strip has to fall back to the two-line budget: a
 * `landscape` answer would assert a frame the row never carried, and a one-line
 * budget at density `s` would drop two of the four tags.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mount, type VueWrapper } from '@vue/test-utils'

import { cssBlock, declaration, readUi, stripComments, stripSfcComments } from './galleryCss'
import GalleryTile from '../mediavault/views/gallery/ui/GalleryTile.vue'
import { ensureCategoryMap } from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import {
  ensureTagCounts,
  pickPriorityTags,
  resetPriorityTags,
} from '../mediavault/views/gallery/ui/use-gallery-priority-tags'
import {
  GALLERY_BELOW_CAPTION_HEIGHT,
  GALLERY_CAPTION_GUTTER,
  GALLERY_CHIP_ROW_HEIGHT,
  galleryCaptionHeight,
  galleryCaptionLines,
  galleryCaptionLinesFor,
  galleryChipLines,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'
import {
  WALL_GAP,
  computeMasonry,
  extraHeightAt,
} from '../mediavault/views/gallery/core/layout/masonry'
import type { Placement } from '../mediavault/views/gallery/core/layout/masonry'
import type { Density, GalleryFile, MediaType } from '../mediavault/views/gallery/core/types'
import { GALLERY_STYLE_MODES } from '../shared/galleryCardStyle'
import type { GalleryStyleMode } from '../shared/galleryCardStyle'

const TILE = readUi('GalleryTile.vue')
const TILE_CSS = stripComments(TILE)
const TILE_SOURCE = stripSfcComments(TILE)
/**
 * …and HTML comments too, for the two ABSENCE assertions that name the literals
 * they forbid. `stripSfcComments` strips `/* *\/` blocks and whole-line `//` runs
 * but not `<!-- -->`, and this suite's comments quote their own subject — the
 * `isVideo` census and the `▶` ban both live in paragraphs that spell the string
 * they are checking for. Asserting over raw source would find the forbidden token
 * in the sentence forbidding it, which is the reason `galleryCss.ts` strips
 * comments before every absence check in the first place.
 */
const TILE_CODE = stripSfcComments(TILE).replace(/<!--[\s\S]*?-->/g, '')

/* ── the taxonomy, as `/api/categories` serves it ─────────────────────── */

const CAT_MAP = {
  shexyo: 'artist',
  guyeddon: 'artist',
  bleach: 'copyright',
  inoue_orihime: 'character',
  orihime_kanou: 'character',
} as const

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ cat_map: CAT_MAP }) })),
  )
  resetPriorityTags()
  // Seeded once per test rather than per mount, so the PURE calls below — the
  // ones that never render a tile — see the same taxonomy a mounted tile does.
  await ensureCategoryMap()
  ensureTagCounts(CORPUS)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ── fixtures ────────────────────────────────────────────────────────── */

/** The 277px-wide portrait tile the `below` suite measured in the browser. */
const PLACEMENT: Placement = { index: 0, x: 0, y: 0, width: 277, height: 199, column: 0 }

interface RowSpec {
  readonly tags: string
  /** `[width, height]`; `[0, 0]` is the live corpus's unknown case. */
  readonly size?: readonly [number, number]
  readonly type?: MediaType
}

const PORTRAIT: readonly [number, number] = [1000, 1500]
const LANDSCAPE: readonly [number, number] = [1920, 1080]

function row(name: string, spec: RowSpec): GalleryFile {
  return {
    path: `gallery/${name}`,
    name,
    tags: spec.tags,
    type: spec.type ?? 'image',
    width: spec.size?.[0] ?? PORTRAIT[0],
    height: spec.size?.[1] ?? PORTRAIT[1],
    mtime: 1_700_000_000,
    source_site: null,
    fetched: true,
  }
}

const FULL_TAGS = 'shexyo,bleach,inoue_orihime,1girl,1girls,3d,absurdres,big_breasts'

/** Every slot filled, plus the general crowd the popular slot ranks. */
const FULL_ROW = row('full.jpg', { tags: FULL_TAGS })
/** No artist: three slots, and the general crowd must not slide up a place. */
const NO_ARTIST = row('no-artist.jpg', { tags: 'bleach,inoue_orihime,1girl,big_breasts' })
/** Identity only — nothing for the popular slot, and nothing to backfill with. */
const NO_GENERAL = row('no-general.jpg', { tags: 'shexyo,bleach,inoue_orihime' })
/** ~96% of the live corpus carries nothing but the META tag. */
const META_ONLY = row('meta.jpg', { tags: 'photo' })

/** Library counts so `big_breasts` (7) beats `1girl` (5) beats the rest (1). */
const CORPUS: readonly GalleryFile[] = [
  FULL_ROW,
  NO_ARTIST,
  NO_GENERAL,
  META_ONLY,
  ...Array.from({ length: 6 }, (_, i) => row(`b-${i}.jpg`, { tags: 'big_breasts' })),
  ...Array.from({ length: 2 }, (_, i) => row(`g-${i}.jpg`, { tags: '1girl' })),
  ...Array.from({ length: 2 }, (_, i) => row(`k-${i}.jpg`, { tags: 'orihime_kanou,1girl' })),
]

const CATEGORIES: Record<string, string> = {
  shexyo: '#ff5555',
  bleach: '#55ff55',
  inoue_orihime: '#5555ff',
  big_breasts: '#ffff55',
}

async function mountTile(
  item: GalleryFile,
  overrides: {
    cardStyle?: GalleryStyleMode
    density?: Density
    categories?: Record<string, string>
  } = {},
): Promise<VueWrapper> {
  return mount(GalleryTile, {
    attachTo: document.body,
    props: {
      item,
      placement: PLACEMENT,
      fit: 'cover',
      priority: false,
      categories: CATEGORIES,
      ...overrides,
    },
  })
}

/** The rendered strip, as `{ tag, colour }` in DOM order. */
function renderedChips(wrapper: VueWrapper): { tag: string; colour: string }[] {
  return wrapper.get('.gv-chips').findAll('.gv-chip').map((chip) => ({
    tag: chip.text(),
    colour: /--gv-meta-colour:\s*([^;]+)/.exec(chip.attributes('style') ?? '')?.[1]?.trim() ?? '',
  }))
}

function tileAttr(wrapper: VueWrapper, name: string): string | undefined {
  return wrapper.get('.gv-tile').attributes(name)
}

/* ── 1 · THE FOUR SLOTS, IN THE FIXED ORDER ──────────────────────────── */

describe('priority tags · the strip renders artist, copyright, character, popular', () => {
  it('renders exactly the four slots, in that order, and nothing from the crowd', async () => {
    const chips = renderedChips(await mountTile(FULL_ROW))
    expect(chips.map((c) => c.tag)).toEqual([
      'shexyo', // artist
      'bleach', // copyright
      'inoue_orihime', // character
      'big_breasts', // the most POPULAR general tag on the post
    ])
    // `1girl`, `1girls`, `3d`, `absurdres` are on the row and are deliberately
    // NOT rendered: the strip is four NAMED slots, not the first four tags.
    for (const crowd of ['1girl', '1girls', '3d', 'absurdres']) {
      expect(chips.map((c) => c.tag)).not.toContain(crowd)
    }
  })

  it('colours each slot by FAMILY TOKEN, with the server hex as the fallback', async () => {
    const chips = renderedChips(await mountTile(FULL_ROW))
    // Token first, hex as its fallback — the exact form
    // `mediavault/style.css:96` documents for consumers of `--cat-*`.
    expect(chips[0]?.colour).toBe('var(--cat-artist, #ff5555)')
    expect(chips[1]?.colour).toBe('var(--cat-copyright, #55ff55)')
    expect(chips[2]?.colour).toBe('var(--cat-character, #5555ff)')
    expect(chips[3]?.colour).toBe('var(--cat-general, #ffff55)')
  })

  it('a tag the server did not colour still resolves, through its family token', async () => {
    // The whole point of putting the token first: an uncategorised tag is still
    // a general tag and `--cat-general` exists. No colour is invented, and no
    // chip is dropped because the map had no entry.
    const chips = renderedChips(await mountTile(FULL_ROW, { categories: {} }))
    expect(chips.map((c) => c.tag)).toEqual([
      'shexyo',
      'bleach',
      'inoue_orihime',
      'big_breasts',
    ])
    // The fallback names a colour only for a family the token layer does not
    // cover, and it is the chip's own neutral rather than a fabricated one.
    expect(chips[0]?.colour).toBe('var(--cat-artist, white)')
  })
})

/* ── 2 · A MISSING SLOT IS NOT BACKFILLED ────────────────────────────── */

describe('priority tags · a missing slot renders nothing and is never backfilled', () => {
  it('a post with no artist renders THREE chips, not four', async () => {
    const chips = renderedChips(await mountTile(NO_ARTIST))
    expect(chips).toHaveLength(3)
    expect(chips.map((c) => c.tag)).toEqual(['bleach', 'inoue_orihime', 'big_breasts'])
  })

  it('the popular tag stays in ITS slot — it never slides up into the empty one', async () => {
    const chips = renderedChips(await mountTile(NO_ARTIST))
    // The exact failure this guards: `big_breasts` rendered first because the
    // artist slot was vacant. It is last, and it is still a `--cat-general`.
    expect(chips[0]?.tag).toBe('bleach')
    expect(chips.at(-1)?.colour).toBe('var(--cat-general, #ffff55)')
  })

  it('a post with no general tag renders its identity slots only — never padded out', async () => {
    const chips = renderedChips(await mountTile(NO_GENERAL))
    expect(chips.map((c) => c.tag)).toEqual(['shexyo', 'bleach', 'inoue_orihime'])
    expect(chips).toHaveLength(3)
  })

  it('a META-only post renders an EMPTY strip and reserves no caption row', async () => {
    const wrapper = await mountTile(META_ONLY, { cardStyle: 'below' })
    expect(wrapper.get('.gv-chips').findAll('.gv-chip')).toHaveLength(0)
    // Nothing is painted, so nothing is reserved — and `extraHeightAt` agrees.
    expect(tileAttr(wrapper, 'data-chip-lines')).toBe('0')
    expect(galleryCaptionLinesFor('m', META_ONLY)).toBe(0)
    expect(extraHeightAt([galleryCaptionHeight(galleryCaptionLinesFor('m', META_ONLY))], 0)).toBe(0)
  })
})

/* ── 3 · THE LINE BUDGET IS DECLARATIVE ──────────────────────────────── */

// STALE-TITLE REWRITE, 2026-10-14: was "the line budget is carried as data, not
// computed in CSS". It is no longer carried to CSS at all — the clamp that read
// `data-chip-lines` was inert (computed `display` of `.gv-chips` is `flow-root`,
// not `-webkit-box`) and has been removed with it. What the attribute carries now
// is the PRE-MEASURE ESTIMATE, which `captionHeight` falls back to before the
// `ResizeObserver` has said anything. `GalleryUiCaptionMeasure.test.ts` owns the
// measured half.
describe('priority tags · the line budget is an ESTIMATE, published as data', () => {
  it('the tile publishes density, orientation and the resulting line count', async () => {
    const wrapper = await mountTile(FULL_ROW, { density: 'm' })
    expect(tileAttr(wrapper, 'data-density')).toBe('m')
    expect(tileAttr(wrapper, 'data-orientation')).toBe('portrait')
    expect(tileAttr(wrapper, 'data-chip-lines')).toBe('2')
  })

  it('the budget table: density `s` follows orientation, `m` and `l` do not', () => {
    expect(galleryChipLines('s', 'portrait', 4)).toBe(2)
    expect(galleryChipLines('s', 'landscape', 4)).toBe(1)
    expect(galleryChipLines('m', 'landscape', 4)).toBe(2)
    // `l` is the case the task calls out: four tags fit on one 300px line, so
    // "two lines" would paint a second, empty row of plate under every tile.
    expect(galleryChipLines('l', 'landscape', 4)).toBe(1)
    expect(galleryChipLines('l', 'portrait', 4)).toBe(1)
  })

  it('UNKNOWN orientation falls back to the portrait budget, never to landscape', async () => {
    // `0/0` is unknown, not square and not landscape — every video row in the
    // live corpus, and every row PIL could not measure. The contract is that
    // unknown resolves like portrait at every density and every slot count, which
    // is what keeps the `s`-density landscape answer (one line) out of it.
    const densities: readonly Density[] = ['s', 'm', 'l']
    for (const density of densities) {
      for (const slots of [1, 2, 3, 4]) {
        expect(galleryChipLines(density, undefined, slots), `${density}/${slots}`).toBe(
          galleryChipLines(density, 'portrait', slots),
        )
        expect(galleryChipLines(density, undefined, slots), `${density}/${slots}`).toBe(
          galleryChipLines(density, 'square', slots),
        )
      }
    }
    expect(galleryChipLines('s', 'landscape', 4)).toBe(1)
    expect(galleryChipLines('s', undefined, 4)).toBe(2)

    const unknown = await mountTile(row('v.jpg', { tags: FULL_TAGS, size: [0, 0] }), { density: 's' })
    expect(tileAttr(unknown, 'data-orientation')).toBe('unknown')
    expect(tileAttr(unknown, 'data-chip-lines')).toBe('2')
  })

  it('`l` renders ONE line for four tags — the budget is a cap, not a block', async () => {
    // Four chips fit on one 300px line, so painting two rows would leave a band
    // of empty plate under every tile at the widest density.
    expect(galleryChipLines('l', 'portrait', 4)).toBe(1)
    expect(galleryChipLines('l', 'portrait', 1)).toBe(1)
    expect(tileAttr(await mountTile(FULL_ROW, { density: 'l' }), 'data-chip-lines')).toBe('1')
  })

  it('THE SHEET CLAIMS NOTHING — the strip is measured, not clamped', () => {
    // STALE-PIN REWRITE, 2026-10-14. This row read the `[data-chip-lines='1'|'2']`
    // rules and asserted their `-webkit-line-clamp` against the data attribute,
    // and it was ALREADY guarding an inert declaration: measured in Chromium,
    // the computed `display` of `.gv-chips` is `flow-root`, not `-webkit-box`, so
    // the clamp counted nothing while `overflow: hidden` cropped the surplus —
    // 66/90 tiles clipped at `s`, 42/90 at `m`, 69/90 at `l`, worst case one of
    // four chips visible.
    //
    // The owner's rule is that content is never dropped, and a clamp drops
    // content by design. So the clamp is gone rather than repaired, and the
    // invariance this row actually protected — "what is painted and what is
    // reserved are one number" — now holds through the MEASUREMENT instead.
    // `GalleryUiCaptionMeasure.test.ts` owns that half.
    const strip = cssBlock(TILE_CSS, '.gv-chips')
    expect(declaration(strip, '-webkit-line-clamp')).toBeNull()
    expect(declaration(strip, '-webkit-box-orient')).toBeNull()
    expect(declaration(strip, 'display')).toBe('block')
    // No declared height at all: a box sized by anything other than its content
    // could not be measured into the reservation.
    expect(declaration(strip, 'height')).toBeNull()
    expect(declaration(strip, 'max-height')).toBeNull()
    expect(declaration(strip, 'overflow')).toBe('hidden')
  })

  it('the strip carries no per-line-count rule — there is no second spellings', () => {
    // The two `[data-chip-lines='n'] .gv-chips` rules are gone with the clamp.
    // Asserting their ABSENCE is the pin: a clamp re-introduced under a new
    // selector would read like a guarantee and crop the fourth tag again.
    expect(TILE_CSS).not.toMatch(/\[data-chip-lines='\d'\]\s*\.gv-chips/)
    expect(TILE_CSS).not.toMatch(/-webkit-line-clamp/)
    // …and `data-chip-lines` itself survives, because it is the PRE-MEASURE
    // estimate the tile falls back to, not a clamp target.
    expect(TILE).toMatch(/:data-chip-lines="captionLines"/)
    expect(TILE_CSS).not.toContain('.gv-strip')
  })

  it('density `s` shrinks the CHIP type, and still renders all four', async () => {
    // Measured at 160px: 148px of inner width after `.gv-meta`'s 6px padding.
    // Two `inoue_orihime`-length chips are ~75px each at 10px type (152px, over
    // the line) and ~68px at 9px (139px, under it). The CONTENT is never dropped;
    // the type is. Dropping it the other way — an ellipsis, or `nowrap` — is
    // what the previous strip did.
    const base = Number.parseFloat(declaration(cssBlock(TILE_CSS, '.gv-chip'), 'font-size') ?? '')
    const narrow = Number.parseFloat(
      declaration(cssBlock(TILE_CSS, ".gv-tile[data-density='s'] .gv-chip"), 'font-size') ?? '',
    )
    expect(narrow).toBeGreaterThan(0)
    expect(narrow).toBeLessThan(base)

    const wrapper = await mountTile(FULL_ROW, { density: 's' })
    expect(renderedChips(wrapper)).toHaveLength(4)
    expect(tileAttr(wrapper, 'data-chip-lines')).toBe('2')
  })
})

/* ── 4 · `below` RESERVES A PER-ITEM HEIGHT ───────────────────────────── */

describe('priority tags · `below` reserves a height computed from (density, orientation)', () => {
  it('a 2-line portrait tile reserves MORE than a 1-line landscape tile', () => {
    // m + portrait → 2 lines; s + landscape → 1.
    const portrait = galleryCaptionLinesFor('m', FULL_ROW)
    const landscape = galleryCaptionLinesFor('s', row('l.jpg', { tags: FULL_TAGS, size: LANDSCAPE }))
    expect(portrait).toBe(2)
    expect(landscape).toBe(1)
    expect(galleryCaptionHeight(portrait)).toBeGreaterThan(galleryCaptionHeight(landscape))
    // One line is exactly the constant that shipped, so a single-line tile packs
    // bit-for-bit as it did before this change.
    expect(galleryCaptionHeight(1)).toBe(GALLERY_BELOW_CAPTION_HEIGHT)
  })

  it('the reserved height IS the painted height — the sheet is pinned to the module', () => {
    // `.gv-chips`' own `line-height` is the row height, so the two numbers are
    // asserted against each other rather than against a prose claim about them.
    expect(declaration(cssBlock(TILE_CSS, '.gv-chips'), 'line-height')).toBe(`${GALLERY_CHIP_ROW_HEIGHT}px`)
    expect(GALLERY_CHIP_ROW_HEIGHT + GALLERY_CAPTION_GUTTER).toBe(GALLERY_BELOW_CAPTION_HEIGHT)
    expect(galleryCaptionHeight(2)).toBe(GALLERY_BELOW_CAPTION_HEIGHT + GALLERY_CHIP_ROW_HEIGHT)
    expect(galleryCaptionHeight(0)).toBe(0)
  })

  it('the tile PAINTS the height the grid RESERVES, from the same constants', async () => {
    const wrapper = await mountTile(FULL_ROW, { cardStyle: 'below', density: 'm' })
    const meta = wrapper.get('.gv-meta').attributes('style') ?? ''
    const box = wrapper.get('.gv-tile').attributes('style') ?? ''
    expect(meta).toContain(`top: ${PLACEMENT.height}px`)
    expect(meta).toContain(`height: ${galleryCaptionHeight(2)}px`)
    expect(box).toContain(`height: ${PLACEMENT.height + galleryCaptionHeight(2)}px`)
    // …and a one-line tile keeps the old box exactly, so the common case does
    // not repack the wall differently.
    const narrow = await mountTile(row('l.jpg', { tags: FULL_TAGS, size: LANDSCAPE }), {
      cardStyle: 'below',
      density: 's',
    })
    expect(narrow.get('.gv-meta').attributes('style') ?? '').toContain(
      `height: ${GALLERY_BELOW_CAPTION_HEIGHT}px`,
    )
  })

  it('the constant is STILL the single-line minimum, and `extraHeightAt` resolves both kinds', () => {
    // STALE-PIN REWRITE, twice, and both numbers are kept as LITERALS on purpose:
    // a row that reads `GALLERY_BELOW_CAPTION_HEIGHT` proves only that the export
    // still exists, while a literal proves a caption of a given height is the
    // height a reader would measure on the page.
    //
    //   28 → 34 (2026-10-14) — the vision2f pill's `padding: 4px 12px`
    //     (`HomeVision2f.vue:644`) replaced legacy's `1px 5px`, so the reserved row
    //     went 14 → 20 and this derived floor followed it to 34.
    //   34 → 32 (2026-10-14) — the owner rejected the pill («теги делай не pills, а
    //     как в сайдбаре»), so the chip took the sidebar's `padding: 2px 6px` and
    //     `margin: 1px` (`corners.css:60-71` = `base.css:241`) and the reserved row
    //     went 20 → 18: `12 + 2 + 2 + 1 + 1`.
    //
    // The caption is MEASURED (`use-gallery-caption-measure.ts`), so the wall repacks
    // once and converges whichever of these three numbers is live.
    expect(GALLERY_BELOW_CAPTION_HEIGHT).toBe(32)
    expect(galleryCaptionHeight(1)).toBe(32)
    // The array the grid now feeds `extraHeightAt`: a two-line tile beside a
    // one-line tile beside a tile that says nothing.
    const heights = [galleryCaptionHeight(2), galleryCaptionHeight(1), galleryCaptionHeight(0)]
    expect(extraHeightAt(heights, 0)).toBe(galleryCaptionHeight(2))
    expect(extraHeightAt(heights, 1)).toBe(galleryCaptionHeight(1))
    expect(extraHeightAt(heights, 2)).toBe(0)
    expect(extraHeightAt(heights, 9)).toBe(0)
  })

  it('the packer keeps every column clean with a MIXED reservation', () => {
    const items: readonly GalleryFile[] = [
      FULL_ROW, // portrait at `s` → 2
      row('land.jpg', { tags: FULL_TAGS, size: LANDSCAPE }), // landscape at `s` → 1
      META_ONLY, // nothing to say → 0
      NO_ARTIST, // → 2
      row('sq.jpg', { tags: FULL_TAGS, size: [800, 800] }), // square at `s` → 2
      row('vid.jpg', { tags: 'big_breasts', size: [0, 0] }), // unknown → 2
      NO_GENERAL, // → 2
      row('mid.jpg', { tags: 'bleach,big_breasts' }), // → 2
    ]
    const extraHeights = items.map((item) => galleryCaptionHeight(galleryCaptionLinesFor('s', item)))
    const layout = computeMasonry(items.map(() => 1), {
      containerWidth: 904,
      targetWidth: 160,
      gap: WALL_GAP,
      extraHeights,
    })

    // The three kinds really did differ — otherwise the row below proves nothing.
    expect(new Set(extraHeights).size).toBe(3)
    for (let column = 0; column < layout.columns; column += 1) {
      const rows = layout.placements.filter((p) => p.column === column).sort((a, b) => a.y - b.y)
      for (let i = 1; i < rows.length; i += 1) {
        const above = rows[i - 1]!
        const here = rows[i]!
        expect(
          here.y,
          `column ${column} row ${i} must clear the caption reserved above it`,
        ).toBeGreaterThanOrEqual(above.y + above.height + extraHeightAt(extraHeights, above.index))
      }
    }
  })
})

/* ── 5 · VIDEO AND IMAGE SHARE THE CHIP PATH ─────────────────────────── */

describe('priority tags · chip selection never branches on the media type', () => {
  it('a video row and an image row with the same tags resolve the SAME slots', async () => {
    const image = row('i.jpg', { tags: FULL_TAGS })
    const video = row('v2.mp4', { tags: FULL_TAGS, size: [0, 0], type: 'video' })
    // The picker is handed the row and nothing else about it, so the two rows can
    // only answer differently if something upstream consulted `type` — and the
    // tile's `chips` is that picker, unfiltered and uncapped.
    expect(pickPriorityTags(video, CATEGORIES)).toEqual(pickPriorityTags(image, CATEGORIES))
    expect(renderedChips(await mountTile(image))).toHaveLength(4)
  })

  it('the chips AND the reserved rows never read `isVideo` — the type picks the BADGE only', () => {
    // The pre-2026-10-14 tile had TWO media-type branches outside `chips`: a
    // `v-if="isVideo"` / `v-else` ternary that swapped the strip for a `▶ EXT`
    // label, and a `galleryCaptionLines(type, …)` fork that reserved one row for a
    // clip whatever its strip's budget was. Both are gone by owner decision, so
    // `isVideo` must now have exactly two occurrences in the file — its own
    // declaration and the badge's `v-if` — and nothing else may read it.
    //
    // Stated as a whole-file census rather than as two block checks, because a
    // THIRD reader is the regression and a per-block assertion cannot see it.
    const lines = [...TILE_CODE.matchAll(/[^\n]*isVideo[^\n]*/g)].map((m) => (m[0] as string).trim())
    expect(lines).toEqual([
      expect.stringContaining('const isVideo'),
      expect.stringContaining('class="gv-badge"'),
    ])
    expect((TILE_CODE.match(/isVideo/g) ?? []).length).toBe(2)

    const chipsBlock = /const chips = computed[\s\S]*?\n\n/.exec(TILE_CODE)?.[0] ?? ''
    expect(chipsBlock).not.toBe('')
    expect(chipsBlock).not.toContain('isVideo')
    // …and the caption's row count is the strip's row count, passed straight on.
    const captionLine = /[^\n]*const captionLines = computed[^\n]*/.exec(TILE_CODE)?.[0] ?? ''
    expect(captionLine).not.toBe('')
    expect(captionLine).not.toContain('isVideo')
    expect(captionLine).toContain('galleryCaptionLines(stripLines.value)')
  })

  it('the chips are a straight call into the foundation — no local filter, no cap', () => {
    // The META-tag gate used to live HERE (`.filter(isRenderableTag)` over the
    // CSV, behind a five-chip cap). It now lives inside `pickPriorityTags`, which
    // applies the same predicate, so the tile must not keep a second copy of it
    // and must not re-derive the slots either.
    expect(TILE_SOURCE).toMatch(/pickPriorityTags\(props\.item, props\.categories\)/)
    expect(TILE_SOURCE).not.toMatch(/\.filter\(isRenderableTag\)/)
    expect(TILE_SOURCE).not.toContain('MAX_CHIPS')
  })

  /* --------------------------------------------------------------------
   * STALE-PIN REWRITE, 2026-10-14. This row used to be titled "a video tile
   * paints the EXT row instead, and still reserves it" and asserted four
   * things: NO `.gv-chips` on a clip, a `.gv-ext` inside `.gv-meta`,
   * `galleryCaptionLines('video', 2) === 1` against `('image', 2) === 2`, and a
   * one-row caption. The OWNER REVERSED that decision: a video tile shows its
   * tags exactly like a photo tile, and the format label keeps its own place at
   * top-right. Legacy's mutual-exclusion ternary (`gallery.js:392`) is no longer
   * the contract. Every premise below is INVERTED, not relaxed — the same four
   * facts the other way round, plus the two that are new: the label's new home,
   * and the reservation no longer depending on the media type.
   */
  it('a video tile paints the SAME strip as an image — and the badge keeps the format', async () => {
    const opts = { cardStyle: 'below', density: 'm' } as const
    const image = await mountTile(row('i4.jpg', { tags: FULL_TAGS }), opts)
    const video = await mountTile(row('v4.mp4', { tags: FULL_TAGS, size: [0, 0], type: 'video' }), opts)

    // Four chips, the same four, in the same order — the strip is not forked.
    expect(video.findAll('.gv-chip')).toHaveLength(4)
    expect(renderedChips(video)).toEqual(renderedChips(image))
    expect(renderedChips(video).map((c) => c.tag)).toEqual([
      'shexyo',
      'bleach',
      'inoue_orihime',
      'big_breasts',
    ])

    // It is the SAME `.gv-chips` inside `.gv-meta`, not a sibling stand-in.
    expect(video.get('.gv-meta').element.querySelector('.gv-chips')).not.toBeNull()
    expect(video.find('.gv-chips').exists()).toBe(image.find('.gv-chips').exists())

    // The reserved rows follow the strip, not the media type.
    expect(tileAttr(video, 'data-chip-lines')).toBe(tileAttr(image, 'data-chip-lines'))
    expect(galleryCaptionLines(2)).toBe(2)
    expect(video.get('.gv-meta').attributes('style') ?? '').toContain(
      `height: ${galleryCaptionHeight(2)}px`,
    )
  })

  it('the format label lives ONLY in the top-right badge, and nowhere in the strip', async () => {
    const video = await mountTile(row('v5.webm', { tags: FULL_TAGS, size: [0, 0], type: 'video' }))
    const image = await mountTile(row('i5.jpg', { tags: FULL_TAGS }))

    // ONE badge, top-right, carrying the triangle AND the extension.
    const badge = video.get('.gv-badge')
    expect(badge.findAll('svg polygon')).toHaveLength(1)
    expect(badge.get('.gv-ext').text()).toContain('WEBM')
    expect(declaration(cssBlock(TILE_CSS, '.gv-badge'), 'position')).toBe('absolute')
    expect(declaration(cssBlock(TILE_CSS, '.gv-badge'), 'top')).toBe('8px')
    expect(declaration(cssBlock(TILE_CSS, '.gv-badge'), 'right')).toBe('8px')
    // The badge does not swallow the tile's own click, now that it is wider.
    expect(declaration(cssBlock(TILE_CSS, '.gv-badge'), 'pointer-events')).toBe('none')
    // The label is decorative: it sits inside the badge's `aria-hidden`, so a
    // clip is not read out as "… MP4" on top of its own `img alt`. Asserted,
    // because moving the label into an `aria-hidden` box is a real AT change and
    // it has to stay real rather than drift back out.
    expect(badge.attributes('aria-hidden')).toBe('true')

    // …and it is not in the caption, in either tile kind.
    for (const wrapper of [video, image]) {
      expect(wrapper.find('.gv-meta .gv-ext').exists()).toBe(false)
      expect(wrapper.find('.gv-meta .gv-chips').exists()).toBe(true)
    }
    // An image tile has no badge at all, so it has no format label either.
    expect(image.find('.gv-badge').exists()).toBe(false)

    // The triangle is the inline SVG polygon, never the literal glyph.
    expect(TILE_CODE).not.toContain('▶')
    expect(badge.html()).toContain('<polygon')
  })

  it('the strip stays reachable in ALL THREE styles on a video tile', () => {
    // The `simple` reveal is the accessibility floor, and it used to be
    // unreachable on a clip: there were no chips to reveal, and the reveal rule
    // is `.gv-tile[data-card-style='simple']:focus-visible .gv-meta`. With the
    // strip restored, a video tile rejoins the floor — asserted per style, because
    // a fix that worked in `card` alone would still pass a single-mode check.
    for (const mode of GALLERY_STYLE_MODES) {
      const wrapper = mount(GalleryTile, {
        props: {
          item: row('v6.mp4', { tags: FULL_TAGS, size: [0, 0], type: 'video' }),
          placement: PLACEMENT,
          fit: 'cover',
          priority: false,
          categories: CATEGORIES,
          cardStyle: mode,
        },
      })
      expect(wrapper.get('.gv-meta').findAll('.gv-chip'), mode).toHaveLength(4)
      // Never removed from the tree at rest — `display` / `visibility` would.
      const modeRule = cssBlock(TILE_CSS, `.gv-tile[data-card-style='${mode}'] .gv-meta`)
      expect(declaration(modeRule, 'display'), mode).toBeNull()
      expect(declaration(modeRule, 'visibility'), mode).toBeNull()
    }
  })
})

/* ── 6 · THE BANS THAT SURVIVE ───────────────────────────────────────── */

describe('priority tags · the strip changed no project ban', () => {
  it('no viewport width, no blur, no width cap, no `prefers-color-scheme`', () => {
    expect(TILE_CSS).not.toMatch(/innerWidth/)
    expect(TILE_CSS).not.toMatch(/backdrop-filter|backdrop-blur/)
    expect(TILE_CSS).not.toMatch(/prefers-color-scheme/)
    expect(TILE_CSS).not.toContain('9999px')
    expect(declaration(cssBlock(TILE_CSS, '.gv-tile'), 'max-width')).toBeNull()
  })

  it('exactly the three reduced-motion gates it already had', () => {
    // `use-hover-preview.spec.ts:692` finds this file's LAST gate with
    // `lastIndexOf` and asserts it is the `.gv-original` one, and
    // `GalleryUiFxMotionGates` pins the per-file COUNT. A new gate here would
    // silently move both — and this change adds no motion to gate.
    expect((TILE_CSS.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).length).toBe(3)
  })

  it('the family token names are built by TEMPLATE, never written out one by one', () => {
    // `MediaVaultCatTokens` demands this form: one literal per category would
    // make the token name a second, competing list of priorities.
    expect(TILE_SOURCE).toContain('--cat-${')
    for (const family of ['artist', 'copyright', 'character', 'general', 'meta']) {
      expect(TILE_SOURCE, `--cat-${family} must not be spelled out`).not.toContain(`--cat-${family}`)
    }
  })

  it('the chip keeps its measured legibility transform', () => {
    // `GalleryUiAccessibilityFloor` owns these three; the strip rewrite must not
    // have taken the 50%-toward-white ink with it.
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(chip).toMatch(/color:\s*color-mix\(in srgb, var\(--gv-meta-colour, white\) 50%, white\)/)
    expect(chip).toMatch(/-webkit-text-stroke:\s*0\.5px var\(--gv-meta-colour, white\)/)
  })

  it('the taxonomy really was seeded — an empty family map would make §1 vacuous', async () => {
    // The row that guards the guard: if `ensureCategoryMap` had silently failed,
    // every tag would merge into `general`, the tile would render ONE chip, and
    // the ordering assertions in §1 would still pass on a shorter array.
    const chips = renderedChips(await mountTile(FULL_ROW))
    expect(chips.map((c) => c.tag)).toContain('shexyo')
    expect(chips.map((c) => c.colour)).toContain('var(--cat-artist, #ff5555)')
  })
})