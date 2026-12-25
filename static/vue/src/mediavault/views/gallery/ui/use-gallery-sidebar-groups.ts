/**
 * The sidebar's tag grouping and chip paint — the pure half of `GallerySidebar.vue`.
 *
 * A structural port of the reference's `useGallerySidebarGroups.ts`, split out for
 * the same reason the reference split it out: the ordering, capping and painting
 * rules have provable right answers and deserve to be testable without a DOM, a
 * Pinia instance or a `#app`. Nothing here touches the store, the DOM or a timer.
 *
 * ── THE GROUP ORDER IS A CONTRACT ────────────────────────────────────────────
 * `tags.js:146` — `artist, copyright, general, character, meta`. Categories are
 * grouped by IDENTITY, so `general` sits BEFORE `character` on purpose. This is
 * a reading order, not decoration: sorting it alphabetically renders four correct
 * groups in an order nobody chose. The array is a LITERAL here (not
 * `Object.keys(...)`) so the order is pinned in the module that owns it.
 *
 * ── FOUR GROUPS, NOT FIVE: `meta` IS NOT RENDERED ───────────────────────────
 * The mockup's `GROUP_ORDER` lists `'meta'` in a comment at :43 but never fed
 * the bucket from live taxonomy — its meta tags were only ever its own seeded
 * auto-tags, so the slot stayed empty and nothing rendered. On MediaVault it does
 * not stay empty: `/api/categories`'s `cat_map` puts real rows in it —
 * `absudres`, `amen_pose_(meme)` — and they surface as a fifth sidebar section
 * the mockup has never shown. A tag the taxonomy files under `meta` is an
 * auto-generated marker, not reader taxonomy, so {@link GROUP_ORDER} drops it.
 *
 * This narrows what the sidebar RENDERS. `TagFamily` still names `'meta'` and
 * {@link isFamily} still accepts it, because the live endpoint's `cat_map` still
 * returns it and any future filter needs to be able to name the bucket; only the
 * render loop walks {@link GROUP_ORDER}. It also leaves {@link isRenderableTag}
 * alone, so a tile whose only tag is `photo` still lands in exactly the bucket it
 * landed in before — see {@link META_TAGS} for the measurement behind that.
 *
 * ── WHERE THE DATA COMES FROM ────────────────────────────────────────────────
 * Counts are over the CURRENT PAGE (`store.paged`), not the whole library. The
 * owner's rule (2026-12-26): on a page of 90 photos the sidebar lists the tags
 * carried by THOSE 90 rows and each counter is a count of page files — a tag
 * that happens to exist only on page 4 is not a sidebar chip while page 1 is on
 * screen. `GallerySidebar.vue` therefore hands {@link sidebarGroups} the store's
 * `paged` slice; this module stays pure and knows nothing about the store.
 *
 * The same basis is used by `GallerySidebarSearch.vue`'s suggestion menu and by
 * `GallerySidebar.vue`'s group headings/chips, so every number in the panel
 * answers one question: "what is on this page?". Selected tags stay in the
 * filter chip row (`store.selectedTags`) even when the filtered page no longer
 * carries them in its tag list — the chip row, not the group list, is the
 * durable statement of what is filtering. An empty page yields no groups; the
 * sidebar shows its empty-state line rather than falling back to the library.
 *
 * ── WHY MEMBERSHIP CANNOT BE READ FROM THE STORE ────────────────────────────
 * `store.categories` is a flat `tag -> #rrggbb` map with no category axis — none
 * of `GROUP_ORDER` is a key in it (asserted in the spec). A separate `tag ->
 * family` table is therefore the only source of a tag's group, and the port's is
 * `GET /api/categories`'s `cat_map` rather than the seed's closed vocabulary — see
 * the vocabulary seam below. An uncategorised tag merges into `general`
 * (`tags.js:148-155`); it never gets a bucket of its own, because the order loop
 * walks `GROUP_ORDER` only and would silently drop one.
 */

import { ref, type CSSProperties } from 'vue'
import { shallowRef } from 'vue'

import { requestJson } from '@/shared/api'
import { tagChipWash } from '@/shared/tagChipStyle'
import { uiTheme } from '@/shared/themeSource'

