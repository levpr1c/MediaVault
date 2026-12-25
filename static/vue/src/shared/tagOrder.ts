/**
 * The ONE category order for every tag panel in the app.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 * A tag panel is not an alphabetised dictionary: the reader scans it for "who
 * made this" first, then "who is it", then "what series", and only then the
 * wall of general tags. Both screens that render such a panel already agree on
 * that intent — content-mgmt's comic viewer shows COPYRIGHT / CHARACTER /
 * ARTIST / GENERAL / META — but the mediavault lightbox used to render
 * whatever order the source payload happened to build its
 * `tags_by_category` object in, and the search payload builds it
 * GENERAL-first. Two panels, two orders, same data.
 *
 * The categories themselves come from the server (`tag_categories`, served by
 * `GET /api/categories` in `c.name` order, which is alphabetical and therefore
 * happens to match this list). This constant is the CLIENT's statement of the
 * order so the result never depends on an object's insertion order nor on
 * alphabetical coincidence.
 *
 * Unknown categories sort after the known ones, alphabetically among
 * themselves — a new category added on the server shows up somewhere stable
 * instead of jumping to the top of every panel.
 */

/** Единый порядок категорий для всех панелей тегов (включая лайтбокс поиска):
 *  copyright → character → artist → general → meta, затем служебные. */
export const CATEGORY_ORDER = [
  'copyright',
  'character',
  'artist',
  'general',
  'meta',
  'translator',
  'language',
  'category',
] as const

/** Rank of one category name; unknown names rank after every known one. */
export function categoryRank(name: string): number {
  const index = (CATEGORY_ORDER as readonly string[]).indexOf(name)
  return index === -1 ? CATEGORY_ORDER.length : index
}

/** Comparator for `Array.prototype.sort` over category NAMES. */
export function compareCategories(a: string, b: string): number {
  const diff = categoryRank(a) - categoryRank(b)
  return diff !== 0 ? diff : a.localeCompare(b)
}

/** Same categories, ordered. Never mutates the input. */
export function sortCategoryNames(names: Iterable<string>): string[] {
  return [...names].sort(compareCategories)
}
