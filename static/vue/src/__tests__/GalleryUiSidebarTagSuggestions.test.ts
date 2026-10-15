/**
 * The search field's TAG SUGGESTIONS — the pure half, with no DOM, no Pinia and
 * no `#app`.
 *
 * Owner todo 7: «поисковое табло принимает тег + при набирании чего либо, тебе
 * выпадаёт меню с предложениями» — as you type, a menu of suggestions drops down.
 *
 * ── WHY THE RANKING LIVES NEXT TO `sidebarGroups` AND NOT IN THE COMPONENT ────
 * The suggestion list and the sidebar's chip groups are the SAME vocabulary
 * rendered twice: the same `countTags` scan, the same count-descending order and
 * the same alphabetical tie-break. A ranking written inside
 * `GallerySidebarSearch.vue` would be a second answer wearing the same label —
 * which is exactly what `use-gallery-priority-tags.ts:26-30` refuses to do for the
 * tile's fourth slot, and what `use-gallery-sidebar-groups.ts:32-36` refuses to do
 * for the counts themselves. So {@link tagSuggestions} takes a COUNT MAP and does
 * not own a scan: `countTags` remains the single counting implementation, and the
 * comparator is one named function both call sites sort with.
 *
 * THAT IS WHY THE SIGNATURE TAKES COUNTS RATHER THAN ROWS. It also happens to be
 * the faster shape: the scan is expensive (2832 rows × 6 CSV segments) and runs
 * once per `items` identity inside a `computed`, while the filter-and-rank below
 * is cheap enough to re-run on every keystroke.
 *
 * ── WHY THE OTHER MEMOISED CACHE IS DELIBERATELY NOT USED ────────────────────
 * `use-gallery-priority-tags.ts` already memoises `countTags`, but
 * `GalleryGrid.vue:66` seeds it from `store.paged` — 30 to 90 rows — and re-seeds
 * it on every page turn. A suggestion list drawn from that would be a DIFFERENT
 * vocabulary on page 2 than on page 1, which is precisely the defect the sidebar
 * module header calls out by name. The suggestions are counted over the whole
 * library, like every other number in this panel.
 *
 * ── WHAT happy-dom CANNOT PROVE ──────────────────────────────────────────────
 * Nothing here touches layout, paint or the keyboard. §4 mounts the component for
 * the ARIA contract and the state machine; this file is the ranking rule, and it
 * is provable because it is pure.
 */

import { describe, expect, it } from 'vitest'

import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import {
  MAX_TAG_SUGGESTIONS,
  countTags,
  sidebarGroups,
  tagSuggestions,
} from '../mediavault/views/gallery/ui/use-gallery-sidebar-groups'
import { stripSfcComments } from './galleryCss'
import { readUi } from './galleryCss'

/* ── the corpus ─────────────────────────────────────────────────────────────
   Two properties on purpose:
     · a TIE (`seaside` / `sunset`, both 2) so the alphabetical tie-break is
       exercised rather than assumed, and
     · three `z*` tags that ONE needle catches, so the suggestion order can be
       compared against `sidebarGroups`' own order for the same tags. */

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

/** `tag -> occurrences`, built the way a real corpus builds it: repeated CSV rows. */
function repeat(tag: string, times: number): GalleryFile[] {
  return Array.from({ length: times }, (_, i) => row(`${tag}-${i}.jpg`, tag))
}

const LANA = "lana&#039;s_mother_(pokemon)"

const CORPUS: readonly GalleryFile[] = [
  ...repeat('keiko_tanaka', 3),
  ...repeat('reiko_kaneko', 4),
  ...repeat('kekkon', 1),
  ...repeat('studio', 5),
  ...repeat('sunset', 2),
  ...repeat('seaside', 2),
  ...repeat('zephyr', 3),
  ...repeat('zebra', 2),
  ...repeat('zone', 2),
  ...repeat(LANA, 1),
  ...repeat('photo', 4),
  ...repeat('9:16', 2),
  ...Array.from({ length: 10 }, (_, i) => repeat(`sample_${String(i).padStart(2, '0')}`, 1)).flat(),
]

