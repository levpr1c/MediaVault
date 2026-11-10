/**
 * The strip's vocabulary, trimmed to what the feeds page uses.
 *
 * `bucketByCategory` / `diversifyByCategory` lived here for the old "popular tags"
 * strip, which the feeds page does not have (the owner: «период я бы убрал», and the
 * strip went with it). They were deleted rather than kept warm: a divergent-order
 * helper nothing calls is a trap for the next reader.
 *
 * What survives is the part the artist picker needs — the category of a tag and the
 * colour of its dot — because "только теги категории artist" is a rule the UI has
 * to be able to state, and a dot that is invisible for an unknown category is a
 * worse answer than the accent.
 */

/** Categories the local DB uses. Order is the picker's priority when it groups. */
export const CATEGORY_ORDER: readonly string[] = ['artist', 'copyright', 'character', 'general', 'meta']

/** `general` for anything the local category table does not name — it is the default bucket. */
export function categoryOf(category: string | null | undefined): string {
  const raw = (category ?? '').trim().toLowerCase()
  return raw === '' ? 'general' : raw
}

/**
 * The dot beside a tag in the typeahead. Five live categories, each with a token;
 * anything else falls back to the accent, which is also what the gallery's sidebar
 * does for an uncategorised tag. A category token that does not exist must not leave
 * the dot invisible, hence the fallback.
 */
export function categoryColor(category: string | null | undefined): string {
  return `var(--cat-${categoryOf(category)}, var(--accent))`
}