import type { GalleryFile } from '../core/types'

/**
 * ── THE VOCABULARY SEAM, AND WHY THE FAMILY TYPE IS DECLARED HERE ─────────────
 * The mockup imported `TagFamily` and its `tag -> family` table from
 * `../core/data/vocabulary`, which was the seed generator's CLOSED list of 46
 * invented tags. That module is deliberately not ported: importing it would drag a
 * demo vocabulary into the live gallery and every real tag would fall through the
 * merge into `general`, producing the one-group sidebar this file exists to avoid.
 *
 * The replacement is the LIVE taxonomy, and it happens to have the same FIVE names
 * — `artist, copyright, general, character, meta` — because they are not the mockup's
 * invention: they are the five rows of the backend's `tag_categories` table, the
 * same five `mediavault/style.css:97-101` publishes as `--cat-*`
 * (`--cat-artist` … `--cat-meta`) and the same five the legacy gallery's `tags.js`
 * rendered. So `GROUP_ORDER` below is UNCHANGED and the family type is declared
 * here rather than imported, because the only thing that used to define it was the
 * module that is gone.
 */
export type TagFamily = 'artist' | 'copyright' | 'general' | 'character' | 'meta'

/**
 * The families the sidebar RENDERS — `tags.js:146` without its last entry.
 *
 * `'meta'` is deliberately absent; see the module header for why a live `meta`
 * bucket is a section the mockup never had. It is a LITERAL, not derived from
 * the taxonomy, so a category the backend invents later can never become a
 * section by accident.
 */
export const GROUP_ORDER: readonly TagFamily[] = ['artist', 'copyright', 'general', 'character']

/**
 * Chips shown per group — owner cap (2026-12-26): 15 visible, the rest folded
 * into the «+N ещё» line. `tags.js:162` used `var maxShow = 20`; with a page-
 * scoped sidebar the owner asked for a tighter list, so a 16th tag in one group
 * reads as `+1 ещё` rather than a wall of chips.
 */
export const MAX_CHIPS_PER_GROUP = 15

/** Alpha of the chip background — `tags.js:168` `hexToRgba(colour, 0.12)`. */
export const CHIP_ALPHA = 0.12

/**
 * The aspect auto-tag gate — `hasNonMetaTags`'s own rule (`useGallery.ts:88-107`),
 * `^\d+:\d+$`. `9:16` and `16:9` are the packer's arithmetic leaking into the tag
 * column, not vocabulary: the reference never lists them, and a sidebar full of
 * ratio pills is a filter nobody can use. Dropped BEFORE counting, so such a tag
 * can never reach a bucket at all.
 */
export const ASPECT_AUTO_TAG = /^\d+:\d+$/

/**
 * The backend's META tags — `src/app/config.py:43`,
 * `META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}`, transcribed.
 *
 * THE PORT ADDS THIS GATE, because the mockup's seed had no reason to. `photo` is a
 * META tag describing the FILE, not its content, and on the live corpus 2728 of 2832
 * rows carry no real tag at all — so a sidebar that counted and grouped `photo`
 * would show one group of five identical pills and hide the tags that actually
 * distinguish the media. It is the same exclusion `_has_non_meta_tags` applies
 * server-side to the `fetched` flag (`media_gallery.py:153`), so the two agree by
 * construction rather than by coincidence.
 *
 * It gates {@link countTags} AND {@link isRenderableTag}, which is what the tile
 * chip strip reads — the mockup rendered raw `item.tags` there and would have put
 * the same useless pill on ~96% of tiles.
 */
export const META_TAGS: ReadonlySet<string> = new Set(['sound', 'animated', 'photo', 'video', 'gif'])

/**
 * The one predicate for "is this tag worth showing a human". Both consumers go
 * through it so the sidebar's counts and a tile's chips can never disagree about
 * which tags exist: blank, an aspect auto-tag, or a META tag.
 */
export function isRenderableTag(tag: string): boolean {
  return tag !== '' && !ASPECT_AUTO_TAG.test(tag) && !META_TAGS.has(tag.toLowerCase())
}

