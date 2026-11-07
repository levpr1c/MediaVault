/**
 * includeComics — the shared «Учитывать комиксы» / "Include comics" scope bit.
 *
 * WHY IT LIVES IN A LEAF MODULE AND NOT INSIDE `useUntagged`: two callers are
 * already on the tagfetch screen (the untagged listing and the retry dispatch,
 * both owned by `useUntagged`) and a third is coming (the auto-scan body, see
 * the note below). A module-level `ref` lets the control, the list and the
 * retry read one value without prop drilling, and it keeps `useUntagged` from
 * being the place every future consumer has to import.
 *
 * WHY THE DEFAULT IS `false`: 1251 comic pages in the live corpus (1200 under
 * `Downloads/HentaiChan/…` with `source_site` NULL, 51 joyreactor archives) are
 * only identifiable through the `comic_pages` table — they look like ordinary
 * files everywhere else. A tagfetch run over them spends source lookups on
 * pages that are governed by their archive, so they are out unless asked for.
 *
 * PERSISTENCE. One `localStorage` byte, the same idiom `useFileFilters` uses for
 * this SPA's other switches (`content_files_*`): key present and `'1'` = on, key
 * absent = off. Every touch is wrapped — a browser that refuses storage (private
 * mode, disabled storage) must leave the switch working for the session rather
 * than throwing during setup.
 *
 * STILL TO WIRE: `POST /api/auto_scan` (the auto screen's body). It is sent from
 * `composables/useAutoScan.ts`, which is outside this change's write scope, and
 * the backend has not published an `include_comics` field for that endpoint yet.
 * When both land, the auto screen sends `include_comics: useIncludeComics().value`
 * — no new state, no new storage key.
 */
import { ref } from 'vue'
import type { Ref } from 'vue'

/** Storage key — mirrors the `content_*` namespace of this SPA's other prefs. */
export const INCLUDE_COMICS_STORAGE_KEY = 'content_tagfetch_include_comics'

const ON = '1'

function readStored(): boolean {
  try {
    return localStorage.getItem(INCLUDE_COMICS_STORAGE_KEY) === ON
  } catch {
    // Storage unavailable (private mode / disabled): fall back to the default.
    return false
  }
}

function writeStored(on: boolean): void {
  try {
    if (on) localStorage.setItem(INCLUDE_COMICS_STORAGE_KEY, ON)
    else localStorage.removeItem(INCLUDE_COMICS_STORAGE_KEY)
  } catch {
    // A preference that cannot be saved is not an error worth surfacing.
  }
}

/**
 * Lazy, because reading `localStorage` at module evaluation time would run
 * before a test can stub it — and would freeze the value for every later mount.
 */
let includeComics: Ref<boolean> | null = null

/** The single read/write handle on the scope bit. */
export function useIncludeComics(): Ref<boolean> {
  if (includeComics === null) includeComics = ref<boolean>(readStored())
  return includeComics
}

/** Flip the scope bit and persist it. Reads through the same singleton. */
export function setIncludeComics(next: boolean): void {
  const state = useIncludeComics()
  if (state.value === next) return
  state.value = next
  writeStored(next)
}

/** Suite hook: module state outlives a wrapper, so tests must reset it. */
export function resetIncludeComicsForTests(): void {
  includeComics = null
}
