/**
 * The page's source list — BORROWED from the search page, never typed out again.
 *
 * ── WHY THIS FILE IS A TRANSLATION AND NOT A LIST ───────────────────────────
 * `views/search/ContentSearchShared.ts` already owns the canonical row of sites
 * (`STATIC_SOURCES`: which sites exist, in which order, with which label and icon).
 * Hard-coding «Rule34 | Danbooru | Yande.re» here would be a second authority that
 * drifts the first time a site is added — and it would drift silently, because the
 * two rows live in different files.
 *
 * The one thing that genuinely differs is the ID DIALECT. The search page speaks
 * the backend's SHORT tokens (`r34`, `dan`, `eh`, `jr`) because that is what
 * `/api/content-mgmt/search` answers with; `/api/new/feed/{tag}?sources=` speaks the
 * frozen registry names from `src/sources/registry.py` (`rule34`, `danbooru`,
 * `ehentai`, `joyreactor`). `services/search_v2.normalize_source_ids` accepts the
 * short forms too, so this mapping is a legibility choice rather than a hard
 * requirement — but a request log that says `rule34` can be read against the
 * registry, and one that says `r34` cannot.
 *
 * The alias table already exists once in `hooks/useSearch.ts` (`SITE_MAP`), for the
 * same reason and the same four entries: it is a key-format map, and a shared one
 * would have to live in `shared/` to be importable by both. Two private copies of
 * four string literals are cheaper than a new cross-build module, so this is the
 * second and — unless a third caller appears — the last.
 */

import { STATIC_SOURCES } from '../search/ContentSearchShared'

export interface FeedSourceOption {
  /** The id `GET /api/new/feed` expects. */
  id: string
  /** The full site name, from the canonical row. */
  label: string
  /** Phosphor icon component, from the canonical row. */
  icon: (typeof STATIC_SOURCES)[number]['icon']
}

/** Short search-page token → frozen registry id. Identity for the rest. */
const CANONICAL_IDS: Record<string, string> = {
  r34: 'rule34',
  dan: 'danbooru',
  eh: 'ehentai',
  jr: 'joyreactor',
}

/** The pill row: canonical order, canonical labels, one entry per site. */
export const FEED_SOURCES: readonly FeedSourceOption[] = STATIC_SOURCES.map((source) => ({
  id: CANONICAL_IDS[source.id] ?? source.id,
  label: source.label,
  icon: source.icon,
}))

/** Every id this page may ask for. Used to validate a persisted selection. */
export const FEED_SOURCE_IDS: readonly string[] = FEED_SOURCES.map((source) => source.id)

/** A site's full name, or the raw id when the registry grew one this build does not know. */
export function feedSourceLabel(id: string): string {
  return FEED_SOURCES.find((source) => source.id === id)?.label ?? id
}