/** The whole-library counts — the store's `items` are the whole library, not the page. */
const COUNTS = countTags(CORPUS)

function tagsOf(prefix: string, limit?: number): string[] {
  return tagSuggestions(COUNTS, prefix, limit).map((chip) => chip.tag)
}

/* ═══════════════════════════════════════════════════════════════════
 * 1 · THE EMPTY FIELD NEVER SUGGESTS
 * ═══════════════════════════════════════════════════════════════════ */
describe('tag suggestions · an empty field has nothing to suggest', () => {
  it('returns nothing for `""` and for whitespace, which is what keeps the panel shut', () => {
    expect(tagSuggestions(COUNTS, '')).toEqual([])
    expect(tagSuggestions(COUNTS, '   ')).toEqual([])
    // An underscore-only needle is still a needle — `trim()` leaves `'_'` alone —
    // but no vocabulary word STARTS with one, so it matches nothing and the panel
    // stays shut rather than offering the whole library.
    expect(tagSuggestions(COUNTS, '_')).toEqual([])
  })

  it('is driven by the DRAFT, so it can be open while the store query is still pending', () => {
    // The 300ms debounce means the panel must not be a function of `store.query`.
    // Proved structurally: this pure function is handed the draft text, and the
    // component test asserts the menu opens before the store is written.
    expect(tagsOf('s')).not.toEqual([])
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 2 · THE PREFIX RULE — word-boundary, not whole-tag
 * ═══════════════════════════════════════════════════════════════════ */
describe('tag suggestions · the typed prefix', () => {
  it('matches the START of the tag', () => {
    expect(tagsOf('kei')).toEqual(['keiko_tanaka'])
  })

  it('matches a LATER underscore-delimited word, which is why this is not `startsWith`', () => {
    // The vocabulary is `snake_case`: `reiko_kaneko` is one tag, and a reader who
    // types `kane` is looking for exactly it — the prefix of its SECOND word. A
    // whole-tag `startsWith` would answer nothing, which reads as a broken dropdown.
    expect(tagsOf('kane')).toEqual(['reiko_kaneko'])
  })

  it('does NOT match mid-word: `eko` sits inside `reiko` yet reaches nothing', () => {
    // The bound that makes the rule a PREFIX rule. `eko` is a substring of three
    // corpus tags and a prefix of none, so a rule that offered anything for it
    // would be a substring rule wearing a prefix name.
    expect(tagsOf('eko')).toEqual([])
  })

  it('a whole-tag prefix still matches every tag that carries it, ordered by count', () => {
    // `ke` is a prefix of `keiko_tanaka` (3 rows) AND of `kekkon` (1 row): the
    // rule cannot tell them apart, because there is nothing to tell apart — both
    // are words the reader could have meant by typing it.
    expect(tagsOf('ke')).toEqual(['keiko_tanaka', 'kekkon'])
  })

  it('is case-insensitive, because the corpus is lower-case and the reader is not', () => {
    expect(tagsOf('KEI')).toEqual(['keiko_tanaka'])
  })

  it('carries the RAW key and the DECODED label, so the menu cannot filter on a prettified tag', () => {
    const [hit] = tagSuggestions(COUNTS, 'lana')
    expect(hit?.tag).toBe(LANA)
    expect(hit?.label).toBe("lana's mother")
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 3 · THE RANKING — count DESC, then ALPHABETICAL
 * ═══════════════════════════════════════════════════════════════════ */
describe('tag suggestions · the ranking is the sidebar group ranking', () => {
  it('puts the biggest count first', () => {
    // `s` catches `studio` (5), the `seaside`/`sunset` tie (2 each) and the ten
    // `sample_*` rows (1 each); the cap keeps the head of the ranking.
    expect(tagsOf('s')).toEqual([
      'studio',
      'seaside',
      'sunset',
      'sample_00',
      'sample_01',
      'sample_02',
      'sample_03',
      'sample_04',
    ])
  })

  it('breaks a count tie ALPHABETICALLY, and it is a real tie here', () => {
    expect(COUNTS.get('seaside')).toBe(COUNTS.get('sunset'))
    const ranked = tagsOf('s')
    expect(ranked.indexOf('seaside')).toBeLessThan(ranked.indexOf('sunset'))
  })

  it('never offers a META tag or an aspect auto-tag', () => {
    // Both exclusions come from `countTags`, so the menu and the sidebar groups can
    // never disagree about which tags EXIST. On the live corpus that is `photo` on
    // ~96% of rows, and a menu led by it would be useless.
    expect(tagsOf('photo')).toEqual([])
    expect(tagsOf('9')).toEqual([])
    expect(tagsOf('photo').concat(tagsOf('video'))).toEqual([])
  })

  it('orders identically to `sidebarGroups` for the same tags', () => {
    // `z*` catches exactly three of the corpus's tags, all in `general` (no cat_map
    // is loaded, so every tag merges — the same answer an unknown tag gets).
    const suggested = tagsOf('z')
    const grouped = sidebarGroups(CORPUS, {})
      .flatMap((group) => group.chips)
      .map((chip) => chip.tag)
      .filter((tag) => suggested.includes(tag))
    expect(suggested.length).toBe(3)
    expect(grouped).toEqual(suggested)
  })

  it('is ONE comparator, named once and sorted with by both call sites', () => {
    // A behavioural tie can be re-broken identically in two places by accident and
    // still pass §3 above, because both would be alphabetical. This is the pin that
    // makes the rule SINGLE rather than coincidentally equal.
    const clean = stripSfcComments(readUi('use-gallery-sidebar-groups.ts'))
    const declared = clean.match(/function byCountThenTag\b/g) ?? []
    expect(declared, 'byCountThenTag must be declared exactly once').toHaveLength(1)
    expect(clean).toContain('bucket.sort(byCountThenTag)')
    expect(clean).toContain('ranked.sort(byCountThenTag)')
    // And neither site hand-rolls the comparison inline any more.
    expect(clean).not.toMatch(/\.sort\(\(\s*\w+\s*,\s*\w+\s*\)\s*=>/)
  })
})

/* ═══════════════════════════════════════════════════════════════════
 * 4 · THE CAP
 * ═══════════════════════════════════════════════════════════════════ */
describe('tag suggestions · the list is capped', () => {
  it('offers at most MAX_TAG_SUGGESTIONS, keeping the head of the ranking', () => {
    const shown = tagsOf('sample')
    expect(shown).toHaveLength(MAX_TAG_SUGGESTIONS)
    // All ten match at count 1, so the cap decides on the alphabetical tie-break:
    // the head is `sample_00` upward, never an arbitrary slice of a scan.
    expect(shown).toEqual(['sample_00', 'sample_01', 'sample_02', 'sample_03', 'sample_04', 'sample_05', 'sample_06', 'sample_07'])
  })

  it('takes an explicit limit, and never returns more than it', () => {
    expect(tagSuggestions(COUNTS, 'sample', 3).map((chip) => chip.tag)).toEqual([
      'sample_00',
      'sample_01',
      'sample_02',
    ])
    expect(tagSuggestions(COUNTS, 'sample', 0)).toEqual([])
  })

  it('caps at a number a 260px panel can show without scrolling past the fold', () => {
    // `.gv-panel`'s content box is 260 − 20 − 20 = 218px, and a row is 12px of type
    // plus 6px of padding plus the 4px row gap, so 8 rows is 192px. A ninth would
    // run under the card's `max-height` and open an inner scrollbar on the most
    // ordinary interaction in the panel.
    expect(MAX_TAG_SUGGESTIONS).toBe(8)
  })
})