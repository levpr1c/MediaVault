/**
 * The gallery tile's FIXED 4-slot priority strip, driven without a DOM.
 *
 * The tile used to render up to five arbitrary tags in CSV order. The owner
 * replaced that with four named slots — `artist`, `copyright`, `character`, and
 * the single most POPULAR general tag on the same post — because "the first five
 * tags a scraper happened to write" carries no information a reader can act on.
 *
 * ── THE RULE THIS SUITE EXISTS TO PIN ───────────────────────────────────────
 * A MISSING SLOT RENDERS NOTHING. It is never backfilled with a general tag.
 * That is the whole difference between a priority strip and a "show me whatever
 * is available" strip, and it is the assertion a later refactor breaks first,
 * because backfilling is the obvious 'helpful' thing to do and it is wrong.
 *
 * ── WHY THE FAMILY MAP AND THE COLOUR MAP ARE INJECTED ──────────────────────
 * The live taxonomy arrives from `GET /api/categories`
 * (`use-gallery-sidebar-groups.ts:163`). An empty map folds every tag into
 * `general`, so a test that read the module-level cache would put all four
 * families in `general` and pass vacuously — exactly the trap
 * `GalleryUiSidebarGroups.test.ts:20-26` documents for the same seam. Both maps
 * are therefore parameters with the live values as their DEFAULTS, which is
 * `sidebarGroups`' own shape (`use-gallery-sidebar-groups.ts:328-332`): the
 * one-argument call is what the tile makes, the three-argument call is what
 * makes the rules provable.
 */

import { describe, expect, it } from 'vitest'

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import type { TagFamily } from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import {
  ensureTagCounts,
  orientationOf,
  pickPriorityTags,
  resetPriorityTags,
  tagCounts,
  tagCountsVersion,
} from '../mediavault/views/gallery/ui/use-gallery-priority-tags'

/** One gallery row. `tags` is the raw CSV column, never JSON. */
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

/** A realistic r34 CSV: artist, copyright, character, then a crowd. */
const FULL_ROW = row(
  'a.jpg',
  'shexyo,bleach,inoue_orihime,1girl,1girls,3d,absurdres,big_breasts',
)

/**
 * The live taxonomy, inverted. Everything ABSENT from this map is `general`,
 * which is the real merge — 2728 of the 2832 live rows carry no real tag at all.
 */
const FAMILY_OF = new Map<string, TagFamily>([
  ['shexyo', 'artist'],
  ['bleach', 'copyright'],
  ['inoue_orihime', 'character'],
  ['orihime_kanou', 'character'],
  ['absudres', 'meta'],
])

/** Flat `tag -> #rrggbb`, the shape `_get_tag_categories` returns. */
const CATEGORIES: Record<string, string> = {
  shexyo: '#ff5555',
  bleach: '#55ff55',
  inoue_orihime: '#5555ff',
  big_breasts: '#ffff55',
}

/**
 * Counts are seeded so the popular slot has a winner that is NOT the first
 * general tag in the CSV: `big_breasts` 7, `1girl` 5, `1girls` / `3d` /
 * `absurdres` 1 each. No two general tags of the row tie, so every assertion
 * about the popular slot below is about FREQUENCY and not about a tie-break.
 */
const CORPUS: GalleryFile[] = [
  FULL_ROW,
  ...Array.from({ length: 6 }, (_, i) => row(`breasts-${i}.jpg`, 'big_breasts')),
  ...Array.from({ length: 2 }, (_, i) => row(`girl-${i}.jpg`, '1girl')),
  ...Array.from({ length: 2 }, (_, i) => row(`kanou-${i}.jpg`, 'orihime_kanou,1girl')),
]

/** The tile's own call: count the library, then pick against it. */
function pick(item: GalleryFile, corpus: readonly GalleryFile[] = CORPUS) {
  ensureTagCounts(corpus)
  return pickPriorityTags(item, CATEGORIES, FAMILY_OF)
}

function tags(item: GalleryFile, corpus?: readonly GalleryFile[]): readonly string[] {
  return pick(item, corpus).map((slot) => slot.tag)
}

