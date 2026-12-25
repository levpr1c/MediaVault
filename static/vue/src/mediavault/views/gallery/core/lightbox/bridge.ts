/**
 * LightboxBridge — the swappable "show this media full-screen" contract.
 *
 * ── WHY THIS IS AN ADAPTER AND NOT A COPY ────────────────────────────────────
 * The mockup shipped `core/lightbox/bridge.ts` as a pure `inject()` lookup over
 * a `createDemoLightbox()` factory, plus a demo overlay and a demo lightbox
 * state module. NONE of that is ported, and the mockup's own header says why:
 * "Swapping the real lightbox in later means writing a DIFFERENT factory that
 * satisfies this interface, not editing this one." This IS that different
 * implementation.
 *
 * MediaVault's lightbox is not a component the gallery owns — it is a singleton
 * mounted once for the whole SPA (`src/lightbox/mount.ts:91`, raised at
 * `mediavault/mediavault.ts:11`) and reached through `window.Lb`. It supports
 * images AND video (`Lightbox.vue:934-951`), zoom, slideshow, fullscreen, tag
 * editing and download. It is the one that must survive, so this adapter is a
 * thin translation layer and owns no state, no overlay and no DOM.
 *
 * ── THE THREE DIVERGENCES FROM THE MOCKUP'S SIGNATURE ────────────────────────
 * 1. `open(items, index)` keeps the mockup's argument order — the typed
 *    `GalleryFile[]` first, the index second. Internally it forwards to the
 *    singleton's own `open(index, data, opts)`, which is index-first; that
 *    inversion is the whole reason this file exists.
 * 2. `close()` delegates to `window.Lb.close()`. The mockup's reference comment
 *    claimed the reference exports no `close`; `mount.ts:132` assigns
 *    `{ open, close }`, so it does.
 * 3. `useLightboxBridge()` does NOT throw when nothing was provided. The
 *    mockup's version throws, on the reasoning that a silent no-op would look
 *    like a lightbox that merely refuses to open. That reasoning assumes the
 *    bridge is APP-supplied; here the default resolution is the singleton,
 *    which `mediavault.ts` mounts unconditionally before `app.mount('#app')`.
 *    Throwing on a missing `app.provide` would therefore take down the whole
 *    gallery on a path that has no missing-provider failure mode to catch.
 *    `LIGHTBOX_KEY` is still exported and still honoured, so a test or a future
 *    entry point CAN override the singleton — it is a seam, not a requirement.
 *
 * ── EVERY OPTION IS THE REAL BRIDGE'S, VERBATIM ───────────────────────────────
 * Delegation goes through `openGalleryLightbox` in
 * `components/gallery/useLightboxBridge.ts:287-306` rather than re-deriving the
 * `window.Lb.open` call, so `prefix: 'gv'`, `tagPanel: true`, `mediaUrlFn`,
 * `nameFn`, `getCatListFn`, `getTagCategoryNameFn`, `onSearchByTag` and the
 * category-cache warm-up all stay in ONE place. Tag editing in particular must
 * keep working, so `onSaveTags` (POST `/api/save_file`) is passed whenever the
 * session may use it — the front-gate reads `data-role` / `data-permissions` off
 * `#app` through `shared/perms.ts` and fails CLOSED (no shell payload → no control).
 *
 * PERMISSION ALIGNED WITH THE SERVER (recon P4): `/api/save_file` is guarded by
 * `_admin_required` (`src/app/routes/tagfetch.py:237` → `auth.py:175`), i.e. role in
 * ('admin', 'god') — NOT by the `tag` permission. Gating the affordance on `tag` showed
 * the tag editor to moderators and then 403'd them on save. `admin` is the client-side
 * mirror of that check; the endpoint stays the authority.
 */

import { inject, type InjectionKey } from 'vue'

import { useGalleryStore } from '@/mediavault/stores/useGallery'
import { can, readShellPerms } from '@/shared/perms'
import { clearSelection, setSelection, tagSelection } from '@/shared/tagSelect'
import { openGalleryLightbox } from '@/mediavault/components/gallery/useLightboxBridge'

