/**
 * Accent-tag selection for search result cards.
 *
 * The card shows up to FIVE compact tag chips (no category headers, no `+N`
 * counter): identity tags first — artist, copyright, character — and then the
 * rare/accent tags ranked by a TF-IDF-like rarity score against the local
 * library's tag frequencies:
 *
 *   score = log((total + 1) / (count + 1)) × categoryWeight
 *
 * `meta` (and other non-content buckets like `language` / `category`) are
 * excluded, a static stoplist removes universal booru filler (`1girl`, `solo`,
 * `looking_at_viewer`, …), and duplicates collapse to one chip. With
 * frequencies available, ties inside a tier are broken by score and then by
 * payload position; without frequencies the selector keeps payload order
 * (identity buckets first, then the first tags from the payload). Pure — no
 * fetch, no Vue, no DOM.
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

export const CARD_TAG_LIMIT = 5

/** Identity categories are shown FIRST, in this order. */
export const IDENTITY_ORDER = ['artist', 'copyright', 'character'] as const
const IDENTITY_RANK: Record<string, number> = {
  artist: 0,
  copyright: 1,
  character: 2,
}

/** Identity categories describe WHAT the post is; general tags describe how it looks. */
const CATEGORY_WEIGHT: Record<string, number> = {
  artist: 1.6,
  copyright: 1.5,
  character: 1.4,
  general: 1,
  uncategorized: 0.7,
  // Non-content buckets: never show a language/category/meta tag as a card chip.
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
interface Candidate extends AccentTag {
  index: number
  weight: number
}

function identityRank(category: string): number {
  return IDENTITY_RANK[category] ?? -1
}

/**
 * Rank and pick at most `limit` (default 5) card tags from a search result's
 * grouped tags.
 *
 * Order: identity categories (artist → copyright → character) first, then the
 * remaining tags by IDF rarity (or payload order when frequencies are absent).
 *
 * @param tagsByCategory `item.tags_by_category` from the search payload
 * @param frequencies    local document frequencies, or null/undefined to use
 *                       the payload-order fallback
 * @param limit          max chips (defaults to `CARD_TAG_LIMIT` = 5)
 */
export function selectAccentTags(
  tagsByCategory: Record<string, string[]> | null | undefined,
  frequencies?: TagFrequencies | null,
  limit: number = CARD_TAG_LIMIT,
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

  const picked = new Map<string, Candidate>()
  let payloadIndex = 0

  for (const [rawCategory, tags] of Object.entries(tagsByCategory)) {
    if (!Array.isArray(tags)) continue
    const category = rawCategory.toLowerCase()
    const weight = categoryWeight(category)
    if (weight <= 0) continue

    for (const rawTag of tags) {
      const index = payloadIndex++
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
        // Same tag in two buckets: keep the stronger claim — identity bucket
        // wins over general, then higher score, then earlier payload position.
        const newIdentity = identityRank(category)
        const oldIdentity = identityRank(existing.category)
        const betterIdentity = (
          newIdentity >= 0
          && (oldIdentity < 0 || newIdentity < oldIdentity)
        )
        if (
          betterIdentity
          || (newIdentity === oldIdentity && score > existing.score)
          || (newIdentity === oldIdentity && score === existing.score && weight > existing.weight)
        ) {
          existing.tag = tag
          existing.category = category
          existing.score = score
          existing.weight = weight
        }
        continue
      }

      picked.set(norm, { tag, category, score, index, weight })
    }
  }

  const sorted = [...picked.values()].sort((a, b) => {
    const aRank = identityRank(a.category)
    const bRank = identityRank(b.category)
    const aIdentity = aRank >= 0
    const bIdentity = bRank >= 0

    // Identity tags lead the card, in artist → copyright → character order.
    if (aIdentity !== bIdentity) return aIdentity ? -1 : 1
    if (aIdentity && aRank !== bRank) return aRank - bRank

    // Within a tier: rarity by IDF when frequencies are known, else payload order.
    if (hasFrequencies && b.score !== a.score) return b.score - a.score
    if (a.index !== b.index) return a.index - b.index
    const normA = normalizeTag(a.tag)
    const normB = normalizeTag(b.tag)
    return normA < normB ? -1 : normA > normB ? 1 : 0
  })

  return sorted
    .slice(0, Math.floor(limit))
    .map(({ tag, category, score }) => ({ tag, category, score }))
}
