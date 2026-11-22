/**
 * ── TAG SELECTION → THE WALL'S OWN FILTER (2026-11-10) ──────────────────────
 * The owner: «ПРИ ВЫБОРЕ ТЕГОВ, ПОИСК ДОЛЖЕН ПО ЛОКАЛЬНОЙ ГАЛЕРЕЕ ДЕЛАТЬСЯ, А НЕ
 * ЧЕРЕЗ SEARCH». A tag click is a FILTER of the wall that is already on screen,
 * not the first half of a prepared search that ends on another page. The live
 * gallery fetches the whole collection once (`core/data/media.ts:14-21`), so a tag
 * predicate over `filtered` costs no request: selecting tags narrows
 * `filtered` → `sorted` → `paged`, and `feed.total` (which is `filtered.length`)
 * keeps describing the filtered set by construction.
 *
 * ── WHY A HOOK, AND WHY THE TWO HOLDERS STAY TWO ────────────────────────────
 * The marks live in `shared/tagSelect.ts` (module state, shared with the lightbox
 * build, which has no Pinia); the filter lives in `stores/useGallery.ts`
 * (`selectedTags`, persisted, the only tag input to `filtered`). Neither can
 * absorb the other: the lightbox has no store, and the store must not learn about
 * a prepared search. What is needed is a MIRROR, and a mirror is VIEW behaviour —
 * which is exactly what the D-STORE rule sends here instead of into the store.
 *
 * The mirror runs BOTH ways on purpose, because the writes come from several
 * surfaces and there is no single choke point:
 *   · store → selection — the sidebar's group chips and suggestion menu, the chip
 *     row's ✕, the empty state's «Clear», and the persisted filter on mount all
 *     write `store.selectedTags`. Without this direction a suggestion would
 *     filter the wall and leave the shared selection empty, which the lightbox
 *     would then report as "no tags chosen".
 *   · selection → store — a TILE's caption chip (`GalleryTile.vue`) writes only
 *     the shared selection. This direction is what makes them filter the wall.
 *     SINCE 2026-11-22 it is SKIPPED while the lightbox is open: inside the
 *     viewer a chip click is a mark and nothing else, and the narrowing is the
 *     viewer's own «Поиск по галерее» button (see the watcher).
 * Either direction is a no-op when the two already agree (both sides compare
 * first), so the two watchers cannot chase each other.
 *
 * ── MOUNTED BY THE PANEL, NOT BY THE VIEW ───────────────────────────────────
 * `GalleryView.vue` is assembly only ("no behaviour, no store access" — its own
 * header). `GallerySidebar.vue` is the tag panel, it is mounted with the view for
 * the view's whole life (the collapse is a class, never a `v-if`), and it already
 * owned the store↔selection coupling this hook replaces. Mounting it in the wall
 * or the grid would hand the same behaviour to a second owner.
 *
 * ── WHY IT REMEMBERS A PAGE ─────────────────────────────────────────────────
 * Every filter write resets the page to 1 — an offset computed against the
 * previous result set is a page of nothing. That is right while the reader is
 * filtering and wrong the moment they STOP: the owner's rule is that deselecting
 * puts the list back EXACTLY, page position included if that page still exists.
 * So the hook keeps the last page seen while the filter was empty and restores it
 * (through `setPage`, which clamps) when the last tag goes away. That is the
 * reading-position half of the filter, which is why it lives in the view's hook
 * rather than in the store's action.
 */
import { watch } from 'vue'

import { useGalleryStore } from '../../../stores/useGallery'
import { setSelection, tagSelection } from '@/shared/tagSelect'

/** Order-sensitive equality. Both holders are lists of tag keys, in pick order. */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

/**
 * Start mirroring. Call once from `setup()` of a component that lives exactly as
 * long as the wall — `GallerySidebar.vue` today.
 */
export function useGalleryTagSelection(): void {
  const store = useGalleryStore()

  /**
   * `seenPage` is the last page observed while the wall was UNFILTERED, and
   * `pageBeforeFilter` is the one worth restoring — captured at the moment the
   * filter goes empty → non-empty.
   *
   * Both exist because a filter write is TWO mutations (the tag set, then the
   * page-1 reset) and this tracker's own job runs first in the flush: when the
   * filter EMPTIES, it sees the brand-new page 1 and would otherwise destroy the
   * position it is meant to remember. `pageBeforeFilter` was captured before that
   * reset, so it survives.
   */
  let seenPage = store.page
  let pageBeforeFilter = store.page

  watch(
    () => (store.selectedTags.length === 0 ? store.page : null),
    (page) => {
      if (page !== null) seenPage = page
    },
    { immediate: true },
  )

  // ── store → selection ──────────────────────────────────────────────────────
  watch(
    () => store.selectedTags,
    (tags, previous) => {
      /*
       * THE ONE ASYMMETRY, ON THE MOUNT RUN ONLY. An empty store on mount would
       * blank a selection made somewhere the wall could not observe. In practice
       * the only such surface is the lightbox, which mounts INSIDE this view, so
       * this is insurance — but wiping marks a reader just made is the one outcome
       * that must never happen silently, so the direction flips instead: the
       * pre-existing selection wins and the wall adopts it. `setTags` re-enters
       * this watcher once, with a non-empty `previous`, and that run is a no-op.
       */
      if (previous === undefined && tags.length === 0 && tagSelection.value.length > 0) {
        store.setTags(tagSelection.value)
        return
      }

      if (!sameTags(tags, tagSelection.value)) setSelection(tags)

      // `previous` is `undefined` only on the mount run, which is not a transition.
      if (previous === undefined) return

      // The filter started: remember where the reader was reading.
      if (previous.length === 0 && tags.length > 0) pageBeforeFilter = seenPage

      // The filter emptied: put the reader back, clamped to a page that exists.
      if (previous.length > 0 && tags.length === 0) store.setPage(pageBeforeFilter)
    },
    { immediate: true },
  )

  // ── selection → store ──────────────────────────────────────────────────────
  /**
   * ── EXCEPT WHILE THE VIEWER IS OPEN (2026-11-22) ──────────────────────────
   * This is the direction that used to make a tag click "silently filter the
   * wall": the lightbox's tag panel writes the shared selection, this watcher
   * copied it into the store, and the wall behind the viewer narrowed without
   * anything on screen saying so. The owner's verdict on that: a click in the
   * viewer marks and NOTHING else, and the narrowing is a button —
   * «Поиск по галерее», which reaches the store through
   * `core/lightbox/bridge.ts`'s `onSearchInGallery`.
   *
   * The wall's OWN chips keep filtering exactly as they did (tile captions,
   * sidebar chips): they write the same module, but no viewer is open when you
   * press them, so this guard does not see them. `window.__lbState` is the
   * lightbox's published state (`lightbox/mount.ts`), the one surface both
   * bundles share — the same bridge that gives this SPA `window.Lb`.
   */
  watch(tagSelection, (tags) => {
    if (isLightboxOpen()) return
    if (sameTags(tags, store.selectedTags)) return
    store.setTags(tags)
  })
}

/** Is the lightbox singleton showing a file right now? */
function isLightboxOpen(): boolean {
  const host = globalThis as unknown as { __lbState?: { isOpen?: boolean } }
  return host.__lbState?.isOpen === true
}
