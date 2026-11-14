/**
 * The wall's rules, pure and testable without a DOM.
 *
 * ── WHAT LIVES HERE ─────────────────────────────────────────────────────────
 * Nine decisions the page makes that have nothing to do with Vue: how a selection
 * becomes a URL and back; what a click on a chip does (add, not toggle — the wall
 * has no «remove» gesture outside the selection row); where the cap is; how two
 * cursor pages merge; which tags are allowed to speak; how a post's tags become
 * the caption strip; and what a `per_source` map turns into notice lines. Each is
 * a rule a reader could disagree with, so each is a function with a suite behind
 * it (`__tests__/NewWallLogic.test.ts`).
 *
 * ── WHAT IS *NOT* HERE ──────────────────────────────────────────────────────
 * No sorting of posts. The server merges the tags and orders the result by post
 * date; a second opinion in the client is how a wall starts disagreeing with its
 * own cursor. (`mergeWallPages` therefore appends and never sorts.)
 *
 * ── THE TAG FORM ────────────────────────────────────────────────────────────
 * `tag_category_members.tag_name` and every source's own tag text use underscores
 * and lower case (`fern_(sousou_no_frieren)`). Category lookups are done on that
 * form, lower-cased, and nothing here rewrites a tag before it is displayed: the
 * chip prints what the source said, and the label transform belongs to the
 * selection row, not to the identity.
 */

import type { SourceError, SourceStatus, WallPage, WallPost, WallTag } from './types'

/** Posts asked for per request. The same page size the server's own default uses. */
export const WALL_PAGE_LIMIT = 24

/**
 * The backend's cap (`artist_feed_posts.MAX_WALL_TAGS`). The picker refuses the
 * ninth tag HERE, in a sentence, instead of letting the request come back 400
 * `too_many_tags` — a rejected request has no posts to show and no way to say
 * which press caused it.
 */
export const MAX_WALL_TAGS = 8

/** One `localStorage` key for the pill row — the only thing this page persists. */
export const SOURCE_STORAGE_KEY = 'mediavault_feed_sources'

/**
 * The sources the row starts on: the two the owner's own example names («на
 * данбору вышло 10, на р34 9 и 8»). Every other site is one press away; starting
 * on all of them fans every tag out to sites that may have no client for it.
 */
export const DEFAULT_SOURCE_IDS: readonly string[] = ['rule34', 'danbooru']

/**
 * How many saved favourites the strip draws.
 *
 * The strip is a shortcut, not an index: this install answers `/api/new/feeds`
 * with several hundred artist rows (one request, no per-row traffic), and drawing
 * them all is the wall of chips the owner called useless. Twelve fits one line at
 * 1440px and still covers «the ones I actually follow». There is deliberately NO
 * «show all» — the affordance that used to exist behind that phrase was the thing
 * that fired hundreds of requests.
 */
export const FAVOURITE_STRIP_LIMIT = 12

/** The families that open a tile's caption: who made it, what series, who it is. */
export const TILE_PRIORITY_FAMILIES: readonly string[] = ['artist', 'copyright', 'character']

/**
 * How many chips a caption prints at all.
 *
 * Not a per-family budget: a live post carries one artist, five copyrights and six
 * characters (measured on rule34), and «artist first, the rest truncated» applied
 * per family grows the band to four rows and drags the packer's column with it.
 * So the strip is ordered by the owner's priority and then CUT at five — at a
 * 220–300px tile that is at most two rows, and the remainder is one `+N` chip.
 */
export const TILE_MAX_CHIPS = 5

/* ─────────────────────────── tags and posts ─────────────────────────── */

/**
 * A post's tags, from either wire form.
 *
 * The wall sends a SPACE-joined string (`artist_feed_posts._post`), while the rest
 * of this project sends CSV. Both are accepted, blanks and duplicates are dropped,
 * and order is preserved — this is an identity list, not a set with a display
 * order of its own.
 */
export function normaliseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const out: string[] = []
    for (const entry of raw) {
      if (typeof entry !== 'string') continue
      const tag = entry.trim()
      if (tag !== '' && !out.includes(tag)) out.push(tag)
    }
    return out
  }
  if (typeof raw !== 'string') return []
  return normaliseTags(raw.split(/[,\s]+/))
}

/** Stable identity for one post — the same pair the lightbox keys a file on. */
export function postKey(post: WallPost): string {
  return `${post.source}:${String(post.id)}`
}