describe('orientationOf', () => {
  it('reads the row’s own intrinsic size, wider than tall is landscape', () => {
    expect(orientationOf(1920, 1080)).toBe('landscape')
  })

  it('reads taller than wide as portrait', () => {
    expect(orientationOf(1080, 1920)).toBe('portrait')
  })

  it('reads equal sides as square', () => {
    expect(orientationOf(1000, 1000)).toBe('square')
  })

  it('treats 0×0 as UNKNOWN, never square', () => {
    // The column default is 0, ALL 85 videos are 0/0, and `media_helpers.py:230-236`
    // returns `(0,0)` when PIL fails. Emitting `square` would assert a 1:1 frame the
    // row never carried — the defect the backdrop layer was written to avoid.
    expect(orientationOf(0, 0)).toBeUndefined()
    expect(orientationOf(0, 1000)).toBeUndefined()
    expect(orientationOf(1000, 0)).toBeUndefined()
    expect(orientationOf(-5, -5)).toBeUndefined()
  })

  it('is total over the missing sizes the wire can hand it', () => {
    expect(orientationOf(null, null)).toBeUndefined()
    expect(orientationOf(undefined, undefined)).toBeUndefined()
    expect(orientationOf(null, 100)).toBeUndefined()
    expect(orientationOf(100, null)).toBeUndefined()
  })
})

describe('pickPriorityTags — the four slots', () => {
  it('fills artist, copyright, character and the most popular general tag, in that order', () => {
    const slots = pick(FULL_ROW)
    expect(slots.map((slot) => slot.family)).toEqual(['artist', 'copyright', 'character', 'general'])
    expect(slots.map((slot) => slot.tag)).toEqual(['shexyo', 'bleach', 'inoue_orihime', 'big_breasts'])
  })

  it('reads the popular slot from corpus frequency, not from CSV order', () => {
    // `1girl` is the FIRST general tag in the CSV and loses on count (5 vs 7). A
    // picker that kept CSV order would be a filter, not a popularity signal.
    const slots = pick(FULL_ROW)
    expect(slots[3]!.tag).toBe('big_breasts')
    expect(slots[3]!.tag).not.toBe('1girl')
  })

  it('carries the sidebar’s colour for a tag the categories map covers', () => {
    const slots = pick(FULL_ROW)
    expect(slots[0]!.colour).toBe('#ff5555')
    expect(slots[3]!.colour).toBe('#ffff55')
  })

  it('leaves the colour undefined for a tag the categories map does not cover', () => {
    const unpainted = pickPriorityTags(FULL_ROW, {}, FAMILY_OF)
    expect(unpainted).toHaveLength(4)
    expect(unpainted.every((slot) => slot.colour === undefined)).toBe(true)
  })

  it('reads the live taxonomy when no map is injected', () => {
    // The one-argument call is what the tile makes. Pre-fetch the taxonomy is
    // empty, so every tag merges into `general` and only the popular slot fills —
    // the usable degradation the sidebar already documents, not a hole.
    resetPriorityTags()
    ensureTagCounts(CORPUS)
    const unresolved = pickPriorityTags(FULL_ROW)
    expect(unresolved.map((slot) => slot.family)).toEqual(['general'])
    expect(unresolved[0]!.tag).toBe('big_breasts')
    resetPriorityTags()
  })
})

