/**
 * The two META words the gallery's own search can answer, as PSEUDO-TAGS.
 *
 * ── WHY THIS EXISTS AT ALL (owner, 2026-11-29) ──────────────────────────────
 * The owner typed `video` and `photo` into the gallery's tag field and got
 * nothing. Both are META tags in the backend's sense — `META_TAGS`
 * (`src/app/config.py`): `photo` is stamped on every image that carries no real
 * tag, and `video` is a media type, not a row in the tag tables at all. The
 * sidebar's own vocabulary is built by `countTags`, which drops META tags by
 * `isRenderableTag` precisely because a `photo` pill on 96% of the cards says
 * nothing — so the two words a reader is most likely to try were the two the
 * menu could never offer.
 *
 * They belong HERE, on the wall's filter, and not on the content-search page:
 * the gallery already holds the whole collection in memory
 * (`core/data/media.ts:14-21`), so answering these two costs no request and
 * keeps the reader on the screen they are already looking at.
 *
 * ── WHY TWO, AND ONLY TWO ───────────────────────────────────────────────────
 * `META_TAGS` has five members: `sound`, `animated`, `photo`, `video`, `gif`.
 * Only these two are answerable from the ROW as the payload delivers it —
 * `type` and `fetched` (`core/types.ts:50`, `:58`). The other three live inside
 * the `tags` CSV and were never renderable here; a reader who types `gif` still
 * gets the same empty menu they got before this module existed. Offering them
 * would mean publishing vocabulary the wall could not honestly filter on.
 *
 * ── THE PREDICATES ARE THE BACKEND'S, NOT NEW ONES ──────────────────────────
 *  • `video` → `type === 'video'`. `type` is the media discriminator
 *    (`media_helpers.py:239-247`); there is no `kind` column on the file row.
 *  • `photo` → an IMAGE with no non-meta tag. `fetched` is
 *    `_has_non_meta_tags` computed server-side for every row
 *    (`media_gallery.py:167`), so this is the exact inverse of the store's own
 *    `isTagged` on the image half of the corpus — the same flag the «Tagged»
 *    toggle reads, never a second copy of the meta-tag list.
 *
 * Both are also EXACTLY the two server-side predicates the endpoint already
 * accepts (`?type=` and `?tagged=0`), which is why they can be answered client-
 * side without inventing a meaning: the wall and the server would agree.
 *
 * ── PURE, LIKE EVERYTHING ELSE IN `core/` ───────────────────────────────────
 * No DOM, no Vue, no timers, no store access: the store's `carriesAllTags`
 * takes {@link matchesMetaTag} as one clause of its predicate, and the search
 * field takes {@link metaTagKeyOf} plus {@link countMetaTag} for its menu.
 */

import type { GalleryFile } from './types'

/** The pseudo-tag keys, as they are typed, stored and filtered. */
export type MetaTagKey = 'video' | 'photo'

/**
 * Ordered as the menu would read them if both ever matched at once (it cannot:
 * the match is on the WHOLE needle), and exported so a test can enumerate the
 * vocabulary instead of hard-coding it twice.
 */
export const META_TAG_KEYS: readonly MetaTagKey[] = ['video', 'photo']

/**
 * The pseudo-tag a typed needle names, or `null`.
 *
 * EXACT WORD, case-insensitive, trimmed. NOT a prefix and NOT a plural: the
 * project has no tag aliases (`services/tag_resolver.py` was deleted because
 * nothing consumed it), so `vid`, `videos` and `photos` are words this gallery
 * does not know rather than words it silently reinterprets. A reader who types
 * `videos` still sees every real tag starting with it, which is the same answer
 * the menu gives for any other unknown word.
 */
export function metaTagKeyOf(value: string): MetaTagKey | null {
  const needle = value.trim().toLowerCase()
  for (const key of META_TAG_KEYS) {
    if (key === needle) return key
  }
  return null
}

/** Does this row survive selecting `key`? The one predicate, shared by the store and the counts. */
export function matchesMetaTag(key: MetaTagKey, item: GalleryFile): boolean {
  switch (key) {
    case 'video':
      return item.type === 'video'
    case 'photo':
      // `fetched` is a boolean for every mapped row (`core/data/media.ts:185`
      // narrows it with `=== true`), so the negation cannot read as «unknown».
      return item.type === 'image' && !item.fetched
  }
}

/**
 * How many loaded rows `key` would keep — the number printed beside the menu
 * entry, so a pick is never a leap of faith.
 *
 * Over `store.items`, which is the whole library rather than the current page:
 * a count that moved when the reader turned a page would be a different number
 * wearing the same label (the rule `countTags` is held to).
 */
export function countMetaTag(items: readonly GalleryFile[], key: MetaTagKey): number {
  let total = 0
  for (const item of items) {
    if (matchesMetaTag(key, item)) total += 1
  }
  return total
}
