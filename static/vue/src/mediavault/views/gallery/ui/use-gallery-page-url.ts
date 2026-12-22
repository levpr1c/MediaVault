import { watch } from 'vue'
import type { LocationQuery } from 'vue-router'

import { useRouterMaybe } from '@/shared/routerContext'
import { parsePageQuery } from '@/shared/url'
import { useGalleryStore } from '../../../stores/useGallery'

/**
 * `use-gallery-page-url` — the wall's page, made addressable as `?page=N`.
 *
 * ── WHY THE URL AT ALL ───────────────────────────────────────────────────────
 * The pager was the last in-page state with no address. Page 7 lived only in the
 * Pinia store, so the browser's Back button had nothing to step back TO and left
 * `/mediavault/gallery` for whatever route preceded it. The owner's report is
 * exactly that, on the tag manager (`?page=` there is the same fix); the gallery
 * had the identical hole, one screen over.
 *
 * With the page in the URL the history model falls out of the router for free:
 * pressing page 2 PUSHES an entry, so Back returns to page 1, then to whatever
 * route came before the gallery. Forward re-opens the page that was left. Nothing
 * here listens to `popstate` itself — the router already owns that event, and a
 * second listener would race it.
 *
 * ── WHICH WRITES PUSH AND WHICH REPLACE ──────────────────────────────────────
 *   * a page the reader chose (pager click) → PUSH: it is a place they can go
 *     back from;
 *   * everything else (a filter landing the list on page 1 again, the store
 *     clamping a page that no longer exists) → REPLACE: the reader did not ask to
 *     navigate, so the entry they are standing on is corrected in place.
 * A filter reset that pushed would put "page 7 → (filter) → page 1" in history as
 * two entries and make Back feel like it did nothing.
 *
 * ── COLD DEEP LINK ───────────────────────────────────────────────────────────
 * `pageCount` is 1 until the collection arrives, and `store.setPage` CLAMPS to
 * it, so the wanted page cannot be applied at setup — it would be clamped to 1
 * and lost. The request is therefore held in `pending` and applied the moment
 * `pageCount` can honour it. Applying a page that the collection does not have
 * is the store's business: `setPage` clamps, and the store watcher below then
 * corrects the URL to the page that actually exists.
 *
 * ── TWO PAGER INSTANCES, ONE CONTRACT ────────────────────────────────────────
 * `GalleryPagination` mounts twice (above and below the wall) and both instances
 * call this hook. Everything is idempotent — applying the same pending page twice
 * is a no-op the second time, and a `replace` with the query the URL already
 * carries never runs — EXCEPT the push marker: it has to be shared, because the
 * instance that was NOT clicked sees the same `store.page` change a moment
 * before the URL catches up and would otherwise replace the entry the clicked
 * instance just pushed (measured: `?page=2` in the address, `history.length`
 * still 1). See `pushedPage` below.
 */
export interface GalleryPageUrl {
  /** Choose a page: the store moves, the URL gains a PUSHED entry. */
  commitPage: (page: number) => void
}

/**
 * The page a PUSH of ours is already carrying to the address.
 *
 * MODULE-SCOPED on purpose — see the note inside the hook. The pager mounts
 * twice and both instances run the hook; a per-instance marker let the second
 * instance replace the first one's pushed entry, which collapsed two history
 * entries into one and left Back with nothing to step on.
 */
let pushedPage: number | null = null

export function useGalleryPageUrl(): GalleryPageUrl {
  const store = useGalleryStore()
  const router = useRouterMaybe()

  // No router (the CSS / geometry suites mount the pager bare): page changes
  // still work, they simply have no address to record.
  if (router === null) {
    return { commitPage: (page) => store.setPage(page) }
  }

  const currentQuery = (): LocationQuery => router.currentRoute.value.query
  /** The page the address currently names. No `?page=` means page 1. */
  const urlPage = (): number => parsePageQuery(currentQuery().page) ?? 1

  function queryFor(page: number): LocationQuery {
    const query: LocationQuery = { ...currentQuery() }
    if (page > 1) query.page = String(page)
    else delete query.page
    /*
     * ── THE TAG FILTER IS THE OTHER WRITER'S PARAMETER (2026-12-08) ──────────
     * This query is built from the address as it was BEFORE any write that is
     * still in flight (`router.replace` is asynchronous), so `?tags=` here can
     * name a filter the store has already dropped — the chip was removed, the
     * page reset fires this writer, and the stale copy is written back. The store
     * is the truth for the filter (`use-gallery-tags-url.ts` owns that direction),
     * so this writer always re-states it from the store instead of echoing the
     * address. Either writer may land last now; neither can resurrect a tag.
     */
    const tags = store.selectedTags
    if (tags.length > 0) query.tags = tags.join(',')
    else delete query.tags
    return query
  }

  let pending: number | null = parsePageQuery(currentQuery().page)

  // Cold deep link: apply the wanted page as soon as the collection can honour it.
  watch(
    () => store.pageCount,
    (count) => {
      if (pending === null || count <= 1) return
      const target = pending
      pending = null
      store.setPage(target)
    },
    { immediate: true },
  )

  // Back / Forward → the store. This is the whole Back contract: the browser
  // restores the address, and the address is the source of truth for the page.
  watch(
    () => router.currentRoute.value.query.page,
    (raw) => {
      pending = null
      const target = parsePageQuery(raw) ?? 1
      if (pushedPage !== null) {
        // Two quick page clicks queue two pushes; the address passes through
        // the intermediate page on its way to the last one. Following it there
        // would drag the wall backwards, so only the page we last asked for is
        // adopted.
        if (target !== pushedPage) return
        pushedPage = null
      }
      if (target !== store.page) store.setPage(target)
    },
  )

  // Store → address, for the changes the reader did NOT ask to navigate to:
  // filter resets (page → 1), clamps, and a deep-linked page that does not exist.
  watch(
    () => store.page,
    (page) => {
      if (pushedPage === page) return
      if (urlPage() === page) return
      void router.replace({ query: queryFor(page) })
    },
  )

  return {
    commitPage(page: number): void {
      if (page === store.page) return
      store.setPage(page)
      const target = store.page
      pushedPage = target
      // A push that never lands (an aborted navigation) must not wedge the
      // marker: the next Back would be ignored forever. Clear it either way.
      const settle = (): void => { if (pushedPage === target) pushedPage = null }
      void router.push({ query: queryFor(target) }).then(settle, settle)
    },
  }
}
