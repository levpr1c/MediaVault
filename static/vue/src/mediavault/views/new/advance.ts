/**
 * The watermark arithmetic — pure, so it is unit-tested without a DOM.
 *
 * ── WHAT "MARK AS SEEN" MEANS, STATED ONCE ──────────────────────────────────
 * `/api/new/advance` takes ONE row: `{ tag, source, last_id }`. The page shows a
 * mixed feed from several sources, so one click becomes ONE CALL PER SOURCE,
 * each carrying the newest post that source contributed to the feed — the last
 * thing the reader actually saw from it.
 *
 * Three rules, each of which was a way to get this wrong:
 *
 *  1. `last_id` is the newest SHOWN post, not the first. Taking the first would
 *     move the watermark backwards on a `since` feed, which hides posts the
 *     reader has not seen yet and never says so.
 *  2. Ordering is by `created_at`, with the id as a tie-break — NOT by array
 *     position. The endpoint is free to interleave sources, and a source may
 *     return posts out of order; array order would then elect an arbitrary row.
 *  3. One entry per source. Two bodies for one source would write the same
 *     watermark twice, and the second would win by accident of timing.
 */

import type { AdvanceBody, NewPost } from './types'

/** `created_at` → epoch ms, or `-Infinity` for an unparseable one so it never wins. */
function timeOf(post: NewPost): number {
  const parsed = Date.parse(post.created_at)
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
}

/**
 * Ids are `string | number`, so they cannot be compared with `>` across sources.
 * Numeric ids compare numerically; anything else compares as a string, and the
 * two never mix (a source is consistent about which one it uses).
 */
function idBeats(candidate: NewPost, incumbent: NewPost): boolean {
  if (typeof candidate.id === 'number' && typeof incumbent.id === 'number') {
    return candidate.id > incumbent.id
  }
  return String(candidate.id) > String(incumbent.id)
}

/** The newest post per source. Insertion-ordered by first appearance. */
export function newestPerSource(posts: readonly NewPost[]): Map<string, NewPost> {
  const newest = new Map<string, NewPost>()
  for (const post of posts) {
    if (typeof post?.source !== 'string' || post.source === '') continue
    const incumbent = newest.get(post.source)
    if (incumbent === undefined) {
      newest.set(post.source, post)
      continue
    }
    const delta = timeOf(post) - timeOf(incumbent)
    // A tie is decided by id so the choice is stable across two identical runs.
    if (delta > 0 || (delta === 0 && idBeats(post, incumbent))) newest.set(post.source, post)
  }
  return newest
}

/**
 * `last_id` goes out as a NUMBER when it can be read as one.
 *
 * The contract types the post id loosely, but the writer is typed strictly:
 * `POST /api/new/advance` parses `last_id` with `int(...)` and 400s on anything
 * that is not one. A numeric string would survive that conversion, so this is
 * not a bug fix — it is keeping the request's own type honest, so the body reads
 * the same as the model it is written into.
 */
function asLastId(id: string | number): string | number {
  if (typeof id === 'number') return id
  const numeric = Number(id)
  return Number.isFinite(numeric) ? numeric : id
}

/** The bodies `markSeen()` posts, one per source. Empty feed → empty array, never a call. */
export function advanceTargets(posts: readonly NewPost[], tag: string): AdvanceBody[] {
  if (tag === '') return []
  return [...newestPerSource(posts).values()].map((post) => ({
    tag,
    source: post.source,
    last_id: asLastId(post.id),
  }))
}
