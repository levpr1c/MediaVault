/**
 * SFW mode — a purely CLIENT-SIDE display preference.
 *
 * Nothing here talks to the server. There is no `/api/settings` call, no
 * `settings.json` entry and no new dependency: the ENABLED flag is one
 * `localStorage` string, and the list of files the reader has opened is in
 * memory only.
 *
 * ── WHAT IS PERSISTED AND WHAT IS NOT ───────────────────────────────────────
 * Only the switch survives a reload. The REVEALED set deliberately does not:
 * a mask you can permanently peel off once is not a mode, it is a one-time
 * click, and the next reload would hand the whole wall back. So a reload puts
 * every tile back under the plate, while the switch stays where the reader left
 * it. That asymmetry is the feature.
 *
 * ── A MISSING OR GARBAGE VALUE IS OFF ───────────────────────────────────────
 * `readStoredSfw` returns `true` for exactly one stored byte, `'1'`. `'0'`,
 * `'true'`, `'yes'`, `'{"v":1}'` and an absent key are all OFF, because a
 * privacy switch that guesses is worse than one that defaults to the visible
 * state the reader already expects. Every `localStorage` touch is inside a
 * `try`/`catch`: private mode and storage-disabled browsers throw on ACCESS,
 * not just on write — the same guard `core/store/prefs.ts` and
 * `components/gallery/density.ts` already use.
 *
 * ── WHY MODULE STATE AND NOT PINIA ──────────────────────────────────────────
 * This module is imported by the gallery SPA *and* by the lightbox build, which
 * has no Pinia and is mounted from legacy pages. A module-level `ref` is the one
 * shape both can read, and it keeps the mask reactive in every build without
 * teaching any of them about a store. Pages that load the lightbox IIFE get the
 * stored switch at import time, which is exactly the value the gallery wrote.
 *
 * The reveal is keyed by `file.path` — the same identity the gallery resolves a
 * tile by (`data-path`) and the lightbox carries on `currentFile.path`.
 */
import { reactive, ref, type Ref } from 'vue'

/** Legacy-parity key style (`mediavault_thumb_size`, `mv-mockup-settings`). */
export const SFW_STORAGE_KEY = 'mediavault_sfw_mode'

/** The one byte that means ON. Anything else means OFF. */
const SFW_ON = '1'

/** Read the persisted switch. A missing, corrupt or unreadable value is `false`. */
export function readStoredSfw(): boolean {
  try {
    return localStorage.getItem(SFW_STORAGE_KEY) === SFW_ON
  } catch {
    return false
  }
}

/** Persist the switch. Storage failures leave the mode working for this session. */
export function writeStoredSfw(on: boolean): void {
  try {
    if (on) localStorage.setItem(SFW_STORAGE_KEY, SFW_ON)
    else localStorage.removeItem(SFW_STORAGE_KEY)
  } catch {
    /* private mode / quota — the mode still applies live */
  }
}

/**
 * The live switch. Shared by every component that imports this module, and
 * initialised from storage exactly once, at import time.
 */
export const sfwEnabled: Ref<boolean> = ref(readStoredSfw())

/**
 * Files the reader has explicitly revealed in THIS session. `reactive` (not a
 * plain `Set`) so a `computed` over `isSfwMasked()` re-evaluates when a path is
 * added — Vue tracks `Set.prototype.has`.
 */
const revealed = reactive(new Set<string>())

/** Turn the mask on or off and persist the choice. */
export function setSfwEnabled(on: boolean): void {
  sfwEnabled.value = on
  writeStoredSfw(on)
}

/** The switch's own click handler. */
export function toggleSfwEnabled(): void {
  setSfwEnabled(!sfwEnabled.value)
}

/** Has this exact file been revealed this session? */
export function isRevealed(path: string): boolean {
  return revealed.has(path)
}

/** Reveal one file. Empty paths are ignored — there would be nothing to key on. */
export function revealFile(path: string): void {
  if (path) revealed.add(path)
}

/**
 * Should this file's preview and tags be hidden right now?
 *
 * `false` when the switch is off, and `false` for a row with no path — a mask
 * that cannot be lifted is worse than no mask. Everything else is masked until
 * its own path lands in {@link revealed}.
 */
export function isSfwMasked(path: string | null | undefined): boolean {
  if (!sfwEnabled.value) return false
  if (typeof path !== 'string' || path.length === 0) return false
  return !revealed.has(path)
}

/** Forget every reveal — the reload path, exposed for tests and for a future
 *  "hide everything again" control. */
export function resetRevealed(): void {
  revealed.clear()
}

/**
 * The plate's copy, in the page's own language.
 *
 * ── WHY NOT i18n ────────────────────────────────────────────────────────────
 * `SfwPlate.vue` is compiled into the lightbox IIFE, which registers no i18n
 * instance at all. Reading `<html lang>` is the one signal both builds already
 * agree on: the SPA's i18n initialises from it (`src/i18n/index.ts`) and the
 * legacy shell renders it from the settings. `uiLang` is a `ref` kept in sync by
 * the same `languageChanged` event the header dispatches, so a template that
 * calls {@link sfwCopy} tracks it and the plate re-labels without a reload.
 */
export interface SfwCopy {
  /** The hint printed on the plate. */
  readonly label: string
  /** The confirm button's text. */
  readonly ok: string
}

export const SFW_COPY: Readonly<Record<'ru' | 'en', SfwCopy>> = {
  ru: { label: 'Показать фото', ok: 'ОК' },
  en: { label: 'Show photo', ok: 'OK' },
}

/** The page language, as `<html lang>` spells it. Anything not `ru*` is `en`. */
function detectLang(): 'ru' | 'en' {
  try {
    return (document.documentElement.lang || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en'
  } catch {
    return 'en'
  }
}

/**
 * Reactive so a template that calls `sfwCopy()` re-renders when the header's
 * language toggle runs `AppHeader.vue`'s `languageChanged` event — the gallery
 * tile does not otherwise read the i18n locale, so without this a plate would
 * keep the old language until the next navigation.
 */
const uiLang = ref<'ru' | 'en'>(detectLang())

if (typeof document !== 'undefined') {
  document.addEventListener('languageChanged', () => {
    uiLang.value = detectLang()
  })
}

/** The copy for the current page language. */
export function sfwCopy(): SfwCopy {
  return uiLang.value === 'ru' ? SFW_COPY.ru : SFW_COPY.en
}

/** Put the module back to its import-time shape. Test helper only. */
export function resetSfwForTests(): void {
  sfwEnabled.value = false
  revealed.clear()
  uiLang.value = detectLang()
  try {
    localStorage.removeItem(SFW_STORAGE_KEY)
  } catch {
    /* nothing to clean up when storage is unavailable */
  }
}

