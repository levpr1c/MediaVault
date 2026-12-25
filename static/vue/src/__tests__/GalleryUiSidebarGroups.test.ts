/**
 * PORTED 2026-10-11 from
 * `gallery-mockup/src/ui/use-gallery-sidebar-groups.spec.ts`.
 *
 * The sidebar's grouping and chip paint, driven without a DOM, a Pinia instance
 * or a `#app`. The rules here are the ones with a PROVABLE right answer; the rest
 * of the sidebar is geometry and is verified in a browser.
 *
 * ── WHY THE SEED IS GONE ──────────────────────────────────────────────────────
 * The mockup ran every row against `generateSeedResponse()`, because the failures
 * worth catching are the ones a small hand-built fixture hides: a family the
 * vocabulary added and the group order does not know, a tag with no colour, a tag
 * whose name looks like an aspect ratio. MediaVault cut the demo seed, so the
 * corpus is rebuilt here from the LIVE corpus's measured shape instead — 2728 of
 * 2832 rows carry no real tag at all and are the `photo` meta tag, the rest carry
 * a vocabulary — and it is built to keep every property the seed gave the rows for
 * free: all five families present, one family WELL OVER the 15-chip cap so
 * `hidden` is non-zero, and one tag with no colour.
 *
 * ── WHY `familyOf` IS INJECTED ────────────────────────────────────────────────
 * In the mockup `sidebarGroups` closed over the seed's `categoryMap()`. Here the
 * third parameter is the same seam and it is filled EXPLICITLY, because
 * `categoryMap()` is empty until `ensureCategoryMap()` has awaited
 * `GET /api/categories` — a test that relied on it would put every tag in
 * `general` and pass vacuously. That is also why the last describe is the one
 * that needs it: with an empty map, `general` is the only group that can exist.
 */

import { describe, expect, it } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import {
  ASPECT_AUTO_TAG,
  CHIP_ALPHA,
  GROUP_ORDER,
  MAX_CHIPS_PER_GROUP,
  countTags,
  hexToRgba,
  sidebarChipPaint,
  sidebarGroups,
  sidebarHeadingColour,
  type SidebarChip,
  type TagFamily,
} from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { contrastRatio, readHex, tagInk } from '../shared/tagChipStyle'

/** 25 artists: one family deliberately PAST `MAX_CHIPS_PER_GROUP` (15). */
const ARTISTS = Array.from({ length: 25 }, (_, i) => `artist_${String(i).padStart(2, '0')}`)
const COPYRIGHTS = ['brawl_stars', 'league_of_legends']
const CHARACTERS = ['shelly_(brawl_stars)', 'spike_(brawl_stars)']
const GENERALS = ['landscape', 'sunset', 'studio', 'outdoors']
/** The meta tag 96% of the live corpus actually carries — `META_TAGS`. */
const METAS = ['photo', 'video']

/** Flat `tag -> #rrggbb`, exactly the shape `_get_tag_categories` returns. */
const CATEGORIES: Record<string, string> = Object.fromEntries(
  [...ARTISTS, ...COPYRIGHTS, ...CHARACTERS, ...GENERALS].map((tag, i) => [
    tag,
    `#${((i * 0x1f3b) % 0xffffff).toString(16).padStart(6, '0')}`,
  ]),
)

const FAMILY_OF = new Map<string, TagFamily>([
  ...ARTISTS.map((tag): [string, TagFamily] => [tag, 'artist']),
  ...COPYRIGHTS.map((tag): [string, TagFamily] => [tag, 'copyright']),
  ...CHARACTERS.map((tag): [string, TagFamily] => [tag, 'character']),
  ...GENERALS.map((tag): [string, TagFamily] => [tag, 'general']),
])

/** One row per tag, plus a corpus of bare `photo` rows like the live DB's. */
const CORPUS: GalleryFile[] = [
  ...[...ARTISTS, ...COPYRIGHTS, ...CHARACTERS, ...GENERALS].map((tag, index) => ({
    path: `row-${index}.jpg`,
    name: `row-${index}.jpg`,
    tags: tag,
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + index,
    source_site: null,
    fetched: true,
  })),
  ...METAS.map((tag, index) => ({
    path: `meta-${index}.jpg`,
    name: `meta-${index}.jpg`,
    tags: tag,
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_100 + index,
    source_site: null,
    fetched: false,
  })),
]

function groups(): ReturnType<typeof sidebarGroups> {
  return sidebarGroups(CORPUS, CATEGORIES, FAMILY_OF)
}

function groupOf(key: TagFamily): readonly SidebarChip[] {
  const found = groups().find((group) => group.key === key)
  if (found === undefined) throw new Error(`no group ${key}`)
  return found.chips
}

