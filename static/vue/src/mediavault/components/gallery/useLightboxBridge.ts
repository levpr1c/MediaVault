// ─── useLightboxBridge — W2-T11 ─────────────────────────────────────────────
// View-level glue between FlowGrid and the window.Lb singleton (mounted once
// in mediavault.ts via mountLightbox(); double-mount guard lives in
// lightbox/mount.ts — call unconditionally, never re-mount here).
//
// Kept OUT of FlowGrid/FlowTile (sibling todo 12 owns FlowGrid lines).
// The view imports these helpers so its <script setup> stays ~60 lines.
//
// Contents (post-cleanup 2026-11-09):
// - isVideoItem(): ext-based detection, mirrors legacy gallery.js:383-385
//   (+ item.type fallback, same as FlowTile).
// - mediaUrlFor(): `/api/media?path=` builder (same as FlowTile downloadUrl
//   and legacy MediaVaultAPI.mediaUrl).
// - toLightboxItems(): GalleryItem[] → LightboxFile[] for Lb.open data.
// - openGalleryLightbox(): Lb.open(idx, data, opts) with prefix 'gv',
//   tagPanel, mediaUrlFn, nameFn, onSaveTags (POST /api/save_file,
//   source 'tag_editor' like legacy manual-v2.js:514; only wired when
//   canTag — backend require_admin is the real gate, this is UX-hiding
//   per the D1 front-gate idiom), onSearchByTag → caller store query.
//
// REMOVED 2026-11-09 (dead: zero production callers, verified per symbol):
// `attachVideoPreview` and its whole hover-preview port (VIDEO_PREVIEW_CLASS,
// VideoPreviewSelectors, prefersReducedMotion, stopPreview), `orderedGalleryTags`
// + GalleryCardTag, `galleryTagChipStyle`, and `getGalleryCategoryColor` (whose
// only caller was the chip style). The live gallery does hover preview in
// `views/gallery/core/preview/use-hover-preview.ts` and re-implemented the tag
// grouping in `views/gallery/core/data/media.ts:262-277`; nothing on screen ever
// called into the ported legacy path. `resetLightboxCategoryCache` stays: it has
// no production caller, but it is the only way the suite can reset this module's
// category cache between cases (the cache is module-level closure state, so a
// test cannot reach it otherwise). `applyTagsByCategoryToOpenData` stays too —
// it is module-private and `ensureLightboxCategories` calls it, which is what
// back-fills a cold open (asserted by two cases in useLightboxBridge.test.ts).

import { reactive } from 'vue'
import type { GalleryFile as GalleryItem } from '@/mediavault/views/gallery/core/types'
import type { CatItem, LightboxFile } from '@/components/Lightbox.vue'

const VIDEO_EXTS: readonly string[] = ['mp4', 'webm', 'mov', 'avi', 'mkv']

/** Ext-based video detection (legacy gallery.js:383-385 + item.type fallback). */
export function isVideoItem(item: Pick<GalleryItem, 'name' | 'type'>): boolean {
  const ext = (item.name || '').split('.').pop()?.toLowerCase() ?? ''
  return (
    (VIDEO_EXTS as readonly string[]).includes(ext) ||
    (item.type || '').toLowerCase().includes('video')
  )
}

/** Download/stream URL builder (`/api/media?path=`, FlowTile parity). */
export function mediaUrlFor(path: string): string {
  return '/api/media?path=' + encodeURIComponent(path)
}

/** Map store rows to the LightboxFile shape Lb.open consumes. */
export function toLightboxItems(items: GalleryItem[]): GalleryLightboxFile[] {
  const warm = Object.keys(_lbCatState.map).length > 0
  return items.map((it) => {
    const out: GalleryLightboxFile = {
      path: it.path,
      name: it.name,
      tags: it.tags,
      width: it.width ?? undefined,
      height: it.height ?? undefined,
      // Обязательно: без этого лайтбокс не знает рейтинга и прячет всё (см. тип).
      rating: it.rating ?? null,
    }
    if (warm) {
      const tbc = buildGalleryTagsByCategory(it.tags ?? '')
      if (tbc) out._tagsByCategory = tbc
    }
    return out
  })
}

export interface GalleryLightboxCtx {
  /** Front-gate: user with 'tag' perm (shell role/perms) — backend still enforces. */
  canTag: boolean
  /** Store query sink for Lb "search by tag" (useGallery.setQuery). */
  onSearchByTag: (tag: string) => void
  /**
   * «Поиск по галерее», the LOCAL destination (2026-11-22). The lightbox panel
   * hands the marked tags back through this: the wall that is already behind the
   * viewer is narrowed in place and the viewer closes.
   *
   * It exists because marking a chip no longer filters anything by itself. The
   * panel has no store, so an injected callback is the only way the local search
   * can be an ACT (a button) rather than a side effect (a click).
   */
  onSearchInGallery?: () => void
  /** Fired when the viewer closes (Escape / backdrop / close button). */
  onClose?: () => void
}