/** `/api/categories`, all fields optional — this is a response we do not own. */
interface CategoriesPayload {
  cat_map?: Record<string, string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The live taxonomy, inverted to `tag -> family`, from `GET /api/categories`'s
 * `cat_map` (`src/app/routes/tagfetch.py:225-231` → `schemas.py:333-337`,
 * `cat_map: dict[str, str]`).
 *
 * `shallowRef` for the same reason the store uses one for `items`: it is a flat
 * lookup table re-assigned wholesale, and deep reactivity over every entry would be
 * pure overhead on the render path. The `version` counter exists so a `computed`
 * that READS the map re-evaluates when it is replaced — without it, assigning a new
 * `Map` to a `shallowRef` would not invalidate a reader that closed over the
 * previous object.
 */
const FAMILY_OF = shallowRef<ReadonlyMap<string, TagFamily>>(new Map())
const CATEGORIES_VERSION = ref(0)

/**
 * One GET per session, not one per sidebar. Mirrors the store's own `loadStarted`
 * discipline and `useTagCategories`' cache: a component that remounts must not pay
 * the request again, and a failure must settle rather than retry on every render.
 *
 * An empty map on failure is the correct degradation, not a degraded one: every tag
 * then merges into `general` (`sidebarGroups`), which is the same answer the mockup
 * gives for an unknown tag and is a usable sidebar — a throwing loader would take
 * the whole view down for a missing colour table.
 */
let inflight: Promise<void> | null = null
let loaded = false

export function ensureCategoryMap(): Promise<void> {
  if (loaded) return Promise.resolve()
  if (inflight !== null) return inflight
  inflight = (async (): Promise<void> => {
    try {
      const raw = await requestJson<CategoriesPayload>('/api/categories')
      const next = new Map<string, TagFamily>()
      if (isRecord(raw.cat_map)) {
        for (const tag of Object.keys(raw.cat_map)) {
          const category = raw.cat_map[tag]
          // A category the backend adds later lands in `general` through the same
          // merge an unknown tag does — never a fabricated bucket.
          if (isFamily(category)) next.set(tag.toLowerCase(), category)
        }
      }
      FAMILY_OF.value = next
    } catch {
      // Offline / 401 / malformed body: every tag merges into `general`.
    } finally {
      CATEGORIES_VERSION.value += 1
      loaded = true
      inflight = null
    }
  })()
  return inflight
}

function isFamily(value: unknown): value is TagFamily {
  return (
    value === 'artist' ||
    value === 'copyright' ||
    value === 'general' ||
    value === 'character' ||
    value === 'meta'
  )
}

/**
 * Drop the cache (tests, and any future "the taxonomy changed" invalidation).
 * Mirrors the mockup's pure-module stance: `sidebarGroups` never fetches, so a test
 * seeds {@link FAMILY_OF} through this and gets a deterministic answer.
 *
 * The optional `next` is what makes the seed a one-liner instead of a mocked
 * `GET /api/categories` + a settled `ensureCategoryMap()`: a suite that needs a
 * known taxonomy (the chip's source qualifier, for one) hands the map straight
 * in. Called with nothing it is the old drop-the-cache form.
 */
export function resetCategoryMap(next: ReadonlyMap<string, TagFamily> = new Map()): void {
  FAMILY_OF.value = next
  CATEGORIES_VERSION.value += 1
  loaded = false
  inflight = null
}

/** Reactive read of the live taxonomy. Reading this inside a `computed` subscribes it. */
export function categoryMap(): ReadonlyMap<string, TagFamily> {
  // Touched so the subscription exists even though the read itself is a no-op.
  void CATEGORIES_VERSION.value
  return FAMILY_OF.value
}

/**
 * A trailing Danbooru qualifier: `_(… )` or `[…]`, with nothing after the closer.
 * `geulimykun_(skkbyunea413)` and `nier_(series)` carry one; `night_hair` does not,
 * because the class requires a closer at the very end.
 */
const TRAILING_QUALIFIER = /\s*[([][^)\]]*[)\]]$/