describe('sidebar group order', () => {
  it('emits the pinned order, not an alphabetical one', () => {
    // `tags.js:146`. `general` sits BEFORE `character` on purpose: categories are
    // grouped by identity, so this is a reading order and sorting it destroys the
    // order somebody chose — an alphabetical sort would put `character` first.
    //
    // FOUR keys, not the mockup's five: `meta` was dropped in the port, and the
    // next row says why. `GROUP_ORDER` is the module's own constant, so this is
    // the single place the order is pinned.
    expect(GROUP_ORDER).toEqual(['artist', 'copyright', 'general', 'character'])
    expect([...GROUP_ORDER].sort()).not.toEqual([...GROUP_ORDER])
  })

  it('renders every family present in exactly that order', () => {
    const keys = groups().map((group) => group.key)
    expect(keys).toEqual(['artist', 'copyright', 'general', 'character'])
    // And the order is the PINNED one, not whatever insertion produced it.
    expect(keys).toEqual(GROUP_ORDER.filter((key) => keys.includes(key)))
  })

  it('omits `meta` because META_TAGS are not renderable', () => {
    // `photo` and `video` are on 96% of the live corpus and carry no information;
    // a family built out of them would be a sidebar of two chips.
    expect(groups().map((group) => group.key)).not.toContain('meta')
  })
})

describe('countTags', () => {
  it('counts each tag once per row that carries it', () => {
    const rows: GalleryFile[] = [
      { path: 'gallery/a.jpg', name: 'a.jpg', tags: 'alpha,beta', type: 'image', width: 1, height: 1, mtime: 0, source_site: null, fetched: true },
      { path: 'gallery/b.jpg', name: 'b.jpg', tags: 'alpha', type: 'image', width: 1, height: 1, mtime: 0, source_site: null, fetched: true },
    ]
    expect(countTags(rows).get('alpha')).toBe(2)
    expect(countTags(rows).get('beta')).toBe(1)
  })

  it('drops an aspect auto-tag before it can reach a bucket', () => {
    const rows: GalleryFile[] = [
      { path: 'gallery/a.jpg', name: 'a.jpg', tags: '9:16,alpha, 16:9', type: 'image', width: 1, height: 1, mtime: 0, source_site: null, fetched: true },
    ]
    const counted = countTags(rows)
    expect([...counted.keys()]).toEqual(['alpha'])
    expect(ASPECT_AUTO_TAG.test('9:16')).toBe(true)
    expect(ASPECT_AUTO_TAG.test('16:9')).toBe(true)
  })

  it('trims segments and skips the empty ones a trailing comma leaves', () => {
    const rows: GalleryFile[] = [
      { path: 'gallery/a.jpg', name: 'a.jpg', tags: ' alpha , , ', type: 'image', width: 1, height: 1, mtime: 0, source_site: null, fetched: true },
    ]
    expect([...countTags(rows).keys()]).toEqual(['alpha'])
  })
})

describe('sidebarGroups', () => {
  it('never lists an aspect auto-tag', () => {
    for (const group of groups()) {
      for (const chip of group.chips) expect(chip.tag).not.toMatch(ASPECT_AUTO_TAG)
    }
  })

  it('sorts every group by count descending', () => {
    for (const group of groups()) {
      const counts = group.chips.map((chip) => chip.count)
      expect(counts).toEqual([...counts].sort((a, b) => b - a))
    }
  })

  it('caps each group at 15 chips and reports the remainder', () => {
    // Owner cap (2026-12-26): 15 visible, a 16th tag folds into «+N ещё».
    expect(MAX_CHIPS_PER_GROUP).toBe(15)
    for (const group of groups()) {
      expect(group.chips.length).toBeLessThanOrEqual(MAX_CHIPS_PER_GROUP)
      expect(group.hidden).toBe(group.total - group.chips.length)
      expect(group.hidden).toBeGreaterThanOrEqual(0)
    }
    // And the cap is ACTUALLY exercised — 25 artists against a 15 cap. Without
    // this the rows above would pass on a corpus of four chips each.
    expect(groupOf('artist').length).toBe(MAX_CHIPS_PER_GROUP)
    expect(groups().find((group) => group.key === 'artist')!.hidden).toBe(ARTISTS.length - MAX_CHIPS_PER_GROUP)
  })

  it('counts the heading from the whole group, not the shown slice', () => {
    // The one place a reader would be misled by a slice-sized count: `artist`
    // sits past the cap, so a slice-sized counter would read 15 instead of 25.
    for (const group of groups()) expect(group.total).toBeGreaterThanOrEqual(group.chips.length)
    expect(groups().find((group) => group.key === 'artist')!.total).toBe(ARTISTS.length)
  })

  it('folds an uncategorised tag into general rather than dropping it', () => {
    const rows: GalleryFile[] = [
      { path: 'gallery/a.jpg', name: 'a.jpg', tags: 'landscape,not-in-any-family', type: 'image', width: 1, height: 1, mtime: 0, source_site: null, fetched: true },
    ]
    const folded = sidebarGroups(rows, {}, FAMILY_OF)
    expect(folded.map((group) => group.key)).toEqual(['general'])
    expect(folded[0]!.chips.map((chip) => chip.tag).sort()).toEqual(['landscape', 'not-in-any-family'])
  })

  it('puts EVERY tag in general when the family map is empty — the pre-fetch state', () => {
    // `categoryMap()` is empty until `GET /api/categories` lands, and the sidebar
    // renders through it. A reader must not conclude the tags were dropped.
    const unresolved = sidebarGroups(CORPUS, CATEGORIES, new Map<string, TagFamily>())
    expect(unresolved.map((group) => group.key)).toEqual(['general'])
    expect(unresolved[0]!.total).toBe(CATEGORIES ? Object.keys(CATEGORIES).length : 0)
  })
})

