import { watch } from 'vue'
import type { LocationQuery } from 'vue-router'

import { useRouterMaybe } from '@/shared/routerContext'
import { useGalleryStore } from '../../../stores/useGallery'

/**
 * `use-gallery-tags-url` — the wall's tag filter, made addressable as `?tags=a,b`.
 *
 * ── WHY THE ADDRESS AT ALL (2026-12-04) ──────────────────────────────────────
 * The owner asked for the lightbox's «Поиск по галерее» to be openable in a new
 * tab with a middle click. A middle click is the browser's gesture and it only
 * exists for `<a href>`, so the button's destination has to be a real address:
 * `/mediavault/gallery?tags=<the marked keys>`. That address is useless unless
 * the wall can read it, and this hook is the reader.
 *
 * It is also the writer, because an address that only works one way is a trap:
 * a reader who filters, copies the URL and opens it elsewhere must get the same
 * wall. Every write is a REPLACE — a filter is not a navigation, so Back must not
 * step through every chip that was picked (the same rule `use-gallery-page-url`
 * records for the pager's non-click corrections).
 *
 * ── WHAT A TAG KEY CAN CONTAIN ───────────────────────────────────────────────
 * A tag is one CSV element of `files.tags`, so it can never contain a comma: the
 * comma is therefore the separator, and no escaping beyond `URLSearchParams`'s
 * own is needed. Underscores and parentheses are legal and travel as-is.
 *
 * ── COLD LOAD VS THE PERSISTED FILTER ────────────────────────────────────────
 * `selectedTags` is persisted in prefs and the store seeds itself from there, so
 * an address WITHOUT `?tags=` must not wipe it — the persisted filter is the
 * truth on a plain `/mediavault/gallery` visit. An address WITH the parameter is
 * the truth, including the empty form (`?tags=`), which is an explicit clear.
 * `mounted` separates the two: the first read is the cold-load case, every later
 * read is Back/Forward, where "no parameter" does mean "no filter".
 *
 * ── THE PAGE IS CARRIED, NOT DROPPED ─────────────────────────────────────────
 * `setTags` resets the page to 1, and `use-gallery-page-url` corrects `?page=`
 * on its own. Both writers read the live store rather than only the route, so
 * whichever replacement lands last still describes the same wall — a race
 * between the two can never leave `?tags=` pointing at a page the store is not
 * on, nor drop one of the two parameters.
 */
export function useGalleryTagsUrl(): void {
  const store = useGalleryStore()
  const router = useRouterMaybe()

  // No router (the geometry / CSS suites mount the panel bare): the filter still
  // works, it simply has no address to record.
  if (router === null) return

  const currentQuery = (): LocationQuery => router.currentRoute.value.query

  /** `?tags=a,b` → `['a', 'b']`, trimmed, de-duplicated, order preserved. */
  function parseTags(raw: unknown): string[] {
    const values = Array.isArray(raw) ? raw : [raw]
    const tags: string[] = []
    for (const value of values) {
      if (typeof value !== 'string') continue
      for (const part of value.split(',')) {
        const tag = part.trim()
        if (tag !== '' && !tags.includes(tag)) tags.push(tag)
      }
    }
    return tags
  }

  /** Order-sensitive equality — `selectedTags` IS the query text. */
  function sameTags(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((tag, index) => tag === b[index])
  }

  let mounted = false

  // ── address → store: a cold deep link, Back and Forward ────────────────────
  watch(
    () => router.currentRoute.value.query.tags,
    (raw) => {
      if (!mounted && raw === undefined) {
        // Plain `/mediavault/gallery`: the store's persisted filter is the truth.
        mounted = true
        return
      }
      mounted = true
      const tags = parseTags(raw)
      if (!sameTags(tags, store.selectedTags)) store.setTags(tags)
    },
    { immediate: true },
  )

  // ── store → address, for every writer of the filter ───────────────────────
  /**
   * One writer for both the store watcher and the reconciliation below. The
   * query is built from the LIVE route and then corrected with the store's own
   * values, so the address always describes the wall that is on screen.
   *
   * An ARROW CONST, not a `function` declaration: a hoisted declaration is
   * analysed as callable before the `router === null` guard, so the narrowing
   * would not reach its body (TS18047).
   */
  const writeAddress = (): void => {
    const tags = store.selectedTags
    if (sameTags(tags, parseTags(currentQuery().tags))) return
    const query: LocationQuery = { ...currentQuery() }
    if (tags.length) query.tags = tags.join(',')
    else delete query.tags
    // Carry the store's page explicitly: `setTags` just reset it to 1, and
    // reading the route here would race `use-gallery-page-url`'s own replace.
    if (store.page > 1) query.page = String(store.page)
    else delete query.page
    void router.replace({ query })
  }

  watch(() => store.selectedTags, writeAddress, { immediate: true })

  /*
   * ── RE-ASSERT AFTER ANOTHER WRITER'S REPLACE (2026-12-04) ──────────────────
   * `router.replace` is ASYNCHRONOUS: `currentRoute` still shows the previous
   * query until the navigation resolves. Two hooks therefore CANNOT see each
   * other's pending write in the same flush — and `use-gallery-page-url` owns a
   * second writer of the same query object. Measured shape of the bug: filtering
   * while on page 3 changes `selectedTags` and `page` in one tick; this hook
   * writes `?tags=…`, the pager's watcher then builds its own query from the
   * PREVIOUS route (page 3, no tags) and replaces the whole thing, so the tags
   * vanish from an address whose store still holds them.
   *
   * The store is the truth, so this watcher puts the address back whenever the
   * two disagree. It converges: every write makes them equal, so the route
   * change it causes is a no-op here. Back/Forward are safe by ORDER — the
   * address→store watcher above runs first in the same flush and has already
   * moved the store to the address's tags by the time this one compares.
   */
  watch(
    () => router.currentRoute.value.fullPath,
    () => writeAddress(),
  )
}