/**
 * HTML character references the `tags` column is KNOWN to carry: a scraper that
 * escaped a name before writing it left the escape in the key — measured on the
 * live corpus, `lana&#039;s_mother_(pokemon)`. The KEY is not wrong and must not be
 * repaired (it is the identity `store.toggleTag` filters on), so this table is
 * read only on the way to a LABEL. A `Map`, not an object literal, so a tag
 * carrying `&constructor;` or `&toString;` cannot reach `Object.prototype`.
 */
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  // The five an HTML escaper emits for tag punctuation.
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  // The non-breaking space and the typographic marks a scraped title carries.
  ['nbsp', '\u00a0'],
  ['hellip', '…'],
  ['mdash', '—'],
  ['ndash', '–'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['ldquo', '“'],
  ['rdquo', '”'],
  ['middot', '·'],
  ['bull', '•'],
  ['copy', '©'],
  ['reg', '®'],
  ['trade', '™'],
  ['deg', '°'],
])

/**
 * The named alternative is deliberately PERMISSIVE: an unknown name has to match
 * so the decoder can decide to leave it alone. A stricter `[a-z]{2,8}` would let
 * `&notinventedentity;` fall through and be consumed one character at a time.
 */
const ENTITY_REFERENCE = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g

/** Highest valid Unicode code point. `#1114112;` is one past the end. */
const UNICODE_MAX = 0x10ffff
/** The surrogate block: not scalar values, and no character can stand for one. */
const SURROGATE_FIRST = 0xd800
const SURROGATE_LAST = 0xdfff

/**
 * The character for a numeric reference, or `null` when none exists.
 *
 * A lone surrogate is refused rather than emitted: `String.fromCodePoint` returns
 * one happily, the renderer replaces it with U+FFFD, and the tile would then show
 * `lana�s_mother_(pokemon)` — strictly worse than the `&#039;` it replaced.
 */
function characterForCodePoint(code: number): string | null {
  if (!Number.isInteger(code) || code < 0 || code > UNICODE_MAX) return null
  if (code >= SURROGATE_FIRST && code <= SURROGATE_LAST) return null
  return String.fromCodePoint(code)
}

/**
 * Resolve HTML character references in a tag, for DISPLAY ONLY.
 *
 * TOTAL, which matters more than coverage: an unknown name, a malformed number, an
 * out-of-range code point and a lone surrogate are all returned VERBATIM, because
 * guessing at one would print invented text as a tag's name — a worse defect than
 * the escape. The common path allocates nothing: a tag with no `&` is the SAME
 * string, and a page of tiles asks this question four times per tile.
 *
 * SAFE by construction: a string-to-string transform with no DOM and no
 * `innerHTML`, so its output is inert text and both consumers keep rendering it
 * through Vue's `{{ }}` interpolation. `&lt;script&gt;` becomes the literal text
 * `<script>`, which is escaped again on render — decoding is not an XSS surface.
 */
export function decodeTagEntities(tag: string): string {
  if (!tag.includes('&')) return tag
  return tag.replace(ENTITY_REFERENCE, (match, body: string) => {
    if (body.charCodeAt(0) !== 0x23 /* `#` */) {
      return NAMED_ENTITIES.get(body.toLowerCase()) ?? match
    }
    const hex = body.charCodeAt(1) === 0x78 || body.charCodeAt(1) === 0x58 /* `x` | `X` */
    const digits = hex ? body.slice(2) : body.slice(1)
    return characterForCodePoint(Number.parseInt(digits, hex ? 16 : 10)) ?? match
  })
}

