/**
 * The bridge to the shared lightbox — one function, no state.
 *
 * ── WHY THE LIGHTBOX AND NOT A NEW TAB ─────────────────────────────────────
 * Clicking a picture must open the viewer the gallery already uses, so arrow keys,
 * the tag panel and the scroll lock behave the way they do everywhere else.
 * `window.Lb` is that singleton (`lightbox/mount.ts`), mounted by `mediavault.ts`
 * before the router, so it exists on this page by construction.
 *
 * ── THE DOWNLOAD BUTTON IS ENABLED HERE, AND ONLY HERE ─────────────────────
 * `LightboxPanel` renders its download button only when an `onDownload` callback
 * was passed (`:439`). That makes this page's surface the one place it appears: a
 * wall post is somebody else's file that can be fetched, while a gallery file is
 * already on disk and a feed already knows whether you own it. Passing the
 * callback HERE is the whole switch — no flag, no second build.
 *
 * ── TAGS RENDER BY CATEGORY ────────────────────────────────────────────────
 * The panel groups `_tagsByCategory` when a file carries it, and falls back to
 * `getTagCategoryNameFn` for a CSV tag list. Both are supplied from the picker's
 * own vocabulary (`GET /api/categories`), so the viewer's ordering and colours are
 * the same family the wall's caption used — one index, two surfaces.
 *
 * ── `mediaUrlFn` MAPS THROUGH THE CDN PROXY ────────────────────────────────
 * A `LightboxFile.path` is normally a library path that `mediaUrlFn` turns into
 * `/api/media?path=`. A post here is somebody else's file, so its "path" IS the
 * remote URL — but `cdn.donmai.us` is IP-blocked for browsers, so the display URL
 * goes through `proxiedCdnUrl`, exactly as the wall's own `<img>` does. The raw
 * URL stays on the post for the download request: the backend fetches it itself.
 */

import { toggleTag } from '../../../shared/tagSelect'
import { proxiedCdnUrl } from '../../../shared/cdnProxy'
import type { LightboxFile } from '../../../components/Lightbox.vue'
import type { WallPost } from './types'

/** One `CatItem`, in the shape both the lightbox's props and its panel speak. */
interface CatEntry {
  name: string
  color: string
}

export interface WallLightboxContext {
  /** The picker's vocabulary: tag → family. */
  familyOf: (tag: string) => string
  /** Hex for a family — the same colour the tile chip was painted with. */
  colourOf: (family: string) => string
  /** Mark or unmark a tag in the shared selection. */
  onTagClick?: (tag: string) => void
  /** The download button's action. Omitted on every other surface. */
  onDownload?: (post: WallPost) => void
  /** Live ownership, so the button's label follows a task that just completed. */
  isOwned?: (post: WallPost) => boolean
}

/** A family name that is not in the vocabulary is shown after the known ones. */
const UNCATEGORISED = 'uncategorized'

function tagsByCategory(post: WallPost, familyOf: (tag: string) => string): Record<string, string[]> {
  const buckets: Record<string, string[]> = {}
  for (const tag of post.tags) {
    const family = familyOf(tag)
    const bucket = family === '' ? UNCATEGORISED : family
    const list = buckets[bucket]
    if (list === undefined) buckets[bucket] = [tag]
    else list.push(tag)
  }
  return buckets
}

/** The media key for one post: the remote file when known, else its preview. */
function displayUrl(post: WallPost): string {
  return proxiedCdnUrl(post.file_url !== '' ? post.file_url : post.thumb)
}

/**
 * One `LightboxFile` per post, in wall order — the order the arrows walk.
 *
 * `_tagsByCategory` is an extra key the panel reads (`Lightbox.vue:362`); the post
 * itself rides along as `_wallPost` so the download callback can recover the
 * `file_url` the viewer never displays.
 */
export function wallLightboxFiles(posts: readonly WallPost[], ctx: WallLightboxContext): LightboxFile[] {
  return posts.map((post) => ({
    path: displayUrl(post),
    name: `${post.source} #${post.id}`,
    tags: post.tags.join(','),
    width: 0,
    height: 0,
    rating: null,
    _displayName: `${post.source} #${post.id}`,
    _sourceSite: post.source,
    // The source ID, which is what the viewer's own contract means by `_source`
    // (`Lightbox.vue:532` compares it to `'jr'`). The post's page URL is reachable
    // through `_wallPost` for the download and through the panel's own source link.
    _source: post.source,
    _tagsByCategory: tagsByCategory(post, ctx.familyOf),
    _wallPost: post,
  }))
}

/**
 * Open the shared lightbox on *index* of *posts*.
 *
 * Returns false when `window.Lb` is missing (a build or a test without the
 * lightbox mount), so the caller can fall back to the post's own page instead of
 * swallowing the click.
 */
export function openWallLightbox(
  posts: readonly WallPost[],
  index: number,
  ctx: WallLightboxContext,
): boolean {
  const bridge = typeof window === 'undefined' ? undefined : window.Lb
  if (!bridge || typeof bridge.open !== 'function') return false
  if (index < 0 || index >= posts.length) return false

  const onTagClick = ctx.onTagClick ?? defaultTagClick
  const owned = ctx.isOwned ?? (() => false)
  const downloadFor = ctx.onDownload

  bridge.open(index, wallLightboxFiles(posts, ctx), {
    // The path already IS the URL (proxied where the host needs it).
    mediaUrlFn: (path: string) => path,
    // Read-only: there are no local files here to retag or delete.
    readonly: true,
    tagPanel: true,
    arrowNav: true,
    onTagClick,
    // The ONE place this is passed — see this file's header.
    onDownload: downloadFor === undefined
      ? undefined
      : (file: LightboxFile) => {
          const post = (file as { _wallPost?: WallPost })._wallPost
          if (post !== undefined) downloadFor(post)
        },
    // Read during the panel's render, so a task that completes while the viewer is
    // open relabels the button without reopening it.
    downloadLabelFn: (file: LightboxFile) => {
      const post = (file as { _wallPost?: WallPost })._wallPost
      return post !== undefined && owned(post) ? '✓' : ''
    },
    /**
     * ── THE HAND-BACK ──────────────────────────────────────────────────────
     * `window.Lb` is a singleton whose options PERSIST across opens: `mount.ts`
     * copies a key only when it is not `undefined`, so a callback set by one
     * surface stays set for the next one. Left alone, the download button would
     * keep appearing on the GALLERY's viewer after a wall post had been opened
     * once, and pressing it would do nothing (a gallery file carries no
     * `_wallPost`). So the two download callbacks are cleared when this viewer
     * closes — the wall is the only surface that ever sets them, which makes the
     * cleanup safe to do unconditionally.
     */
    onClose: () => {
      const state = typeof window === 'undefined' ? undefined : window.__lbState
      if (state === undefined) return
      state.onDownload = null
      state.downloadLabelFn = null
      state.onClose = null
    },
    getCatListFn: (): CatEntry[] => {
      const seen = new Set<string>()
      const list: CatEntry[] = []
      for (const tag of posts.flatMap((post) => post.tags)) {
        const family = ctx.familyOf(tag)
        if (seen.has(family)) continue
        seen.add(family)
        list.push({ name: family, color: ctx.colourOf(family) })
      }
      return list
    },
    getTagCategoryNameFn: (tag: string) => ctx.familyOf(tag),
    prefix: 'nw',
  })
  return true
}

/** Mark or unmark *tag* in the shared selection. A click is a CHOICE, not an action. */
function defaultTagClick(tag: string): void {
  const chosen = tag.trim()
  if (chosen === '') return
  toggleTag(chosen)
}