import type { GalleryFile } from '../types'

export interface LightboxBridge {
  /** Replace the lightbox contents with `items`, showing `items[index]`. */
  open(items: GalleryFile[], index: number): void
  /** Dismiss the lightbox and clear whatever `open` stored. */
  close(): void
}

/**
 * The override seam. `Symbol`, so two apps on one page cannot collide, and the
 * same name the mockup exported so a ported component reading
 * `LIGHTBOX_KEY` needs no edit.
 */
export const LIGHTBOX_KEY: InjectionKey<LightboxBridge> = Symbol('lightbox-bridge')

/**
 * The front-gate for the tag-edit affordance — `admin`, mirroring the endpoint.
 *
 * `/api/save_file` requires role in ('admin', 'god'); the `tag` permission is a
 * different thing and does not open it. Unknown shell data now means NO (fail-closed),
 * where it used to mean yes. Never cached — the shell re-renders `#app`'s data
 * attributes per request and a stale answer would leave the editor visible to a session
 * that lost the role.
 */
function canEditTags(): boolean {
  return can(readShellPerms(), 'admin')
}

/**
 * The default bridge: the SPA-wide singleton, translated.
 *
 * Built lazily and memoised per module so a tile that re-reads the bridge on
 * every render does not allocate a fresh closure each time, and so `open` keeps
 * a stable identity for any consumer that stores it.
 */
let singleton: LightboxBridge | null = null

function singletonBridge(): LightboxBridge {
  if (singleton !== null) return singleton
  singleton = {
    open(items: GalleryFile[], index: number): void {
      // An out-of-range index is the caller's bug, not a crash: a stale click on
      // a tile whose page already changed. The real bridge resolves the index by
      // `path` and falls back to 0, so a bad index degrades to "first item".
      const item = items[index]
      if (item === undefined) return
      const store = useGalleryStore()
      openGalleryLightbox([...items], item, {
        canTag: canEditTags(),
        // The lightbox's "search by tag" is the gallery's own query box — the
        // same sink the toolbar writes to, so both routes land in one place.
        onSearchByTag: (tag: string) => {
          store.setQuery(tag)
        },
        /**
         * «Поиск по галерее» — the LOCAL destination, and the ONLY thing that
         * narrows the wall from the viewer (2026-11-22). Marking a chip in the
         * tag panel is a mark and nothing else; this callback is what spends the
         * marks, and closing the viewer is part of the act: the reader pressed a
         * button about the wall, so the wall has to become visible.
         *
         * The marks are NOT cleared — they are the filter now, and the wall's
         * token field reads the same list.
         */
        onSearchInGallery: () => {
          store.setTags(tagSelection.value)
          window.Lb?.close()
        },
        /**
         * The gallery's active tag filter is NOT the lightbox's prepared-search
         * marks. The owner's rule (2026-12-26): «когда у меня в поиске галереи
         * выделен тег, он не должен в Lightbox выделяться». So opening the
         * viewer starts with no tagged chips, and closing it puts the wall's
         * own filter marks back so the sidebar/tokens still read the active
         * filter. Opening before clearing matters: `__lbState.isOpen` is already
         * true, so the selection→store mirror declines the transient empty list.
         */
        onClose: () => {
          setSelection(store.selectedTags)
        },
      })
      clearSelection()
    },
    close(): void {
      window.Lb?.close()
    },
  }
  return singleton
}

/**
 * Read the injected bridge, falling back to the `window.Lb` singleton.
 *
 * Called from `setup()` by every tile, so it must be cheap and must never
 * throw: a tile that cannot resolve a bridge still has to mount, otherwise one
 * unprovided root takes the entire wall down rather than one tile.
 */
export function useLightboxBridge(): LightboxBridge {
  return inject(LIGHTBOX_KEY, null) ?? singletonBridge()
}