/**
 * The chip's LABEL, as opposed to its identity. Pure, total, exported so a test
 * can pin it without a DOM.
 *
 * The mockup's copy of this file read «Display name. Identical to `key` here»,
 * and that was TRUE there: its vocabulary was a seed generator that emitted
 * `Legend Of The Galactic Heroes` with spaces already in it. MediaVault's keys are
 * `files.tags` CSV straight out of the live DB, so the same line would have
 * printed `geulimykun_(skkbyunea413)` and `neon_genesis_evangelion` as a chip
 * label — measured, not predicted.
 *
 * Four steps, in this order, and the order is load-bearing twice over:
 *
 *   1. {@link decodeTagEntities} runs FIRST, so the qualifier the rule below
 *      matches is the qualifier the reader is shown — `lana's_mother_(pokemon)`
 *      is matched on its decoded form, not on `&#039;`.
 *   2. the qualifier is stripped BEFORE the underscores become spaces, or
 *      `geulimykun_(skkbyunea413)` would become `geulimykun (skkbyunea413)` and
 *      keep the noise it is meant to lose.
 *
 * The tag itself is untouched. `chip.tag` stays the identity that
 * `store.toggleTag` filters on, so a reader can never ask the server for
 * `reiko kaneko` and get nothing back.
 */
export function tagDisplayName(tag: string): string {
  const decoded = decodeTagEntities(tag)
  const collapsed = decoded.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  const stripped = decoded
    .replace(TRAILING_QUALIFIER, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // A tag that IS nothing but a qualifier (`_(series)`) must still render as
  // something; falling back to the underscore-collapsed form keeps the chip
  // non-empty instead of handing the template an empty label.
  return stripped === '' ? collapsed : stripped
}

export interface SidebarChip {
  /** The DB key verbatim — the identity `store.toggleTag` filters on. Never prettified. */
  readonly tag: string
  /** {@link tagDisplayName} of {@link tag}. Render-only; nothing filters on it. */
  readonly label: string
  readonly count: number
  /** `undefined` when the `categories` map does not cover this tag. Never invented. */
  readonly colour: string | undefined
}

export interface TagGroup {
  /** Always a member of {@link GROUP_ORDER}; the merge leaves no `_default`. */
  readonly key: TagFamily
  /** Display name. Identical to `key` here — the `_default` → `general` relabel is done by the merge. */
  readonly name: string
  /** Tags in the group — the heading counter, NOT the shown slice. */
  readonly total: number
  /** At most {@link MAX_CHIPS_PER_GROUP}, count descending. */
  readonly chips: readonly SidebarChip[]
  /** Tags past the cap — the `+N more` line (`tags.js:173`). */
  readonly hidden: number
}

/**
 * `countTags` — local counts over rows, aspect auto-tags and META tags excluded.
 *
 * `tags` is a CSV column (`db_index.py:106-110`), never JSON, so the split is on
 * commas and every segment is trimmed. A malformed `tags` value yields fewer
 * tags, never a throw inside a render path.
 *
 * The gate is {@link isRenderableTag} and NOT the mockup's inline
 * `tag === '' || ASPECT_AUTO_TAG.test(tag)`, because the live corpus needs the
 * META half of it — see {@link META_TAGS} for the measurement.
 */
export function countTags(items: readonly GalleryFile[]): ReadonlyMap<string, number> {
  const counter = new Map<string, number>()
  for (const item of items) {
    for (const raw of item.tags.split(',')) {
      const tag = raw.trim()
      if (!isRenderableTag(tag)) continue
      counter.set(tag, (counter.get(tag) ?? 0) + 1)
    }
  }
  return counter
}

function pushInto(buckets: Map<TagFamily, SidebarChip[]>, key: TagFamily, chip: SidebarChip): void {
  const bucket = buckets.get(key)
  if (bucket) bucket.push(chip)
  else buckets.set(key, [chip])
}

export interface SidebarChipMotionOptions {
  initial: false | { opacity: number; y: number; scale: number }
  animate: { opacity: number; y: number; scale: number }
  transition: { duration: number; delay?: number; ease?: [number, number, number, number] }
}

/** Fade + short lift + slight scale-in; transform/opacity only. */
const CHIP_ENTER_DURATION = 0.32
/** Fallback when no tension duration has been published yet (first mount). */
const CHIP_FALLBACK_FLIGHT_MS = 650
const CHIP_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

/**
 * The motion-v options for one sidebar chip when a page change re-keys the
 * chip list. Pure so the reduced-motion branch is testable without a DOM:
 * `reduced` skips `initial` and collapses the transition to zero, matching
 * the project idiom (`CatalogDropdown.vue:67-75`).
 *
 * `totalMs` is the wall's own page-flight duration (`galleryPageFlightMs`):
 * the LAST chip's delay is `totalMs - duration`, so the tag entrance ends on
 * the same frame the photos finish moving. Earlier chips spread evenly between
 * `0` and that tail; one chip (maxOrder 0) simply runs the full-duration fade.
 */
export function sidebarChipMotion(
  reduced: boolean,
  order: number,
  totalMs: number = CHIP_FALLBACK_FLIGHT_MS,
  maxOrder: number = 10,
): SidebarChipMotionOptions {
  const safeOrder = Number.isFinite(order) ? Math.max(0, Math.floor(order)) : 0
  if (reduced) {
    return {
      initial: false,
      animate: { opacity: 1, y: 0, scale: 1 },
      transition: { duration: 0 },
    }
  }
  const totalSeconds = Number.isFinite(totalMs) && totalMs > 0
    ? totalMs / 1000
    : CHIP_FALLBACK_FLIGHT_MS / 1000
  const duration = Math.min(CHIP_ENTER_DURATION, totalSeconds)
  const maxDelay = Math.max(0, totalSeconds - duration)
  const lastOrder = Number.isFinite(maxOrder) ? Math.max(1, Math.floor(maxOrder)) : 1
  const delay = maxDelay === 0 ? 0 : Math.min(maxDelay, (safeOrder / lastOrder) * maxDelay)
  return {
    initial: { opacity: 0, y: 4, scale: 0.96 },
    animate: { opacity: 1, y: 0, scale: 1 },
    transition: {
      duration,
      delay,
      ease: CHIP_EASE,
    },
  }
}

/**
 * The ordering rule, named — see below.
 * Count descending (`tags.js:159`), then ALPHABETICAL — lifted out of
 * {@link sidebarGroups} as a single named comparator because the search field's
 * suggestion menu ranks the SAME vocabulary by the SAME rule, and two inline
 * copies of a comparator are two answers to "how are tags ordered" that happen to
 * agree today.
 *
 * The comparison is on the raw `tag`, not on `label`: the label is a display
 * transform that can collide (`reiko_kaneko` and `reiko-kaneko` prettify alike),
 * and an order that depended on which one the reader saw would reorder between
 * renders.
 */
function byCountThenTag(a: SidebarChip, b: SidebarChip): number {
  return b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)
}