describe('pickPriorityTags — a missing slot stays missing', () => {
  it('does not backfill an absent artist with a general tag', () => {
    const item = row('no-artist.jpg', 'bleach,1girl,big_breasts')
    const slots = pick(item)
    expect(slots.map((slot) => slot.family)).toEqual(['copyright', 'general'])
    expect(slots.map((slot) => slot.tag)).toEqual(['bleach', 'big_breasts'])
    // Two slots, not four: the shape of the array is the shape of the strip, so a
    // consumer never has to ask why the second chip is missing.
    expect(slots).toHaveLength(2)
  })

  it('leaves the strip at one slot when a post has ONLY general tags', () => {
    const item = row('general-only.jpg', '1girl,1girls,3d')
    const slots = pick(item)
    expect(slots).toHaveLength(1)
    expect(slots[0]!.family).toBe('general')
    expect(slots[0]!.tag).toBe('1girl')
  })

  it('yields no popular slot when the post has no general tag at all', () => {
    const item = row('named-only.jpg', 'shexyo,bleach,inoue_orihime')
    expect(tags(item)).toEqual(['shexyo', 'bleach', 'inoue_orihime'])
  })

  it('takes the FIRST tag of a family in source order, not the most popular one', () => {
    // Both `shexyo` and `latepost_telegram` are artists, and the latter is on ten
    // times as many rows. The artist slot is an IDENTITY, not a ranking, so the
    // tag the post lists first is the one that fills it.
    const families = new Map<string, TagFamily>(FAMILY_OF)
    families.set('latepost_telegram', 'artist')
    const corpus = [
      ...Array.from({ length: 9 }, (_, i) => row(`telegram-${i}.jpg`, 'latepost_telegram')),
      FULL_ROW,
    ]
    ensureTagCounts(corpus)
    const slots = pickPriorityTags(
      row('two-artists.jpg', 'shexyo,latepost_telegram,1girl'),
      CATEGORIES,
      families,
    )
    expect(slots.map((slot) => slot.family)).toEqual(['artist', 'general'])
    expect(slots[0]!.tag).toBe('shexyo')
    // `latepost_telegram` counts 9 and is still absent: it is an artist, so it is
    // not a general candidate, and a popular slot that reached across families
    // would be ranking on popularity rather than naming one.
    expect(slots[1]!.tag).toBe('1girl')
  })
})

/* ── OWNER DECISION 2026-10-14: COPYRIGHT RANKS, THE OTHER TWO DO NOT ─────────── */

/**
 * A post can carry SEVERAL copyright variants — `bleach`, `rebirth`,
 * `memories_of_bleach` are one franchise on one row in this vocabulary — and the
 * strip used to show whichever the CSV happened to list first. The owner: «у поста
 * может быть несколько вариантов копирайта, показывай самый популярный».
 *
 * SCOPE, and it is a deliberate asymmetry rather than an oversight:
 *
 *   - `copyright` is the ONE identity slot that is genuinely multi-valued in this
 *     taxonomy. Danbooru and Rule34 both carry a franchise, its aliases and its
 *     spinoffs as separate copyright tags on the same row, and which one leads the
 *     CSV is the scraper's ordering, not the reader's claim.
 *   - `artist` is one credit per row and `character` is one subject per row in the
 *     same taxonomies, so "the most popular artist on this post" is a question with
 *     no interesting answer — and the row above (`:199-221`) deliberately pins
 *     artist as first-in-source, because an artist slot is an IDENTITY, not a
 *     ranking.
 *
 * So the rule is scoped to `copyright` and the OTHER TWO SLOTS ARE UNCHANGED, and
 * both halves are asserted: widening this to all three would silently reverse a
 * decision this suite already records, which is why §5 pins the scope at the source.
 */
