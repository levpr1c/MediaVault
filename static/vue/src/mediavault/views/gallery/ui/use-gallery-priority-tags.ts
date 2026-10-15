/**
 * The gallery tile's FIXED FOUR-SLOT tag strip — `artist`, `copyright`,
 * `character`, and the single most POPULAR general tag on the same post.
 *
 * ── WHY A PRIORITY STRIP AT ALL ──────────────────────────────────────────────
 * The tile used to render the first five tags the scraper happened to write, in
 * CSV order. On the live corpus that is dominated by `1girl`, `absurdres` and
 * `3d` — three pixels of taxonomy on 96% of cards — and the two tags that
 * actually identify the post (`shexyo`, `bleach`) lose to them by position. Four
 * NAMED slots fix that without inventing a ranking: the identity slots are read
 * from the live taxonomy, and the only slot that ranks anything ranks by
 * library-wide frequency, which is the one number the reader can act on
 * ("what else is tagged like this?") and never by row order, which is an
 * artefact of the scan.
 *
 * ── A MISSING SLOT IS NOT BACKFILLED ─────────────────────────────────────────
 * This is the whole contract, and it is why {@link pickPriorityTags} returns an
 * array of RESOLVED slots rather than four nullable ones: a post with no artist
 * yields three chips, and there is no code path anywhere that can put a general
 * tag where the artist slot was. Backfilling would make the strip lie about
 * what it knows — `1girl` rendered in the artist position is a category error a
 * reader cannot see.
 *
 * ── WHY THE COUNTS LIVE HERE AND NOT IN THE TILE ────────────────────────────
 * The sidebar already computes exactly this number (`countTags`,
 * `use-gallery-sidebar-groups.ts:288-298`) over the whole library. A second copy
 * would be a second answer wearing the same label, and the tile renders 30 rows
 * on a page — recomputing per tile is O(n·m) for one number. So the counts are
 * a module-level cache, exactly as the taxonomy itself is, and {@link
 * ensureTagCounts} is the one writer.
 *
 * ── WHY THE FAMILY AND COLOUR MAPS ARE PARAMETERS ───────────────────────────
 * `sidebarGroups` takes the same seam (`use-gallery-sidebar-groups.ts:328-332`)
 * for the same reason: with the live taxonomy unfetched every tag merges into
 * `general`, so a suite that read the module cache would prove nothing. The
 * DEFAULTS are the live values, so the one-argument call is the tile's call and
 * the three-argument call is what makes the rules provable.
 */

import { ref, shallowRef } from 'vue'

import type { GalleryFile } from '../core/types'
import {
  categoryMap,
  countTags,
  isRenderableTag,
  resetCategoryMap,
  type TagFamily,
} from './use-gallery-sidebar-groups'

/**
 * ── THE TAG-FREQUENCY CACHE ──────────────────────────────────────────────────
 * `shallowRef` for the reason `FAMILY_OF` is one (`:147`): a flat lookup table
 * re-assigned wholesale, where deep reactivity over every entry would be pure
 * overhead on the render path. The `version` counter is the part that matters —
 * a `computed` that read the previous `Map` object is not invalidated by
 * assigning a new one, so the counter is what a reader subscribes to. This is
 * `CATEGORIES_VERSION` (`use-gallery-sidebar-groups.ts:148`) verbatim.
 */
const TAG_COUNTS = shallowRef<ReadonlyMap<string, number>>(new Map())
const TAG_COUNTS_VERSION = ref(0)

/** The array the current counts were built from — the memo key, by IDENTITY. */
let counted: readonly GalleryFile[] | null = null

/**
 * Count the library, at most once per `items` identity.
 *
 * Identity and not contents: the store hands out a NEW array per page
 * (`useGallery.ts:fetchPage`), so a contents comparison would rescan on every
 * page and a per-tile call would rescan on every render. The array identity is
 * the only stable key the caller owns.
 *
 * The `version` bump is deliberately INSIDE the identity check — bumping it for
 * an unchanged corpus would invalidate every `computed` reading {@link
 * tagCounts} on every render for no new number.
 */