/**
 * Rows + the seed's colour map → ordered, sorted, capped, merged groups.
 * Pure and total.
 *
 * Count descending (`tags.js:159`), then ALPHABETICAL. The reference tie-breaks
 * on arrival index; in a mockup arrival order is an artefact of the row scan and
 * reads as noise, whereas alphabetical is stable across renders and across a page
 * change. Counts are integers from one scan, so ties are common and the
 * tie-break is not cosmetic.
 *
 * `familyOf` DEFAULTS to the live taxonomy from {@link categoryMap}, which is what
 * keeps the two-argument call in `GallerySidebar.vue` working and reactive. It is a
 * parameter rather than a direct read so the function stays PURE — a spec can seed
 * a map and assert an exact grouping with no Pinia, no DOM and no request, which is
 * the property the mockup's split-out was for.
 *
 * A `meta` bucket is still BUILT above and then never read, because the loop walks
 * {@link GROUP_ORDER} and that array has no `meta`. That is the whole mechanism
 * behind "the sidebar does not render a meta group": nothing special-cases the tag
 * away, the section simply is not one of the four the sidebar walks, so a
 * `cat_map` that invents a sixth family tomorrow cannot become a section either.
 */
export function sidebarGroups(
  items: readonly GalleryFile[],
  categories: Readonly<Record<string, string>>,
  familyOf: ReadonlyMap<string, TagFamily> = categoryMap(),
): readonly TagGroup[] {
  const buckets = new Map<TagFamily, SidebarChip[]>()
  for (const [tag, count] of countTags(items)) {
    const chip: SidebarChip = { tag, label: tagDisplayName(tag), count, colour: categories[tag] }
    pushInto(buckets, familyOf.get(tag.toLowerCase()) ?? 'general', chip)
  }

  // Gallery Obsidian order: copyright → character → artist → general (meta
  // stays unrendered in the sidebar by design). Other callers/routes keep the
  // pinned `GROUP_ORDER`.
  const obsidian =
    typeof document !== 'undefined' && document.documentElement.dataset.gvTheme === 'obsidian'
  const order: readonly TagFamily[] = obsidian
    ? ['copyright', 'character', 'artist', 'general']
    : GROUP_ORDER
  const groups: TagGroup[] = []
  for (const key of order) {
    const bucket = buckets.get(key)
    if (bucket === undefined || bucket.length === 0) continue
    bucket.sort(byCountThenTag)
    const chips = bucket.slice(0, MAX_CHIPS_PER_GROUP)
    groups.push({ key, name: key, total: bucket.length, chips, hidden: bucket.length - chips.length })
  }
  return groups
}