describe('pickPriorityTags — the copyright slot shows the MOST POPULAR variant', () => {
  /** The same taxonomy plus three copyright tags on one franchise. */
  const FRANCHISE = new Map<string, TagFamily>(FAMILY_OF)
  for (const tag of ['bleach', 'rebirth', 'memories_of_bleach', 'tousen_ou_shu']) {
    FRANCHISE.set(tag, 'copyright')
  }

  function pickWith(item: GalleryFile, corpus: readonly GalleryFile[]) {
    ensureTagCounts(corpus)
    return pickPriorityTags(item, CATEGORIES, FRANCHISE)
  }

  it('a post with SEVERAL copyright variants shows the most popular one, not the first', () => {
    // `bleach` leads the CSV and carries 1 row; `rebirth` is third and carries 8.
    // A picker that kept source order would render the least useful of the three.
    const corpus = [
      ...Array.from({ length: 8 }, (_, i) => row(`rebirth-${i}.jpg`, 'rebirth')),
      ...Array.from({ length: 2 }, (_, i) => row(`mem-${i}.jpg`, 'memories_of_bleach')),
      row('bleach-solo.jpg', 'bleach'),
    ]
    const slots = pickWith(row('multi.jpg', 'bleach,memories_of_bleach,rebirth,1girl'), corpus)
    expect(slots[0]!.family).toBe('copyright')
    expect(slots[0]!.tag).toBe('rebirth')
    expect(slots[0]!.tag).not.toBe('bleach')
  })

  it('a post with ONE copyright variant is unchanged', () => {
    // The common case has to be a NO-OP, or this change would be a behaviour change
    // on every post in the corpus rather than on the multi-variant minority.
    // `rebirth` carries eight rows here, so a picker that reached for popularity
    // ACROSS posts would have nothing to reach for: `bleach` is the only variant.
    const corpus = [
      FULL_ROW,
      ...Array.from({ length: 8 }, (_, i) => row(`r-${i}.jpg`, 'rebirth')),
      ...Array.from({ length: 6 }, (_, i) => row(`b-${i}.jpg`, 'big_breasts')),
    ]
    const slots = pickWith(FULL_ROW, corpus)
    expect(slots.map((slot) => slot.tag)).toEqual(['shexyo', 'bleach', 'inoue_orihime', 'big_breasts'])
  })

  it('renders exactly ONE chip however many variants the post carries', () => {
    const slots = pickWith(
      row('four.jpg', 'bleach,rebirth,memories_of_bleach,tousen_ou_shu'),
      [FULL_ROW],
    )
    expect(slots.filter((slot) => slot.family === 'copyright')).toHaveLength(1)
  })

  it('breaks a count tie ALPHABETICALLY, by the same rule as the general slot', () => {
    // The same tie-break, and the same reason: CSV order is a scan artefact. With
    // equal counts, `bleach` precedes `rebirth` — and the answer must not move when
    // the row lists them the other way round.
    const corpus = [
      ...Array.from({ length: 4 }, (_, i) => row(`tb-${i}.jpg`, 'bleach')),
      ...Array.from({ length: 4 }, (_, i) => row(`tr-${i}.jpg`, 'rebirth')),
    ]
    expect(pickWith(row('t1.jpg', 'rebirth,bleach'), corpus)[0]!.tag).toBe('bleach')
    expect(pickWith(row('t2.jpg', 'bleach,rebirth'), corpus)[0]!.tag).toBe('bleach')
  })

  it('falls back to the same `?? 0` the general slot uses when the library is empty', () => {
    // Total, and identical to the popular slot: every candidate counts 0 and
    // alphabetical decides, so an unfetched library still renders a deterministic
    // strip rather than nothing.
    const slots = pickWith(row('unseen.jpg', 'rebirth,bleach'), [row('other.jpg', 'solo_tag')])
    expect(slots[0]!.tag).toBe('bleach')
  })

  it('does NOT reach across families — a popular GENERAL tag still cannot fill copyright', () => {
    // The same boundary the row at `:199-221` draws for the artist slot. Ranking
    // does not turn the copyright slot into a second popular slot.
    const corpus = [
      ...Array.from({ length: 9 }, (_, i) => row(`g-${i}.jpg`, 'big_breasts')),
      row('c.jpg', 'bleach'),
    ]
    expect(pickWith(row('x.jpg', 'bleach,big_breasts'), corpus).map((s) => s.family)).toEqual([
      'copyright',
      'general',
    ])
  })

  it('the SCOPE is copyright alone — artist and character stay first-in-source', () => {
    // The other half of the decision, and the half a later "make it consistent"
    // pass would break. Both are given a MORE popular second variant and both must
    // still show the first.
    const families = new Map<string, TagFamily>(FAMILY_OF)
    families.set('latepost_telegram', 'artist')
    families.set('orihime_kanou', 'character')
    const corpus = [
      ...Array.from({ length: 9 }, (_, i) => row(`a-${i}.jpg`, 'latepost_telegram')),
      ...Array.from({ length: 9 }, (_, i) => row(`c-${i}.jpg`, 'orihime_kanou')),
      FULL_ROW,
    ]
    ensureTagCounts(corpus)
    const slots = pickPriorityTags(
      row('two.jpg', 'shexyo,latepost_telegram,bleach,inoue_orihime,orihime_kanou,1girl'),
      CATEGORIES,
      families,
    )
    expect(slots.map((slot) => slot.family)).toEqual(['artist', 'copyright', 'character', 'general'])
    expect(slots[0]!.tag).toBe('shexyo')
    expect(slots[2]!.tag).toBe('inoue_orihime')
  })

  it('the four-slot ORDER and the module constant are unchanged', () => {
    // `IDENTITY_SLOTS` is the render order and is not touched by a change to how one
    // of its members is chosen.
    const source = readFileSync(
      join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'use-gallery-priority-tags.ts'),
      'utf8',
    )
    expect(source).toContain("const IDENTITY_SLOTS: readonly TagFamily[] = ['artist', 'copyright', 'character']")
    // …and the scope is stated as DATA, so widening it is a one-line, greppable
    // change rather than a refactor that quietly reverses `:199-221`.
    expect(source).toMatch(/POPULAR_IDENTITY_SLOTS: readonly TagFamily\[\] = \['copyright'\]/)
  })
})