export function ensureTagCounts(items: readonly GalleryFile[]): void {
  if (counted === items) return
  counted = items
  TAG_COUNTS.value = countTags(items)
  TAG_COUNTS_VERSION.value += 1
}

/** Reactive read of the cached counts. Reading this inside a `computed` subscribes it. */
export function tagCounts(): ReadonlyMap<string, number> {
  // Touched so the subscription exists even though the read itself is a no-op.
  void TAG_COUNTS_VERSION.value
  return TAG_COUNTS.value
}

/**
 * The invalidation counter, for a `computed` that must depend on the counts
 * without holding a reference to the `Map` — `computed(() => { void
 * tagCountsVersion(); return pickPriorityTags(item) })`.
 */
export function tagCountsVersion(): number {
  return TAG_COUNTS_VERSION.value
}

/**
 * Drop the cache. Tests and any future "the library changed" invalidation —
 * the tag-count counterpart of `resetCategoryMap` (`:205`), and the reason the
 * two are dropped together is that the popular slot's ranking is only meaningful
 * against the taxonomy it was counted under.
 */
export function resetPriorityTags(): void {
  counted = null
  TAG_COUNTS.value = new Map()
  TAG_COUNTS_VERSION.value += 1
  resetCategoryMap()
}

/** One resolved slot. `colour` is `undefined` when the map does not cover the tag. */
export interface PriorityTag {
  /** The DB key verbatim — the identity a tag filter runs on. Never prettified. */
  readonly tag: string
  /** `'artist' | 'copyright' | 'character' | 'general'` — `'meta'` never fills a slot. */
  readonly family: TagFamily
  /** `undefined` when `categories` has no entry. Never invented — see `sidebarChipPaint`. */
  readonly colour: string | undefined
}

/** What a taxonomy family means to the strip. */
type FamilyRole = 'identity' | 'general' | 'drop'

/**
 * EXHAUSTIVE over `TagFamily` by construction: `Record<TagFamily, FamilyRole>`
 * is an object literal indexed by a `TagFamily`, so a sixth family the taxonomy
 * invents tomorrow is a TYPECHECK error at this line rather than an `if` that
 * silently becomes `general`. A `Map` was the wrong shape here — its `get`
 * returns `| undefined`, and the `?? 'general'` that satisfies the type checker
 * also swallowed a bad family name at runtime.
 *
 * `'meta'` is `'drop'` because it is an auto-generated marker, not reader
 * taxonomy — `absudres`, `absurdres` — and the sidebar already declines to render
 * a fifth group for it (`use-gallery-sidebar-groups.ts:16-24`). A taxonomy
 * `'general'` tag is the ONLY candidate for the popular slot; a tag the taxonomy
 * does not mention merges into it, exactly as `sidebarGroups:336` merges.
 */
const SLOT_OF_FAMILY: Record<TagFamily, FamilyRole> = {
  artist: 'identity',
  copyright: 'identity',
  character: 'identity',
  general: 'general',
  meta: 'drop',
}

/**
 * The three IDENTITY slots, in the order they are rendered. The fourth slot is
 * not here because it is not an identity — see the popular-slot note below.
 */
const IDENTITY_SLOTS: readonly TagFamily[] = ['artist', 'copyright', 'character']