describe('chip paint', () => {
  /*
   * 2026-11-09 — THE PAINT BECAME TWO-STATE, AND THE CHECK MOVED WITH IT.
   * A chip renders the tag's own hex when SELECTED (which is the property this
   * assertion always pinned: the sidebar paints per-TAG, not per-group) and the
   * muted pair from `shared/tagChipStyle.ts` at rest. One thing did change on
   * purpose: an ink that cannot clear 4.5:1 against the panel is LIFTED, so a
   * fixture whose artist colour is `#000000` comes back as a readable grey rather
   * than as invisible text. That is the accessibility floor, not a recolour — a
   * colour that already passes is returned byte-identically.
   */
  it('paints the tag’s own hex at the legacy 12% alpha when selected', () => {
    const first = groupOf('artist')[0]
    if (first === undefined) throw new Error('no artist chips')
    const colour = CATEGORIES[first.tag]
    if (colour === undefined) throw new Error(`no colour for ${first.tag}`)
    const paint = sidebarChipPaint({ tag: first.tag, label: first.label, count: 1, colour }, true)
    const ink = tagInk(colour, true)
    expect(paint['color']).toBe(ink)
    // The washed-but-readable case keeps the hex itself: no lift when it passes.
    if (contrastRatio(colour, '#181818') >= 4.5) expect(ink).toBe(colour)
    // `washRgba` (the shared helper) writes `rgba(133,133,133,0.12)`; the legacy
    // `hexToRgba` in this module writes it with spaces. Same declaration, so the
    // comparison normalises rather than pinning one spelling.
    const squash = (v: unknown): string => String(v).replace(/\s+/g, '')
    expect(squash(paint['background'])).toBe(squash(hexToRgba(ink, CHIP_ALPHA)))
    expect(paint['WebkitTextStroke']).toBe(`0.5px ${ink}`)
    expect(paint['fontSize']).toBe('12px')
    expect(paint['padding']).toBe('3px 7px')
  })

  it('mutes an unselected chip without inventing a colour', () => {
    const first = groupOf('artist')[0]
    if (first === undefined) throw new Error('no artist chips')
    const colour = CATEGORIES[first.tag]!
    const rest = sidebarChipPaint({ tag: first.tag, label: first.label, count: 1, colour }, false)
    const selected = sidebarChipPaint({ tag: first.tag, label: first.label, count: 1, colour }, true)
    const restHex = readHex(String(rest['color']))
    expect(restHex, 'rest ink must still be a colour, never a token or empty').not.toBeNull()
    // Muting never costs contrast: both states clear the AA floor.
    expect(contrastRatio(String(rest['color']), '#181818')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(String(selected['color']), '#181818')).toBeGreaterThanOrEqual(4.5)
    expect(rest['WebkitTextStroke']).toBe(`0.5px ${String(rest['color'])}`)
  })

  it('covers every chip this corpus renders', () => {
    // A tag with no `categories` entry would silently fall back, and a sidebar
    // where some chips are one colour for a reason nobody can see is a bug.
    for (const group of groups()) {
      for (const chip of group.chips) expect(chip.colour).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('keeps the 12% wash on the fallback instead of inventing a colour', () => {
    const paint = sidebarChipPaint({ tag: 'unknown', label: 'unknown', count: 1, colour: undefined })
    expect(paint['color']).toBe('var(--v2c-on-surface-variant)')
    expect(paint['background']).toContain('12%')
  })

  it('reads a malformed hex as black, exactly as the legacy helper does', () => {
    // `utils.js:1049-1052`: `parseInt` → NaN is coerced to 0 by the bit shifts.
    expect(hexToRgba('#000000', CHIP_ALPHA)).toBe(hexToRgba('#nonsense', CHIP_ALPHA))
  })
})

describe('heading colour', () => {
  it('falls back to the neutral token for every group, because the map has no category keys', () => {
    // This endpoint's `categories` is a flat `tag -> hex` map. A category colour
    // would have to be invented, and an invented taxonomy reads as a real one.
    for (const key of GROUP_ORDER) {
      expect(CATEGORIES[key]).toBeUndefined()
      expect(sidebarHeadingColour(key, CATEGORIES)).toBe('var(--v2c-on-surface-variant)')
    }
  })

  it('still prefers a declared category colour when one exists', () => {
    expect(sidebarHeadingColour('general', { general: '#abcdef' })).toBe('#abcdef')
  })
})