/**
 * A follow-up page on top of the one already on screen.
 *
 * A wall can hand the same post back twice when a source shifts under the cursor
 * (a post bumped, a page boundary moving), and a duplicate key in a `v-for` is a
 * patch bug rather than a visual one — so identity is `source:id` and the FIRST
 * copy wins. `next_cursor` comes from the NEW page only: the old value was spent
 * by the request that produced this one. Nothing is re-sorted — the server's
 * order is the wall's order, and it is the order the cursor was built on.
 */
export function mergeWallPages(previous: WallPage | null, next: WallPage): WallPage {
  if (previous === null) return next
  const seen = new Set<string>(previous.posts.map(postKey))
  const posts: WallPost[] = [...previous.posts]
  for (const post of next.posts) {
    const key = postKey(post)
    if (seen.has(key)) continue
    seen.add(key)
    posts.push(post)
  }
  return {
    tags: next.tags.length > 0 ? next.tags : previous.tags,
    posts,
    next_cursor: next.next_cursor,
    // Later pages can carry reasons for sources that were fine on page one.
    per_source: { ...previous.per_source, ...next.per_source },
  }
}

/**
 * Tags that contribute nothing.
 *
 * The owner's rule: «нет датированного файла — не показывать ничего». The server
 * removes such a tag from the fetch and from the cursor entirely, but still
 * reports it, so the page says why it is silent instead of leaving the reader to
 * wonder whether their press registered.
 */
export function silentTags(tags: readonly WallTag[]): WallTag[] {
  return tags.filter((entry) => entry.boundary.source !== 'library')
}

/* ─────────────────────────── the caption strip ─────────────────────────── */

export interface TileChip {
  tag: string
  /** `artist` / `copyright` / `character` / `general` / … */
  family: string
  /** Hex to paint with; resolved by the caller so the tile makes one `tagChipWash` call. */
  colour: string
}

export interface TileChips {
  chips: TileChip[]
  /** Tags the caption did not print. Rendered as one `+N` chip. */
  more: number
}

/**
 * A post's tags, ordered for a caption strip that is 200–300px wide.
 *
 * Artist, copyright, character first — in that family order, each family keeping
 * the source's own order — then everything else, and the whole list cut at
 * `max` chips. The rule is COUNTED, not measured: a strip that decided how much
 * fits by measuring would answer differently at every width, and the packer has to
 * reserve this band's height before it is rendered.
 */
export function orderTileChips(
  tags: readonly string[],
  familyOf: (tag: string) => string,
  colourOf: (family: string) => string,
  max: number = TILE_MAX_CHIPS,
): TileChips {
  const seen = new Set<string>()
  const buckets = new Map<string, TileChip[]>()
  const rest: TileChip[] = []

  for (const raw of tags) {
    const tag = raw.trim()
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    const family = familyOf(tag)
    const chip: TileChip = { tag, family, colour: colourOf(family) }
    if (TILE_PRIORITY_FAMILIES.includes(family)) {
      const bucket = buckets.get(family)
      if (bucket === undefined) buckets.set(family, [chip])
      else bucket.push(chip)
    } else {
      rest.push(chip)
    }
  }

  const priority: TileChip[] = []
  for (const family of TILE_PRIORITY_FAMILIES) {
    const bucket = buckets.get(family)
    if (bucket !== undefined) priority.push(...bucket)
  }

  const all = [...priority, ...rest]
  const kept = all.slice(0, Math.max(0, max))
  return { chips: kept, more: all.length - kept.length }
}

/* ─────────────────────────── selection ↔ URL ─────────────────────────── */

/**
 * Clean a list of tags: trim, drop blanks, collapse duplicates keeping first-seen
 * order, and stop at the cap.
 *
 * The order is the QUERY as well as the URL, so it is never sorted: the reader
 * built it, and a re-ordered selection would silently rewrite the link they
 * copied. `truncated` is not reported — {@link selectionFull} is what the picker
 * asks, and it asks before the press, not after.
 */
export function normaliseSelection(tags: readonly string[], max: number = MAX_WALL_TAGS): string[] {
  const out: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim()
    if (tag === '' || out.includes(tag)) continue
    if (out.length >= max) break
    out.push(tag)
  }
  return out
}

/** The `?tags=` value, read the way vue-router hands it over (string or string[]). */
export function selectionFromQuery(raw: unknown): string[] {
  if (Array.isArray(raw)) return normaliseSelection(raw.flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : [])))
  if (typeof raw !== 'string') return []
  return normaliseSelection(raw.split(','))
}

/** The `?tags=` value to write. An empty selection has no parameter at all. */
export function selectionToQuery(tags: readonly string[]): string {
  return normaliseSelection(tags).join(',')
}