/**
 * Suggestions for the search field's combobox — the same vocabulary, the same
 * ranking, a different shape.
 *
 * COUNTS IN, NOT ROWS. {@link countTags} stays the one place the corpus is
 * counted, and the caller memoises its answer on the `paged` slice identity —
 * so this function, which runs on every keystroke, costs a map walk and a sort
 * over the page's vocabulary instead of re-scanning rows.
 *
 * The caller (`GallerySidebarSearch.vue`) feeds counts over `store.paged`, the
 * CURRENT PAGE — the same basis as the sidebar groups. The suggestion vocabulary
 * therefore changes when the reader turns a page, deliberately: it answers "what
 * is on this page", and the filter chips remain the durable list of what filters.
 * It is still not wired to `use-gallery-priority-tags.ts`'s cache, which counts
 * the whole `store.items` library (see `GalleryGrid.vue`); a menu over that cache
 * would disagree with the page-scoped counts beside it.
 *
 * ── THE PREFIX RULE IS WORD-BOUNDARY, NOT `startsWith` ───────────────────────
 * The vocabulary is `snake_case`, and `reiko_kaneko` is ONE tag. A reader who
 * types `kana` means that tag, and a whole-tag prefix test answers nothing — which
 * reads as a dropdown that is broken rather than one that is strict. So the needle
 * must be a prefix of the tag OR of any underscore-delimited word inside it. It
 * must NOT match mid-word: `ke` does not reach `kekkon`, which is what keeps the
 * rule a prefix rule.
 *
 * An empty needle returns NOTHING rather than the head of the ranking: the panel
 * opens on typing, so an empty field that opened a menu would be offering the
 * whole page vocabulary at a reader who has not asked a question yet.
 */
export function tagSuggestions(
  counts: ReadonlyMap<string, number>,
  prefix: string,
  limit: number = MAX_TAG_SUGGESTIONS,
): readonly SidebarChip[] {
  // Booru shorthand: spaces in a multi-word tag stand for its underscores, so
  // `big b` finds `big_breasts` just as `big_b` does.
  const needle = prefix.trim().toLowerCase().replace(/\s+/g, '_')
  if (needle === '' || limit <= 0) return []
  const ranked: SidebarChip[] = []
  for (const [tag, count] of counts) {
    if (matchesTagPrefix(tag.toLowerCase(), needle)) {
      ranked.push({ tag, label: tagDisplayName(tag), count, colour: undefined })
    }
  }
  ranked.sort(byCountThenTag)
  return ranked.slice(0, limit)
}

/**
 * Suggestions offered at once.
 *
 * Eight rows: the panel's content box is 260 − 20 − 20 = 218px. The menu is a
 * compact shortlist; it sits in flow and is capped/scrolled by its own
 * `max-height` (see `GallerySidebarSearch.vue`), so a longer page vocabulary
 * never clips at the card's edge. The sidebar's own 15-chip cap is a different
 * question — that is how many chips a GROUP holds, not how many rows a menu
 * offers.
 */
export const MAX_TAG_SUGGESTIONS = 8

/**
 * A needle matches when it is a prefix of the tag or of one of its
 * underscore-delimited words. Split on `_` rather than testing three substring
 * shapes, so `ke` cannot match `kekkon` by accident: `kekkon` is a single word.
 */
