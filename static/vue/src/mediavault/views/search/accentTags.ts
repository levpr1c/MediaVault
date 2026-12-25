/**
 * Accent-tag selection for search result cards.
 *
 * The card used to print every category's first three tags plus a `+N` marker,
 * which led with the most generic tag in each bucket (`1girl`, `solo`,
 * `looking_at_viewer`) and buried what a post actually is about. This module
 * picks at most THREE chips across the whole `tags_by_category` map, ranked by
 * a TF-IDF-like rarity score against the local library's tag frequencies:
 *
 *   score = log((total + 1) / (count + 1)) × categoryWeight
 *
 * Identity categories (artist / copyright / character) outweigh `general`,
 * `meta` (and other non-content buckets like `language` / `category`) are
 * excluded, a static stoplist removes the universal booru filler that would
 * otherwise win on a tiny/unrelated library, and duplicates collapse to one
 * chip. The ordering is fully deterministic (score → category weight →
 * normalised tag), so a re-render never reshuffles a card's chips.
 *
 * When the frequency map is unavailable (endpoint failed, not loaded yet) the
 * selector falls back to category-priority ordering with the same stoplist.
 * Pure — no fetch, no Vue, no DOM.
 */

/** Payload of `GET /api/tags/frequencies`. */
export interface TagFrequencies {
  counts: Record<string, number>
  total: number
}

export interface AccentTag {
  /** Display spelling from the source payload. */
  tag: string
  /** Lower-cased category the tag arrived under. */
  category: string
  /** Ranking score (IDF × category weight, or category weight in fallback). */
  score: number
}

export const ACCENT_TAG_LIMIT = 3

/** Identity categories describe WHAT the post is; general tags describe how it looks. */
const CATEGORY_WEIGHT: Record<string, number> = {
  artist: 1.6,
  copyright: 1.5,
  character: 1.4,
  general: 1,
  uncategorized: 0.7,
  // Non-content buckets: never accent a post with a language/category/meta tag.
  meta: 0,
  language: 0,
  category: 0,
}

/**
 * Universal booru filler: tags that appear on huge fractions of posts and say
 * nothing about THIS one. Normalised form (lower-case, spaces/hyphens → `_`).
 * Applied even when frequencies are available, so a small library that happens
 * not to contain `1girl` yet still does not lead with it.
 */
export const GENERIC_TAGS: ReadonlySet<string> = new Set([
  '1girl', '1boy', '2girls', '2boys', '3girls', '3boys',
  'multiple_girls', 'multiple_boys', 'solo', 'solo_focus',
  'onegirl', 'oneboy', 'oneguy',
  'looking', 'looking_at_viewer', 'looking_back', 'looking_away',
  'smile', 'grin', 'open_mouth', 'closed_mouth', 'closed_eyes',
  'long_hair', 'short_hair', 'medium_hair', 'blonde_hair', 'brown_hair',
  'black_hair', 'white_hair', 'blue_hair', 'pink_hair', 'red_hair',
  'purple_hair', 'green_hair', 'grey_hair', 'silver_hair',
  'blue_eyes', 'red_eyes', 'green_eyes', 'brown_eyes', 'purple_eyes',
  'yellow_eyes', 'black_eyes', 'closed_eyes',
  'large_breasts', 'small_breasts', 'medium_breasts', 'breasts', 'nipples',
  'completely_nude', 'nude', 'naked', 'topless', 'bottomless',
  'standing', 'sitting', 'lying', 'kneeling', 'walking', 'running',
  'outdoors', 'indoors', 'indoor', 'outdoor',
  'simple_background', 'white_background', 'grey_background', 'black_background',
  'highres', 'absurdres', 'lowres', 'commentary', 'translated',
  'webm', 'animated', 'photo', 'video', 'image', 'tagme',
  'watermark', 'text', 'english_text', 'signature', 'blurry',
  'censored', 'uncensored', 'mosaic_censoring', 'bar_censor',
  'blush', 'sweat', 'saliva', 'tears', 'tongue', 'teeth',
  'gloves', 'boots', 'dress', 'skirt', 'shirt', 'panties', 'bra',
  'underwear', 'pantyhose', 'thighhighs', 'stockings', 'jewelry',
  'earrings', 'necklace', 'bow', 'ribbon', 'hair_ornament', 'hairband',
  'hat', 'uniform', 'school_uniform', 'swimsuit', 'collarbone', 'navel',
  'cleavage', 'ass', 'pussy', 'penis', 'sex', 'vaginal', 'cum',
  'erection', 'masturbation', 'spread_legs', 'spread_pussy',
  'from_behind', 'from_side', 'from_above', 'from_below', 'perspective',
  'depth_of_field', 'blurry_background', 'holding', 'hair_between_eyes',
  'ahoge', 'animal_ears', 'cat_ears', 'tail', 'wings', 'horns', 'halo',
  'weapon', 'sword', 'gun', 'blood', 'scenery', 'sky', 'clouds',
  'water', 'tree', 'flower', 'flowers', 'night', 'day', 'sunlight',
  'moon', 'stars', 'city', 'building', 'room', 'bed', 'chair', 'table',
])