/**
 * Which IDENTITY slots are chosen by FREQUENCY rather than by position — and the
 * answer is `copyright` ALONE, which is an asymmetry and not an oversight.
 *
 * OWNER DECISION 2026-10-14: «у поста может быть несколько вариантов копирайта,
 * показывай самый популярный».
 *
 *   - `copyright` is the one identity slot that is genuinely MULTI-VALUED in these
 *     taxonomies. Danbooru and Rule34 both file a franchise, its aliases and its
 *     spinoffs as separate copyright tags on the same row — `bleach`, `rebirth`,
 *     `memories_of_bleach` are one franchise — and which of them leads the CSV is
 *     the scraper's ordering, not the reader's claim about their own post. So the
 *     library-wide count is the one number that answers "which of these identifies
 *     this post best?".
 *   - `artist` is one credit per row and `character` one subject per row in the
 *     same taxonomies. "The most popular artist on this post" has no interesting
 *     answer, and the artist slot is an IDENTITY: the existing contract is
 *     first-in-source, pinned by `GalleryPriorityTags.test.ts` and
 *     `GalleryTilePriorityTags.test.ts`.
 *
 * It is declared as DATA rather than as an `if` so that widening it is a one-line,
 * greppable change a reviewer can see, and so a test can assert the scope directly
 * instead of inferring it from behaviour.
 */
const POPULAR_IDENTITY_SLOTS: readonly TagFamily[] = ['copyright']

/**
 * The single "best of these candidates" rule: library count DESCENDING, then the
 * tag ALPHABETICALLY ascending — the tie-break `use-gallery-sidebar-groups.ts:343`
 * already ships, copied because it is the one already shipped. The reference
 * tie-broke on arrival index, and arrival order is an artefact of the row scan that
 * changes when the page changes; a strip whose chip moves on a page turn is
 * unreadable.
 *
 * ONE function for both callers (the popular general slot and, since 2026-10-14,
 * the copyright slot) so the two cannot be given different tie-breaks later. It
 * reads every count as `?? 0`, which is the answer for a tag the library has never
 * seen: every candidate then ties at zero and alphabetical decides. That is
 * deterministic, which is the only property this ranking actually needs.
 */
function bestByFrequency(candidates: readonly string[], counts: ReadonlyMap<string, number>): string | undefined {
  let best: string | undefined
  for (const tag of candidates) {
    if (best === undefined) {
      best = tag
      continue
    }
    const mine = counts.get(tag) ?? 0
    const theirs = counts.get(best) ?? 0
    if (mine > theirs || (mine === theirs && tag < best)) best = tag
  }
  return best
}

/**
 * The four slots of a tile's tag strip, in RENDER order, with every slot the
 * post could not fill simply ABSENT.
 *
 * Pure and total. `item.tags` is a CSV column out of the live DB
 * (`db_index.py:106-110`), so `''`, `',,,'` and whitespace are ordinary values
 * rather than corruption: they yield an empty strip and never a throw.
 *
 * ── THE THREE IDENTITY SLOTS ────────────────────────────────────────────────
 * Two of them are the FIRST tag of the family in SOURCE order, not the most
 * frequent one: `artist` and `character`. A post names its artist once and its
 * subject once, and which of two artists is listed first is the poster's claim
 * about their own post — ranking that by library frequency would answer a question
 * nobody asked.
 *
 * `copyright` is the exception, and it is the exception ON PURPOSE: it is the one
 * identity slot that is genuinely multi-valued in these taxonomies, so the owner
 * asked for the most popular variant there and only there. See
 * {@link POPULAR_IDENTITY_SLOTS}.
 *
 * ── THE POPULAR SLOT ────────────────────────────────────────────────────────
 * The general tag with the highest count in {@link tagCounts}, ties broken
 * ALPHABETICALLY ascending — `use-gallery-sidebar-groups.ts:343`'s tie-break,
 * copied because it is the one already shipped: the reference tie-broke on arrival
 * index, and arrival order is an artefact of the row scan that changes when the
 * page changes. A strip whose fourth chip moves on a page turn is unreadable. That
 * rule is {@link bestByFrequency}, which the copyright slot now shares.
 *
 * Counts are read as `?? 0`, which is the answer for a tag the library has never
 * seen: every candidate then ties at zero and alphabetical decides. That is
 * deterministic, which is the only property this slot actually needs.
 *
 * ── THE FAMILY MAP IS CASE-FOLDED, THE COUNTS ARE NOT ───────────────────────
 * Segments are lower-cased because the live `cat_map` is stored lower-cased
 * (`use-gallery-sidebar-groups.ts:175`). `countTags` keys the raw CSV segment
 * verbatim, so on a corpus with mixed-case tags the taxonomy lookup would
 * resolve and the count would miss — the Danbooru/Rule34 vocabulary is
 * lower-case, so the two agree today and the `?? 0` above keeps the miss total.
 */
