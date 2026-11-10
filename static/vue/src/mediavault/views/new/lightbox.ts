/**
 * The bridge to the shared lightbox — one function, no state.
 *
 * ── WHY THE LIGHTBOX AND NOT A NEW TAB ─────────────────────────────────────
 * The owner asked for "открытие в лайтбоксе": clicking a card must show the post
 * in the same viewer the gallery and content-search already use, so arrow keys,
 * zoom, the tag panel and the scroll lock all behave the way they do everywhere
 * else. `window.Lb` is that singleton (`lightbox/mount.ts`), mounted by
 * `mediavault.ts` before the router, so it exists on this page by construction.
 *
 * ── WHY `mediaUrlFn` IS THE IDENTITY ───────────────────────────────────────
 * A `LightboxFile.path` is normally a library path that `mediaUrlFn` maps to
 * `/api/media?path=…`. A post here is somebody else's file: its "path" IS the
 * remote URL, so the mapper returns its argument. That keeps ONE code path in the
 * lightbox instead of a second renderer for remote posts.
 *
 * ── THE TAG CLICK GOES THROUGH THE SHARED SELECTION ─────────────────────────
 * `shared/tagSelect.ts` landed while this lane was in flight, so the click uses it
 * instead of the `?q=` fallback the brief allowed for. That module's model is
 * "a click MARKs a tag; ONE button runs the search with every marked tag" — so a
 * click here toggles the shared selection, which is the same selection the
 * lightbox's own panel renders and the same one the gallery's wall chips mark.
 * Searching from the click itself would contradict that model and would navigate
 * away from the post the reader is still looking at.
 */

import { toggleTag } from '../../../shared/tagSelect'
import type { LightboxFile } from '../../../components/Lightbox.vue'
import type { FeedPost, NewPost } from './types'

/** Where a tag search lands once the shared selection is spent. */
export const LOCAL_SEARCH_PATH = '/mediavault/search'

/**
 * A feed post, in the shape the shared lightbox and the full-feed card speak.
 *
 * The three facts a `FeedPost` has no opinion about arrive as their "the source did
 * not say" values: `score: 0` (hidden by `formatScore`), `created_at: 0` when the
 * post carries no date (hidden by `formatDate`), and `0 × 0` dimensions, which the
 * lightbox treats as unknown. `is_ai` is `false` — the feed contract does not
 * classify posts, and a badge invented here would be a claim about somebody's art.
 *
 * `page_url` becomes `url`, which is what both consumers expect: the card's "open on
 * the source" anchor and the lightbox's `_source` breadcrumb.
 */
export function feedPostToNewPost(post: FeedPost): NewPost {
  return {
    source: post.source,
    id: post.id,
    url: post.page_url,
    preview_url: post.thumb,
    file_url: post.file_url,
    tags: post.tags,
    score: 0,
    created_at: post.date_known && typeof post.post_date === 'number' ? post.post_date : 0,
    width: 0,
    height: 0,
    is_ai: false,
  }
}

/** The media key for one post: the remote file when known, else its identity. */
function mediaPath(post: NewPost): string {
  return post.file_url || post.preview_url || `${post.source}:${post.id}`
}

/** One `LightboxFile` per post, in feed order — the order the arrows walk. */
export function lightboxFiles(posts: readonly NewPost[]): LightboxFile[] {
  return posts.map((post) => ({
    path: mediaPath(post),
    name: `${post.source} #${post.id}`,
    // The lightbox speaks CSV tags; the payload speaks an array.
    tags: (post.tags ?? []).join(','),
    width: post.width || 0,
    height: post.height || 0,
    _displayName: `${post.source} #${post.id}`,
    _sourceSite: post.source,
    _source: post.url,
  }))
}

/** Mark or unmark *tag* in the shared selection. A click is a CHOICE, not an action. */
export function markTag(tag: string): void {
  const chosen = tag.trim()
  if (chosen === '') return
  toggleTag(chosen)
}

/**
 * Open the shared lightbox on *index* of *posts*.
 *
 * Returns false when `window.Lb` is missing (a page rendered without the lightbox
 * mount), so the caller can fall back to the post's own URL instead of doing
 * nothing at all.
 */
export function openPostLightbox(
  posts: readonly NewPost[],
  index: number,
  onTagClick: (tag: string) => void = markTag,
): boolean {
  const bridge = typeof window === 'undefined' ? undefined : window.Lb
  if (!bridge || typeof bridge.open !== 'function') return false
  if (index < 0 || index >= posts.length) return false
  bridge.open(index, lightboxFiles(posts), {
    // Remote media: the "path" already is the URL.
    mediaUrlFn: (path: string) => path,
    // Read-only: there are no local files here to retag or delete.
    readonly: true,
    tagPanel: true,
    arrowNav: true,
    onTagClick,
    prefix: 'nw',
  })
  return true
}

/**
 * Open the shared lightbox on one feed's posts — the strip and the full-feed sheet
 * both walk the posts they are drawing, so a card click never depends on which
 * component rendered it.
 *
 * Returns false when `window.Lb` is missing, so the caller can fall back to the
 * post's own page instead of swallowing the click.
 */
export function openFeedLightbox(
  posts: readonly FeedPost[],
  index: number,
  onTagClick: (tag: string) => void = markTag,
): boolean {
  return openPostLightbox(posts.map(feedPostToNewPost), index, onTagClick)
}
