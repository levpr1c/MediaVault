/**
 * The wall's arithmetic — pure, so it is unit-tested without a DOM.
 *
 * ── THE PACKER IS BORROWED, NOT REBUILT ─────────────────────────────────────
 * `computeMasonry` from `views/gallery/core/layout/masonry.ts` is the repo's only
 * live packer. It assigns `column = index % columns` and emits ABSOLUTE boxes in
 * index order, which is what makes DOM order equal visual order (row-major) and
 * what lets a keyboard user walk the wall left-to-right instead of down one
 * column. Re-implementing a "shortest column" packer here — which is what
 * `components/masonry-wall.vue` does in its `column` mode — would reintroduce the
 * exact defect that packer was written to remove, and would also drag a Vue
 * component built around measured heights into a surface that has none.
 *
 * ── WHY CARD HEIGHTS ARE COMPUTED, NOT MEASURED ─────────────────────────────
 * Every post carries `width`/`height` from the payload, so the plate's height is
 * `colWidth / ratio` — arithmetic, available before a single preview decodes. The
 * tag row below the plate is a fixed band reserved through `extraHeights`, so the
 * packer's cursor accounts for something it cannot see (same mechanism the
 * gallery's `below` caption uses).
 *
 * ── 0×0 IS NORMAL, NOT AN ERROR ─────────────────────────────────────────────
 * A source that omits dimensions yields `0`, and `getThumbRatio` answers
 * `DEFAULT_RATIO` (a square) for it. That is the honest neutral: it claims
 * neither portrait nor landscape, and `object-fit: cover` then crops the actual
 * preview into it.
 */

import { computeMasonry, type MasonryLayout } from '../gallery/core/layout/masonry'
import { getThumbRatio } from '../gallery/core/preview/thumb-ratio'
import type { NewPost } from './types'

/** Narrowest sensible card, matching the gallery's S-density floor. */
export const CARD_MIN_WIDTH = 190

/**
 * Gutter on both axes. 16 rather than the gallery's 8: this wall is a reading
 * grid of at most 50 cards, not a 2800-tile contact sheet, and 16 is the value the
 * grid it replaces already used.
 */
export const WALL_GAP = 16

/** Height reserved under each plate for the tag row, so the packer's cursor sees it. */
export const CARD_FOOT_HEIGHT = 42

/** The display ratio for one post; `0×0` collapses to the neutral square. */
export function postRatio(post: Pick<NewPost, 'width' | 'height'>): number {
  return getThumbRatio(post.width, post.height)
}

/** Pack one page of posts into absolute boxes. `containerWidth <= 0` → one column. */
export function packWall(posts: readonly NewPost[], containerWidth: number): MasonryLayout {
  return computeMasonry(posts.map(postRatio), {
    containerWidth,
    targetWidth: CARD_MIN_WIDTH,
    gap: WALL_GAP,
    // The same reservation for every card: unlike the gallery, this surface has
    // no "no tags" variant, because a tag search result always has the tag.
    extraHeights: posts.map(() => CARD_FOOT_HEIGHT),
  })
}