describe('pickPriorityTags — the popular slot is deterministic', () => {
  it('breaks a count tie ALPHABETICALLY, not by CSV order', () => {
    // `1girl` and `3d` both carry 5; `absurdres` carries 1. Alphabetical ascending
    // puts `1girl` first, which is what `use-gallery-sidebar-groups.ts:343` does —
    // the reference tie-broke on arrival index, and arrival order is a page-scan
    // artefact that changes between renders.
    const corpus = [
      ...Array.from({ length: 5 }, (_, i) => row(`tie-a-${i}.jpg`, '1girl')),
      ...Array.from({ length: 5 }, (_, i) => row(`tie-b-${i}.jpg`, '3d')),
      row('tie-c.jpg', 'absurdres'),
    ]
    expect(tags(row('tie.jpg', '3d,absurdres,1girl'), corpus)).toEqual(['1girl'])
  })

  it('gives the same answer whatever order the CSV lists the tied tags in', () => {
    const corpus = [
      ...Array.from({ length: 5 }, (_, i) => row(`d-a-${i}.jpg`, '3d')),
      ...Array.from({ length: 5 }, (_, i) => row(`d-b-${i}.jpg`, '1girl')),
    ]
    expect(tags(row('x.jpg', '3d,1girl'), corpus)).toEqual(['1girl'])
    expect(tags(row('x.jpg', '1girl,3d'), corpus)).toEqual(['1girl'])
  })

  it('falls back to the alphabetical tie-break when the library has never seen the tag', () => {
    // The row's tags are absent from the counted corpus, so every candidate counts
    // 0 and alphabetical is the only thing deciding. Deterministic beats "arbitrary
    // but stable per page order".
    const slots = pick(row('unseen.jpg', 'zebra,apple,mango'), [row('other.jpg', 'solo_tag')])
    expect(slots.map((slot) => slot.tag)).toEqual(['apple'])
  })
})

describe('pickPriorityTags — one tag, one slot', () => {
  it('never repeats a tag that already filled an earlier slot', () => {
    // `bleach` is the copyright AND is repeated in the CSV. It may fill exactly one
    // chip; a duplicated tag in the strip reads as a filter bug.
    const item = row('dup.jpg', 'bleach,bleach,1girl')
    expect(tags(item)).toEqual(['bleach', '1girl'])
  })

  it('emits a duplicate general tag once, not once per CSV segment', () => {
    const item = row('dup-general.jpg', '1girl,1girl,1girl')
    expect(item.tags.split(',').length).toBe(3)
    expect(tags(item)).toEqual(['1girl'])
  })

  it('has no repeated tag across the whole strip, for any corpus shape', () => {
    const shapes = [
      'shexyo,bleach,inoue_orihime,1girl',
      '1girl,1girl,shexyo',
      'shexyo,shexyo,bleach,bleach,1girl',
      ',,,',
      'photo',
      '9:16',
    ]
    for (const csv of shapes) {
      const picked = tags(row(`s-${csv.length}.jpg`, csv))
      expect(new Set(picked).size).toBe(picked.length)
    }
  })
})