export function pickPriorityTags(
  item: GalleryFile,
  categories: Readonly<Record<string, string>> = {},
  familyOf: ReadonlyMap<string, TagFamily> = categoryMap(),
): readonly PriorityTag[] {
  const counts = tagCounts()
  const candidates = new Map<TagFamily, string[]>()
  const generals: string[] = []

  for (const raw of item.tags.split(',')) {
    const tag = raw.trim().toLowerCase()
    if (!isRenderableTag(tag)) continue
    // The live merge (`sidebarGroups:336`): an uncategorised tag is a general tag,
    // never a drop.
    const family = familyOf.get(tag) ?? 'general'
    const kind = SLOT_OF_FAMILY[family]
    if (kind === 'drop') continue
    if (kind === 'general') {
      // A repeated segment is deliberately NOT de-duplicated: only one general tag
      // is ever emitted, and a tag that filled an identity slot cannot also be a
      // general candidate, so duplicates cannot change which tag wins.
      generals.push(tag)
      continue
    }
    const bucket = candidates.get(family)
    if (bucket === undefined) candidates.set(family, [tag])
    else bucket.push(tag)
  }

  const slots: PriorityTag[] = []
  for (const family of IDENTITY_SLOTS) {
    const pool = candidates.get(family)
    if (pool === undefined) continue
    // A ranked family takes its best candidate; a positional one takes its first.
    // Either way exactly ONE chip is emitted, so a post with four copyright variants
    // still shows one copyright chip.
    const tag =
      POPULAR_IDENTITY_SLOTS.includes(family) ? bestByFrequency(pool, counts) : pool[0]
    if (tag !== undefined) slots.push({ tag, family, colour: categories[tag] })
  }

  const best = bestByFrequency(generals, counts)
  if (best !== undefined) slots.push({ tag: best, family: 'general', colour: categories[best] })

  return slots
}

/** Which way the row's OWN pixels run. `undefined` when the size is unknown. */
export type Orientation = 'landscape' | 'portrait' | 'square'

/**
 * Orientation from the row's own intrinsic size, exactly as `gallery.js:388-391`
 * does — including its `width > 0 && height > 0` guard, verbatim.
 *
 * `0 × 0` is therefore UNKNOWN, never square. The column default is 0, all 85
 * videos are 0/0, and `media_helpers.py:230-236` returns `(0,0)` when PIL fails.
 * Legacy emits no `data-orient` for them, so the wash falls back to its own
 * `center bottom`. Emitting `square` would assert a 1:1 frame the row never
 * carried.
 *
 * `null` / `undefined` are added to the guard because the wire can hand back a
 * missing dimension even though the current column cannot — a missing side is
 * exactly as unknown as a zero one, and the function is total so a tile can call
 * it without a guard of its own. A `NaN` side behaves as it always did: both
 * comparisons are false and the row reads as `square`, because `NaN` cannot
 * reach here — the column is `INTEGER NOT NULL`.
 */
export function orientationOf(
  width: number | null | undefined,
  height: number | null | undefined,
): Orientation | undefined {
  if (width === null || width === undefined || height === null || height === undefined) {
    return undefined
  }
  if (width <= 0 || height <= 0) return undefined
  if (width > height) return 'landscape'
  return height > width ? 'portrait' : 'square'
}