/** Is the selection at the server's cap? The picker refuses the next tag with a sentence. */
export function selectionFull(tags: readonly string[]): boolean {
  return tags.length >= MAX_WALL_TAGS
}

/**
 * A click on a tile chip: ADD, never toggle.
 *
 * The brief is explicit that this is the only tag interaction on the wall — «click
 * a chip selects that tag (adds it to the wall's selection)» — so pressing a chip
 * whose tag is already selected is a no-op rather than a removal. Removal has one
 * home: the `×` on the selection row.
 */
export function addTag(tags: readonly string[], tag: string, max: number = MAX_WALL_TAGS): string[] {
  const chosen = tag.trim()
  const current = normaliseSelection(tags, max)
  if (chosen === '' || current.includes(chosen) || current.length >= max) return current
  return [...current, chosen]
}

/** Drop one tag, leaving the rest of the order alone. */
export function removeTag(tags: readonly string[], tag: string): string[] {
  return normaliseSelection(tags).filter((current) => current !== tag)
}

/* ─────────────────────────── sources ─────────────────────────── */

/**
 * Press a pill. **The last remaining source cannot be switched off**: an empty set
 * is not "all sources", it is a request the endpoint would reject, and a page that
 * silently means two different things by an empty array is worse than one that
 * refuses the press.
 */
export function toggleSource(selected: readonly string[], id: string): string[] {
  if (id === '') return [...selected]
  if (selected.includes(id)) {
    if (selected.length <= 1) return [...selected]
    return selected.filter((entry) => entry !== id)
  }
  return [...selected, id]
}

/** A stored selection, validated against the ids this build knows. */
export function normaliseSources(raw: unknown, known: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SOURCE_IDS]
  const seen = new Set<string>()
  const picked: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const id = entry.trim().toLowerCase()
    if (id === '' || seen.has(id) || !known.includes(id)) continue
    seen.add(id)
    picked.push(id)
  }
  return picked.length > 0 ? picked : [...DEFAULT_SOURCE_IDS]
}

/** Read the persisted row. Every storage touch is guarded — private mode throws on ACCESS. */
export function readStoredSources(known: readonly string[], storage?: Storage | null): string[] {
  const store = storage ?? safeStorage()
  if (store === null) return [...DEFAULT_SOURCE_IDS]
  try {
    return normaliseSources(JSON.parse(store.getItem(SOURCE_STORAGE_KEY) ?? 'null'), known)
  } catch {
    return [...DEFAULT_SOURCE_IDS]
  }
}

/** Persist the row. A failure is not worth a notice: the page still works this session. */
export function writeStoredSources(sources: readonly string[], storage?: Storage | null): void {
  const store = storage ?? safeStorage()
  if (store === null) return
  try {
    store.setItem(SOURCE_STORAGE_KEY, JSON.stringify(sources))
  } catch {
    /* quota or private mode — the selection simply does not survive the reload */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage
  } catch {
    return null
  }
}

/**
 * `per_source` → notice lines, in the order the server named the sites.
 *
 * Only failures become lines. A source that answered is not news, and a wall that
 * announced its successes would drown the reasons in noise. `reason` is server
 * text and is rendered as text: never summarised into "some sources failed".
 */
export function toSourceErrors(perSource: Record<string, SourceStatus> | undefined): SourceError[] {
  if (perSource === undefined || perSource === null) return []
  const lines: SourceError[] = []
  for (const [source, status] of Object.entries(perSource)) {
    if (status === null || typeof status !== 'object') continue
    if (status.ok === true) continue
    const reason = typeof status.reason === 'string' ? status.reason.trim() : ''
    lines.push({ source, error: reason === '' ? 'failed' : reason })
  }
  return lines
}

/**
 * A URL safe to hand to `window.open`.
 *
 * A post's `page_url` comes from a remote booru payload, and `window.open` on a
 * `javascript:` URL is still a navigation with attacker-controlled scheme — the
 * guard the deleted `PostCard` anchor had, in the form this surface needs. Only
 * absolute http(s) survives; anything else answers `''` and the caller does not
 * navigate at all.
 */
export function safeExternalUrl(raw: string): string {
  const value = raw.trim()
  if (value === '') return ''
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : ''
  } catch {
    return ''
  }
}

/**
 * The family a tag belongs to, or `general`.
 *
 * `general` is the local category table's default bucket, so an unknown tag is not
 * an error — it is a tag with no family, which is exactly what the caption strip
 * prints after the priority three.
 */
export function categoryOf(category: string | null | undefined): string {
  const raw = (category ?? '').trim().toLowerCase()
  return raw === '' ? 'general' : raw
}