describe('pickPriorityTags — total over a malformed CSV', () => {
  it('never throws on an empty, blank or comma-only tag column', () => {
    for (const csv of ['', ' ', ',,,', ' , , ', ',shexyo,']) {
      expect(() => pick(row('bad.jpg', csv))).not.toThrow()
      expect(Array.isArray(pick(row('bad.jpg', csv)))).toBe(true)
    }
  })

  it('returns an empty strip for a column with nothing renderable in it', () => {
    // `photo` and `9:16` are the live corpus's two dead shapes: the META tag on
    // ~96% of rows, and the packer's own arithmetic leaking into the tag column.
    expect(tags(row('meta.jpg', 'photo'))).toEqual([])
    expect(tags(row('ratio.jpg', '9:16'))).toEqual([])
    expect(tags(row('blank.jpg', ''))).toEqual([])
  })

  it('trims, case-folds and keeps the taxonomy lookup working', () => {
    // The live `cat_map` is keyed lowercase (`use-gallery-sidebar-groups.ts:175`),
    // so a padded or mixed-case CSV must still classify.
    const slots = pick(row('padded.jpg', '  Shexyo , BLEACH ,  1girl '))
    expect(slots.map((slot) => slot.tag)).toEqual(['shexyo', 'bleach', '1girl'])
    expect(slots.map((slot) => slot.family)).toEqual(['artist', 'copyright', 'general'])
  })

  it('ignores a taxonomy `meta` tag even when it is the most popular tag on the post', () => {
    // `absudres` is filed under `meta` by the live `cat_map`. It is an
    // auto-generated marker, not reader taxonomy, so it fills no slot at all —
    // the same reason the sidebar never renders a fifth group for it.
    //
    // The corpus is built so `absudres` counts 9 against `1girl`'s 1. Ranking is
    // the only thing that could put it in the strip, so this fails the moment the
    // `'meta' -> 'drop'` row of `SLOT_OF_FAMILY` is weakened.
    const corpus = [
      ...Array.from({ length: 9 }, (_, i) => row(`absurd-${i}.jpg`, 'absudres')),
      row('absurd-solo.jpg', '1girl'),
    ]
    expect(tags(row('meta-fam.jpg', 'absudres,1girl'), corpus)).toEqual(['1girl'])
  })
})

describe('the module-level tag-frequency cache', () => {
  it('starts empty and recomputes when the items identity changes', () => {
    resetPriorityTags()
    expect(tagCounts().size).toBe(0)

    ensureTagCounts(CORPUS)
    expect(tagCounts().get('big_breasts')).toBe(7)
    expect(tagCounts().get('1girl')).toBe(5)

    // A different array over a different corpus must NOT keep the old numbers.
    ensureTagCounts([row('only.jpg', 'solo_tag')])
    expect(tagCounts().get('big_breasts')).toBeUndefined()
    expect(tagCounts().get('solo_tag')).toBe(1)
  })

  it('bumps the version so a `computed` depending on it re-evaluates', () => {
    // Mirrors `CATEGORIES_VERSION` (`use-gallery-sidebar-groups.ts:147-148`): a
    // reader that closed over the previous `Map` must still be invalidated, which
    // a bare assignment to a `shallowRef` does not do for a reader that read once.
    resetPriorityTags()
    const before = tagCountsVersion()
    ensureTagCounts(CORPUS)
    expect(tagCountsVersion()).toBeGreaterThan(before)
  })

  it('does not recompute for the same items identity — the call is per-render', () => {
    resetPriorityTags()
    ensureTagCounts(CORPUS)
    const settled = tagCountsVersion()
    ensureTagCounts(CORPUS)
    expect(tagCountsVersion()).toBe(settled)
    expect(tagCounts().get('big_breasts')).toBe(7)
  })
})