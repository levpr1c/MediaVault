/**
 * The five META words the gallery's own search can answer, as PSEUDO-TAGS.
 *
 * ── WHY THIS EXISTS AT ALL (owner, 2026-11-29) ──────────────────────────────
 * The owner typed `video` and `photo` into the gallery's tag field and got
 * nothing. Both are META tags in the backend's sense — `META_TAGS` in
 * `src/app/config.py`, five words — and the gate that keeps them out of the
 * sidebar's vocabulary (`countTags` drops `META_TAGS`, because a `photo` pill on
 * 96% of the cards says nothing) was also keeping them out of this menu, so no
 * reader could select ANY of the five at all.
 *
 * They belong HERE, on the wall's filter, and not on the content-search page: the
 * gallery already holds the whole collection in memory
 * (`core/data/media.ts:14-21`), so answering them costs no request and keeps the
 * reader on the screen they are already looking at.
 *
 * ── ALL FIVE, EACH FROM ITS OWN MEANS ───────────────────────────────────────
 * `META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}` — and each word
 * asks a question the ROW can answer for itself, without a second copy of the
 * backend's list and without inventing vocabulary:
 *
 *  • `video`    → `type === 'video'`. `type` is the media discriminator
 *                 (`media_helpers.py:239-247`); there is no `kind` column here.
 *  • `photo`    → an IMAGE with no non-META tag. `fetched` is
 *                 `_has_non_meta_tags` computed server-side per row
 *                 (`media_gallery.py:167`), so this is the exact inverse of the
 *                 store's own `isTagged` on the image half of the corpus.
 *  • `gif`      → the PATH ends in `.gif`, case-insensitively. Measured live:
 *                 21 files. The extension is the only place this is said — an
 *                 image whose tags merely mention `gif` is not one (pinned in the
 *                 suite).
 *  • `animated` → the row's `tags` CSV carries `animated` as a WHOLE element.
 *  • `sound`    → the same, for `sound`.
 *
 * The last two compare whole comma-separated elements, never substrings:
 * `animated_gif` is a different tag and answers `animated` not at all — which is
 * the same whole-segment rule `carriesAllTags` applies to a real chip.
 *
 * ── PURE, LIKE EVERYTHING ELSE IN `core/` ───────────────────────────────────
 * No DOM, no Vue, no timers, no store access: the store's `carriesAllTags`
 * takes {@link matchesMetaTag} as one clause of its predicate, and the search
 * field takes {@link metaTagKeyOf} plus {@link countMetaTag} for its menu.
 */

import type { GalleryFile } from './types'

/** The pseudo-tag keys, as they are typed, stored and filtered. */
export type MetaTagKey = 'video' | 'photo' | 'gif' | 'animated' | 'sound'

/**
 * The whole vocabulary — `src/app/config.py`'s `META_TAGS`, transcribed. Only
 * one word can ever match a needle at a time (the match is on the WHOLE word),
 * so the order is cosmetic; exported so a test can enumerate it instead of
 * hard-coding the list twice.
 */
export const META_TAG_KEYS: readonly MetaTagKey[] = ['video', 'photo', 'gif', 'animated', 'sound']

/**
 * The pseudo-tag a typed needle names, or `null`.
 *
 * EXACT WORD, case-insensitive, trimmed. NOT a prefix and NOT a plural: the
 * project has no tag aliases (`services/tag_resolver.py` was deleted because
 * nothing consumed it), so `vid`, `videos`, `gifs` and `anim` are words this
 * gallery does not know rather than words it silently reinterprets. A reader who
 * types one of them still sees every real tag starting with it, which is the
 * same answer the menu gives for any other unknown word.
 */
export function metaTagKeyOf(value: string): MetaTagKey | null {
  const needle = value.trim().toLowerCase()
  for (const key of META_TAG_KEYS) {
    if (key === needle) return key
  }
  return null
}

/** `tags` is a CSV column, never JSON — split, trim, lower-case, drop blanks. */
function tagSegments(tags: string): string[] {
  return tags
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== '')
}

/** A WHOLE element of the CSV, never a substring — see the header. */
function hasTagSegment(item: GalleryFile, name: string): boolean {
  return tagSegments(item.tags).includes(name)
}

/** The `.gif` extension, case-insensitively; nothing else claims the word. */
const GIF_SUFFIX = '.gif'

/** Does this row survive selecting `key`? The one predicate, shared by the store and the counts. */
export function matchesMetaTag(key: MetaTagKey, item: GalleryFile): boolean {
  switch (key) {
    case 'video':
      return item.type === 'video'
    case 'photo':
      // `fetched` is a boolean for every mapped row (`core/data/media.ts:185`
      // narrows it with `=== true`), so the negation cannot read as «unknown».
      return item.type === 'image' && !item.fetched
    case 'gif':
      return item.path.toLowerCase().endsWith(GIF_SUFFIX)
    case 'animated':
      return hasTagSegment(item, 'animated')
    case 'sound':
      return hasTagSegment(item, 'sound')
  }
}

/**
 * How many of `items` `key` would keep — the number printed beside the menu
 * entry, so a pick is never a leap of faith.
 *
 * The CALLER picks the population, and both callers pass the whole library
 * (`store.items`) for the reason the sidebar's tag counts do: a count that
 * re-ranked itself as the reader filtered would be a different number wearing
 * the same label, and a tag chip's own count never moves either.
 */
export function countMetaTag(items: readonly GalleryFile[], key: MetaTagKey): number {
  let total = 0
  for (const item of items) {
    if (matchesMetaTag(key, item)) total += 1
  }
  return total
}
