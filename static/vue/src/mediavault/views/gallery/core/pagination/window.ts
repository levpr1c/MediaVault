/**
 * Pagination window — a flat list of buttons and ellipses.
 *
 * PURE AND SIDE-EFFECT-FREE. No `.vue`, no Pinia, no `window`, no DOM, no
 * timers, no `Math.random`, no `Date.now`. This is deliberately the arithmetic
 * half of the reference `useGalleryPagination.ts` composable: the reactive half
 * (`computed`, `Ref`, `setPage`) lives in the Pinia store, and this module owns
 * nothing but the numbers.
 *
 * ── SOURCE ──────────────────────────────────────────────────────────────────
 * Ported line-for-line from the real gallery, which is itself a structural port
 * of legacy `renderPaginationControls` / `goToPage`:
 *   • window arithmetic — `MediaVault/static/vue/src/mediavault/views/gallery/
 *     useGalleryPagination.ts:82-117`
 *   • `PAGINATION_MAX_VISIBLE = 7` — same file `:46`
 *   • `visible = pages > 1` — same file `:143`
 *   • `canPrev = page > 1`, `canNext = page < pages` — same file `:144-145`
 *
 * A "nicer" window here would be the third redesign of a control nobody asked
 * to redesign, so the two end anchors and both ellipsis positions are
 * reproduced exactly. The one change of shape: the reference returns
 * `{ entries, pages, gapBefore, gapAfter }` because Vue templates want the
 * flags; the mockup returns the flat `PaginationEntry[]` directly, since the
 * anchors and gaps are ALREADY interleaved in visual order and the flags are
 * recoverable from the array.
 */

/**
 * How many page buttons the window holds.
 *
 * DOWN FROM THE REFERENCE'S 7, on the owner's request: «то что красное надо
 * уменьшить, обрезать», said of the pager sitting in the notch. The window was the
 * dominant term in its width — at 1920 the numbers alone ran 268px of a 442px
 * card — and two fewer page buttons removes roughly 84px. It matters more than it
 * looks: the notch is sized FROM this card, so the whole chrome narrows with it.
 *
 * This is a deliberate departure from `useGalleryPagination.ts:46`, and it is the
 * only one. The end anchors and both ellipsis positions are still reproduced
 * exactly, so the control still reads as "beginning … ending" rather than as a
 * sliding window with no edges.
 */
export const PAGINATION_MAX_VISIBLE = 5

/**
 * One slot in the rendered row, as a discriminated union so a consumer can
 * narrow exhaustively on `kind`. `page: null` IS the ellipsis
 * (`useGalleryPagination.ts:606`), kept inline in one flat list because the
 * anchor/ellipsis ORDER IS the contract — splitting it into two collections is
 * how the visual order silently drifts from the arithmetic.
 */
export type PaginationEntry =
  | { readonly kind: 'page'; readonly page: number }
  | { readonly kind: 'gap'; readonly page: null }

/**
 * The page buttons to render, in visual order, anchors and gaps interleaved.
 *
 * @param page       Requested page. Floored at 1 and clamped to `total`; `0`,
 *                   `NaN` and negatives resolve to 1, `999` resolves to `total`.
 * @param pages      Total page count. Floored at 1, so a failed request
 *                   (`pages = 0`) still renders one page instead of nothing.
 * @param maxVisible Width of the window. Defaults to {@link PAGINATION_MAX_VISIBLE}.
 * @returns A flat, non-empty array. No input can produce an empty row or a
 *          button that leads nowhere.
 *
 * With `total = 42`, `maxVisible = 7`, `half = 3`, page 7 yields
 * `[1, gap, 4…10, gap, 42]`; page 1 yields `[1…7, gap, 42]`; page 42 yields
 * `[1, gap, 36…42]`.
 */
export function paginationWindow(
  page: number,
  pages: number,
  maxVisible: number = PAGINATION_MAX_VISIBLE,
): PaginationEntry[] {
  const total = Math.max(1, Math.floor(pages) || 1)
  const current = Math.min(Math.max(1, Math.floor(page) || 1), total)
  const half = Math.floor(maxVisible / 2)

  let start = 1
  let end = total
  if (total > maxVisible) {
    if (current <= half + 1) end = maxVisible
    else if (current >= total - half) start = total - maxVisible + 1
    else {
      start = current - half
      end = current + half
    }
  }

  const entries: PaginationEntry[] = []
  if (start > 1) entries.push({ kind: 'page', page: 1 })
  if (start > 2) entries.push({ kind: 'gap', page: null })
  for (let i = start; i <= end; i += 1) entries.push({ kind: 'page', page: i })
  if (end < total - 1) entries.push({ kind: 'gap', page: null })
  if (end < total) entries.push({ kind: 'page', page: total })
  return entries
}

/** Whether a Prev control should be enabled — reference `useGalleryPagination.ts:144`. */
export function canPrev(page: number): boolean {
  return page > 1
}

/** Whether a Next control should be enabled — reference `useGalleryPagination.ts:145`. */
export function canNext(page: number, pages: number): boolean {
  return page < pages
}

/**
 * Whether the pagination row renders at all — reference
 * `useGalleryPagination.ts:143` (`gallery.js:574 'total > 1'`). A single page
 * shows no controls at all.
 */
export function isVisible(pages: number): boolean {
  return pages > 1
}