function matchesTagPrefix(lowerTag: string, needle: string): boolean {
  const spacedNeedle = needle.replace(/_/g, ' ')
  if (lowerTag.startsWith(needle)) return true
  if (spacedNeedle !== needle && lowerTag.startsWith(spacedNeedle)) return true
  if (lowerTag.replace(/_/g, ' ').startsWith(spacedNeedle)) return true
  return lowerTag.split('_').some((word) => word.startsWith(needle))
}

/**
 * `Shared.hexToRgba` (`utils.js:1049-1052`), character for character: `parseInt`
 * returning `NaN` is not a hole, because the bit shifts coerce it to `0` and a
 * malformed colour lands on black rather than dropping the declaration.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16)
  return `rgba(${value >> 16}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
}

/**
 * Chip paint as inline `CSSProperties` — `useGallerySidebarGroups.ts:239-248`,
 * four painted declarations plus `cursor` and the 12px / `3px 7px` box.
 *
 * They stay INLINE because legacy writes them inline (`tags.js:169`), and because
 * an inline `background` outranks every selector — `:hover` included. That is
 * precisely why the SELECTED state is drawn with `box-shadow` in the stylesheet
 * instead: nothing here sets a `box-shadow`, so there is nothing to outrank.
 *
 * A tag with no entry in `categories` keeps all six declarations, expressed
 * against `--v2c-on-surface-variant` at the same 12% wash. No colour is invented
 * for it — a fabricated category colour would read as a taxonomy the endpoint
 * never returned. (With this seed every tag is covered; the branch is a guard.)
 */
export function sidebarChipPaint(chip: SidebarChip, selected = false): CSSProperties {
  const colour = chip.colour
  if (colour === undefined) {
    return {
      cursor: 'pointer',
      fontSize: '12px',
      padding: '3px 7px',
      color: 'var(--v2c-on-surface-variant)',
      background: 'color-mix(in srgb, var(--v2c-on-surface-variant) 12%, transparent)',
      WebkitTextStroke: '0.5px var(--v2c-on-surface-variant)',
    }
  }
  /*
    THE TWO STATES COME FROM THE SHARED HELPER (2026-11-09). `tagChipWash` owns
    the desaturate-then-lift arithmetic and the 4.5:1 floor; this function owns
    only the box (12px type, `3px 7px`) and the fact that the paint is INLINE.
    `CHIP_ALPHA` stays the call site's own number, which is the whole reason the
    helper takes it as an argument instead of hardcoding one.

    At rest the wash keeps 55% of that alpha and the ink drops to 55% chroma, so a
    chip nobody has picked reads as "not chosen" without the label going dim —
    see `shared/tagChipStyle.ts` for why opacity was rejected.

    THE THEME IS PASSED, NOT ASSUMED (2026-11-14). This function paints INSIDE the
    panel, so the ground is `--v2c-surface` — white in the light theme — and the
    helper's `'dark'` default was measuring the ink against `#181818` in both
    themes. Measured on the live light gallery: `rgba(213,110,110)` at 2.8:1, an
    unreadable dark-on-white chip. `uiTheme` makes the ref a dependency of the
    render, so flipping the attribute repaints the chips without a reload.
  */
  const wash = tagChipWash(colour, selected, CHIP_ALPHA, uiTheme.value)
  return {
    cursor: 'pointer',
    fontSize: '12px',
    padding: '3px 7px',
    color: wash.color,
    background: wash.background,
    WebkitTextStroke: wash.WebkitTextStroke,
  }
}

/**
 * Heading colour, read from the `categories` map by group key.
 *
 * That lookup is UNSUCCESSFUL for all five groups, and that is the correct
 * answer rather than a bug: `categories` is a flat `tag -> #rrggbb` map with no
 * category keys, so there is no `general` entry to read. Rather than invent five
 * category colours the endpoint never sent, every heading falls back to
 * `--v2c-on-surface-variant` and the chips carry the colour — which is where the
 * reader is actually looking.
 */
export function sidebarHeadingColour(
  key: TagFamily,
  categories: Readonly<Record<string, string>>,
): string {
  return categories[key] ?? 'var(--v2c-on-surface-variant)'
}
