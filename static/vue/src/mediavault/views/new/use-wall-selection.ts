/**
 * The selection, held in the URL.
 *
 * ── WHY THE ADDRESS BAR AND NOT A `ref` ────────────────────────────────────
 * The brief's rule: «the selection lives in the URL (`?tags=a,b`) so a view can be
 * linked and reloaded». That is a product requirement, not a convenience — a wall
 * IS its selection, so a wall without its tags in the address is a page you cannot
 * send to anyone, cannot bookmark, and lose on every reload. This is the one place
 * in the SPA where the previous revision's «no address-bar state» note does not
 * apply, and the reason it does not is that the owner asked for it here.
 *
 * ── READ FROM THE ROUTE, WRITE THROUGH THE ROUTER ──────────────────────────
 * The route is the single source of truth: the computed selection reads
 * `route.query.tags`, and every mutation replaces the query. That makes Back and
 * Forward work for free (a browser arrow walks the selections the reader tried),
 * and it means there is no second copy that can drift from the link. A write that
 * would not change the query is skipped — a removable chip pressed twice must not
 * push two history entries.
 *
 * ── THE CAP LIVES IN THE PICKER, NOT HERE ──────────────────────────────────
 * `add` refuses the ninth tag by returning the selection unchanged; the picker is
 * what says WHY (`selectionFull`). Silently truncating a link that names twelve
 * tags is the other option, and it would show a wall that quietly answers less
 * than the URL claims.
 */

import { computed, type ComputedRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { addTag, removeTag, selectionFromQuery, selectionFull, selectionToQuery } from './wall-logic'

export interface UseWallSelection {
  selection: ComputedRef<string[]>
  /** At the server's cap — the picker's next press needs a sentence, not a request. */
  full: ComputedRef<boolean>
  add: (tag: string) => void
  remove: (tag: string) => void
  clear: () => void
  /** Replace the whole selection in one write (a favourite is added, not toggled). */
  commit: (next: readonly string[]) => void
}

export function useWallSelection(): UseWallSelection {
  const route = useRoute()
  const router = useRouter()

  const selection = computed<string[]>(() => selectionFromQuery(route.query.tags))
  const full = computed<boolean>(() => selectionFull(selection.value))

  function commit(next: readonly string[]): void {
    const value = selectionToQuery(next)
    // No redundant navigation: pressing an already-selected chip is a no-op, and a
    // no-op must not add a history entry the reader has to walk back through.
    if (value === selectionToQuery(selection.value)) return
    const query = { ...route.query }
    if (value === '') delete query.tags
    else query.tags = value
    void router.replace({ query })
  }

  return {
    selection,
    full,
    add: (tag) => commit(addTag(selection.value, tag)),
    remove: (tag) => commit(removeTag(selection.value, tag)),
    clear: () => commit([]),
    commit,
  }
}