/** Canonical comparison key for a tag (also how the stoplist is stored). */
export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/[\s-]+/g, '_')
}

export function isGenericTag(tag: string): boolean {
  return GENERIC_TAGS.has(normalizeTag(tag))
}

function categoryWeight(rawCategory: string): number {
  const cat = rawCategory.toLowerCase()
  if (cat in CATEGORY_WEIGHT) return CATEGORY_WEIGHT[cat]!
  return 1
}

function frequencyCount(counts: Record<string, number>, tag: string, norm: string): number {
  const raw = counts[tag] ?? counts[norm] ?? counts[tag.toLowerCase()]
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

/**
 * Rank and pick at most `limit` accent tags from a search result's grouped tags.
 *
 * @param tagsByCategory `item.tags_by_category` from the search payload
 * @param frequencies    local document frequencies, or null/undefined to use
 *                       the category-priority fallback
 * @param limit          max chips (defaults to 3)
 */
export function selectAccentTags(
  tagsByCategory: Record<string, string[]> | null | undefined,
  frequencies?: TagFrequencies | null,
  limit: number = ACCENT_TAG_LIMIT,
): AccentTag[] {
  if (!tagsByCategory || typeof tagsByCategory !== 'object' || limit <= 0) return []

  const hasFrequencies = (
    !!frequencies
    && !!frequencies.counts
    && typeof frequencies.counts === 'object'
    && typeof frequencies.total === 'number'
    && Number.isFinite(frequencies.total)
    && frequencies.total > 0
  )
  const total = hasFrequencies ? frequencies!.total : 0
  const counts = hasFrequencies ? frequencies!.counts : {}

  const picked = new Map<string, AccentTag>()

  for (const [rawCategory, tags] of Object.entries(tagsByCategory)) {
    if (!Array.isArray(tags)) continue
    const category = rawCategory.toLowerCase()
    const weight = categoryWeight(category)
    if (weight <= 0) continue

    for (const rawTag of tags) {
      if (typeof rawTag !== 'string') continue
      const tag = rawTag.trim()
      if (!tag) continue
      const norm = normalizeTag(tag)
      if (!norm || GENERIC_TAGS.has(norm)) continue

      let score: number
      if (hasFrequencies) {
        const count = frequencyCount(counts, tag, norm)
        const idf = Math.log((total + 1) / (count + 1))
        score = idf * weight
      } else {
        score = weight
      }

      const existing = picked.get(norm)
      if (existing) {
        // Same tag in two buckets: keep the stronger claim (higher score),
        // then the higher-weight category, so the result never depends on
        // payload iteration order.
        if (
          score > existing.score
          || (score === existing.score && weight > categoryWeight(existing.category))
        ) {
          existing.tag = tag
          existing.category = category
          existing.score = score
        }
        continue
      }

      picked.set(norm, { tag, category, score })
    }
  }

  const sorted = [...picked.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const weightDiff = categoryWeight(b.category) - categoryWeight(a.category)
    if (weightDiff !== 0) return weightDiff
    const normA = normalizeTag(a.tag)
    const normB = normalizeTag(b.tag)
    return normA < normB ? -1 : normA > normB ? 1 : 0
  })

  return sorted.slice(0, Math.floor(limit))
}