// ─── Gallery lightbox category wiring ───────────────────────────────────────
// LightboxPanel renders grouped sections ONLY when it receives
// `getCatListFn` / `getTagCategoryNameFn` — without them every tag falls into
// `noCat` (flat list). ContentSearch builds those fns per-open from its own
// `tags_by_category` payload; the galleries have no per-result categories, so
// we serve the same server source of truth — GET /api/categories
// (`{categories:[{name,color}], cat_colors, cat_map}`, tagfetch parity, the
// same payload TagSidebar.loadCategories consumes) — through ONE
// session-cached fetch.
//
// - Module-level cache: the first gallery open fires a single GET; every
//   later open reuses it (never per-open, never per-keystroke).
// - Reactive snapshot: the panel calls these fns inside its `groupedTags`
//   computed, so reading the reactive store there re-tracks — a cold first
//   open upgrades from flat to grouped the moment the GET lands, with no
//   reopen and no view changes.
// - Offline/error → empty list/map: the panel degrades to today's flat list
//   and never breaks.
// - Colors are server-verbatim; no local palette, no hardcoding (the panel's
//   own FALLBACK_CAT_COLORS stays the only fallback).

interface GalleryCategoriesPayload {
  categories?: Array<{ name: string; color: string }>
  cat_colors?: Record<string, string>
  cat_map?: Record<string, string>
}

const _lbCatState = reactive<{ list: CatItem[]; map: Record<string, string> }>({
  list: [],
  map: {},
})
let _lbCatLoaded = false
let _lbCatInflight: Promise<void> | null = null

function ensureLightboxCategories(): void {
  if (_lbCatLoaded || _lbCatInflight) return
  _lbCatInflight = (async (): Promise<void> => {
    try {
      const res = await fetch('/api/categories')
      const raw: GalleryCategoriesPayload = await res.json().catch(() => ({}))
      const data = raw && typeof raw === 'object' ? raw : {}
      const list: CatItem[] = []
      if (Array.isArray(data.categories)) {
        for (const c of data.categories) {
          if (c && typeof c.name === 'string' && typeof c.color === 'string') {
            list.push({ name: c.name, color: c.color })
          }
        }
      } else if (data.cat_colors && typeof data.cat_colors === 'object') {
        for (const name of Object.keys(data.cat_colors)) {
          const color = data.cat_colors[name]
          if (typeof color === 'string') list.push({ name, color })
        }
      }
      const map: Record<string, string> = {}
      if (data.cat_map && typeof data.cat_map === 'object') {
        for (const tag of Object.keys(data.cat_map)) {
          const cat = data.cat_map[tag]
          if (typeof cat === 'string' && cat) map[tag] = cat
        }
      }
      _lbCatState.list = list
      _lbCatState.map = map
      applyTagsByCategoryToOpenData()
    } catch {
      // Offline → empty state: the panel renders today's flat list.
    } finally {
      _lbCatLoaded = true
      _lbCatInflight = null
    }
  })()
}

/** Server-verbatim category list for the lightbox tag panel. */
export function getGalleryCatList(): CatItem[] {
  return _lbCatState.list
}

/** Server-verbatim tag → category lookup for the lightbox tag panel. */
export function getGalleryTagCategory(tag: string): string {
  return _lbCatState.map[tag] ?? ''
}

/** Reset the module category cache (tests; mirrors TagSidebar.resetCategoryCache).
 *  No production caller by design — the cache is module-level and lives for the
 *  page's lifetime; only a test needs to go back to the cold state. */
export function resetLightboxCategoryCache(): void {
  _lbCatLoaded = false
  _lbCatInflight = null
  _lbCatState.list = []
  _lbCatState.map = {}
}

