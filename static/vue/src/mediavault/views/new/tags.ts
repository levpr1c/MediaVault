/**
 * The strip's vocabulary rules — pure, and the reason the strip is not just
 * "whatever the endpoint sent, in order".
 *
 * ── WHY A CLIENT-SIDE PASS EXISTS AT ALL ────────────────────────────────────
 * The owner's spec is explicit: the strip must be "drawn from DIFFERENT
 * categories (artist / copyright / character / general)". A `top-tags` endpoint
 * counting rows in a local library answers a different question, and on this
 * corpus it answers it overwhelmingly: 2728 of 2832 rows carry no real tag, and
 * the tagged remainder skews general. So a raw `ORDER BY count DESC LIMIT 15`
 * can return fifteen general tags — popular, and useless as an entry point.
 *
 * This module therefore REORDERS AND BOUNDS the list it is given:
 *
 *   · round-robin across categories, so the CHOSEN SET spans the taxonomy
 *     instead of being whichever bucket happens to be biggest;
 *   · at most `maxPerCategory` (4) chips per category, so a single bucket cannot
 *     own more than a quarter of the strip and the rest stay visible;
 *   · leftover slots are filled from the per-category overflow once every
 *     category has offered its share — a strip is never short just because it
 *     was diverse;
 *   · the chosen set is then ordered by COUNT DESCENDING (ties keep the
 *     endpoint's order), because the strip is titled "popular": a chip row whose
 *     numbers jump 128 · 412 · 268 · 902 reads as unsorted data, and the reader
 *     has no way to tell the selection rule from noise.
 *
 * Diversity is a property of the SET, popularity is a property of the ORDER.
 * It never invents a tag, never re-counts one, and never drops one that fits.
 * Anything it cannot place is simply not shown, which is the one behaviour a
 * caller can predict without reading this file.
 */

import type { TagStat } from './types'

/** Categories the local DB uses. Order is the strip's priority when counts tie. */
export const CATEGORY_ORDER: readonly string[] = ['artist', 'copyright', 'character', 'general', 'meta']

/** How many chips one category may hold before its overflow has to wait for a free slot. */
const DEFAULT_MAX_PER_CATEGORY = 4

/** `general` for anything the local category table does not name — it is the default bucket. */
export function categoryOf(tag: TagStat): string {
  const raw = (tag.category ?? '').trim().toLowerCase()
  return raw === '' ? 'general' : raw
}

/**
 * Category rank: known categories in their declared order, unknown ones after
 * them, alphabetically. Deterministic, so two identical payloads render
 * identically — and a category the backend invents later lands at the end
 * instead of vanishing.
 */
function rankOf(category: string): number {
  const index = CATEGORY_ORDER.indexOf(category)
  return index >= 0 ? index : CATEGORY_ORDER.length
}

interface Bucket {
  category: string
  rows: TagStat[]
}

/** Group by category, preserving the endpoint's own count-descending order inside each bucket. */
export function bucketByCategory(tags: readonly TagStat[]): Bucket[] {
  const buckets = new Map<string, TagStat[]>()
  for (const tag of tags) {
    if (typeof tag?.tag !== 'string' || tag.tag === '') continue
    const category = categoryOf(tag)
    const rows = buckets.get(category)
    if (rows === undefined) buckets.set(category, [tag])
    else rows.push(tag)
  }
  return [...buckets.entries()]
    .map(([category, rows]) => ({ category, rows }))
    .sort((a, b) => rankOf(a.category) - rankOf(b.category) || a.category.localeCompare(b.category))
}

/**
 * Round-robin, bounded per category, then overflow-fill, then sorted by count.
 *
 * Ties inside a category keep the endpoint's order, and ties across the final
 * sort keep the position they were picked at — so two identical payloads render
 * identically, which is what makes the strip screenshot-checkable.
 */
export function diversifyByCategory(
  tags: readonly TagStat[],
  limit: number,
  maxPerCategory: number = DEFAULT_MAX_PER_CATEGORY,
): TagStat[] {
  if (limit <= 0) return []
  const buckets = bucketByCategory(tags)
  const picked: TagStat[] = []
  const cursors = buckets.map(() => 0)
  const taken = new Map<string, number>()

  // Pass 1 — diversity: one chip per category per turn, until every bucket is
  // either exhausted or at its cap.
  let progressed = true
  while (picked.length < limit && progressed) {
    progressed = false
    for (let b = 0; b < buckets.length && picked.length < limit; b += 1) {
      const bucket = buckets[b]
      const used = taken.get(bucket.category) ?? 0
      if (used >= maxPerCategory) continue
      const row = bucket.rows[cursors[b]]
      if (row === undefined) continue
      cursors[b] += 1
      taken.set(bucket.category, used + 1)
      picked.push(row)
      progressed = true
    }
  }

  // Pass 2 — fill: the caps were the point of pass 1, not a permanent ceiling.
  if (picked.length < limit) {
    for (let b = 0; b < buckets.length && picked.length < limit; b += 1) {
      const bucket = buckets[b]
      for (let i = cursors[b]; i < bucket.rows.length && picked.length < limit; i += 1) {
        picked.push(bucket.rows[i])
      }
    }
  }

  // Pass 3 — popularity order. `Array#sort` is stable, so equal counts keep the
  // pick order rather than shuffling between two runs.
  return picked
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (b.row.count ?? 0) - (a.row.count ?? 0) || a.index - b.index)
    .map((entry) => entry.row)
}

/**
 * The dot beside each chip. Five live categories, each with a token; anything
 * else falls back to the accent, which is also what the sidebar's chips do for
 * an uncategorised tag. A category token that does not exist must not leave the
 * dot invisible, hence the fallback.
 */
export function categoryColor(category: string): string {
  const safe = categoryOf({ tag: '', category, count: 0 })
  return `var(--cat-${safe}, var(--accent))`
}