// ─── Per-file `_tagsByCategory` (the LIVE grouping channel) ─────────────────
// Why not only the `getCatListFn` / `getTagCategoryNameFn` opts above:
// Lightbox.vue captures those props ONCE at singleton setup
// (`props.getCatListFn || (() => [])` — mount defaults are null at mount, so
// the capture is the empty default forever; later per-open opts never reach
// the panel). The panel's OTHER input — `tagsByCategory`, derived reactively
// per file (`currentTagsByCategory` from `currentFile._tagsByCategory`, the
// same field ContentSearch's `resultToLightboxItem` sets) — IS live. So the
// bridge derives per-file `{category: [tags]}` from the CSV tags × the cached
// `cat_map` (server order for group order, `uncategorized` for the rest —
// the panel's own contract) and attaches it: synchronously in
// `toLightboxItems` when the cache is already warm, plus a reactive
// back-fill of the open `__lbState.data` the moment a cold fetch lands (the
// items are reactive, so the open panel regroups with no reopen).
// Items that already carry `_tagsByCategory` (ContentSearch) are never
// touched. Colors stay the panel's existing fallback map (server defaults).

/** Lightbox item with the ContentSearch-parity category field. */
export type GalleryLightboxFile = LightboxFile & {
  _tagsByCategory?: Record<string, string[]>
  /**
   * `files.content_rating`, carried through so the LIGHTBOX can answer the same
   * SFW question the tile answered.
   *
   * This field was missing and cost a live bug (owner, 2026-11-22): «когда я
   * открываю файл, у которого sfw пометка, в лайтбоксе он почему-то скрыт».
   * `toLightboxItems` copied path/name/tags/width/height and dropped `rating`, so
   * `Lightbox.vue`'s `isSfwMasked(path, 'lightbox', undefined)` failed CLOSED and
   * plated a `general`/`sensitive` file the wall had just shown unplated. The
   * mapping and the type are the only places that can drop it, so both are
   * documented here.
   */
  rating?: string | null
}

/**
 * Group a CSV tag string by the cached tag → category map.
 * Returns undefined when there is nothing to group (panel keeps flat).
 */
export function buildGalleryTagsByCategory(
  tagsCsv: string,
  map: Record<string, string> = _lbCatState.map,
  order: string[] = _lbCatState.list.map((c) => c.name),
): Record<string, string[]> | undefined {
  const tags = (tagsCsv || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
  if (tags.length === 0 || Object.keys(map).length === 0) return undefined
  const buckets = new Map<string, string[]>()
  for (const t of tags) {
    const cat = map[t] ?? 'uncategorized'
    const list = buckets.get(cat)
    if (list) list.push(t)
    else buckets.set(cat, [t])
  }
  const out: Record<string, string[]> = {}
  const seen = new Set<string>()
  for (const name of [...order, ...[...buckets.keys()].sort()]) {
    if (seen.has(name)) continue
    seen.add(name)
    const list = buckets.get(name)
    if (list && list.length > 0) out[name] = list
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Back-fill `_tagsByCategory` onto the currently open lightbox rows. */
function applyTagsByCategoryToOpenData(): void {
  const st = window.__lbState
  if (!st || !Array.isArray(st.data)) return
  if (Object.keys(_lbCatState.map).length === 0) return
  for (const raw of st.data) {
    const item = raw as GalleryLightboxFile
    if (item._tagsByCategory !== undefined) continue
    const tbc = buildGalleryTagsByCategory(item.tags ?? '')
    if (tbc) item._tagsByCategory = tbc
  }
}

async function saveTags(path: string, tags: string): Promise<{ ok?: boolean }> {
  try {
    const res = await fetch('/api/save_file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, tags, source: 'tag_editor' }),
    })
    const data: { ok?: boolean } = await res.json().catch(() => ({}))
    return { ok: !!data.ok }
  } catch {
    return { ok: false }
  }
}

/**
 * Open the clicked tile in the window.Lb singleton.
 * Index resolves against the visible rows (FlowGrid expose `visibleItems`).
 */
export function openGalleryLightbox(
  visibleItems: GalleryItem[],
  item: GalleryItem,
  ctx: GalleryLightboxCtx,
): void {
  if (!window.Lb) return
  const data = toLightboxItems(visibleItems)
  const idx = visibleItems.findIndex((i) => i.path === item.path)
  ensureLightboxCategories()
  window.Lb.open(idx >= 0 ? idx : 0, data, {
    prefix: 'gv',
    tagPanel: true,
    mediaUrlFn: mediaUrlFor,
    nameFn: (f: LightboxFile) => String(f.name ?? f.path ?? ''),
    getCatListFn: getGalleryCatList,
    getTagCategoryNameFn: getGalleryTagCategory,
    ...(ctx.canTag ? { onSaveTags: saveTags } : {}),
    onSearchByTag: ctx.onSearchByTag,
    ...(ctx.onSearchInGallery ? { galleryApplyFilterFn: ctx.onSearchInGallery } : {}),
    ...(ctx.onClose ? { onClose: ctx.onClose } : {}),
  })
}
