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
 * every file back under its plate while the switch stays where the reader left
 * it, and a flip of the switch starts a fresh reveal session too. That asymmetry
 * is the feature.
 *
 * ── ONE REVEAL STATE, DRAWN ON TWO SURFACES ─────────────────────────────────
 * THE RULE, and the whole of it: **a reveal belongs to the FILE, not to the
 * surface it was made on.** There is ONE set of revealed paths, and `'tile'` /
 * `'lightbox'` are two names for the same scope:
 *
 *   · `'tile'` — an IN-PLACE surface. The gallery wall's picture, a
 *     content-mgmt card or scan result, a page in the comic reader. It is the
 *     DEFAULT argument, because every caller that predates the surface split
 *     meant exactly that.
 *   · `'lightbox'` — the full-size viewer (desktop and the phone viewer alike;
 *     `LightboxMobile.vue` draws inside `Lightbox.vue`'s plate).
 *
 * 2026-11-29, owner, verbatim: «для моб версии sfw сделай синхрон состояния:
 * когда нажал на фотку, она показалась и она в лайтбоксе мобильном видна
 * нормас, и также наоборот, если в лайтбоксе раскрыл». He had revealed a tile,
 * opened it, and found the plate back; revealed inside the viewer, closed it,
 * and found the tile masked again. One file, one answer.
 *
 * THIS REVERSES the earlier decision that the two surfaces were independent
 * («revealing one surface never reveals the other»). That rule existed because
 * a revealed tile opened a viewer that was already uncovered, which was read as
 * a leak. It is not a leak: the reader uncovered THE FILE. The signatures keep
 * the surface argument so no call site changes meaning, but alongside `'tag'`
 * (see below) there are only two kinds of surface now — masked pictures and
 * unmasked labels — and both picture surfaces share one set.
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
 * tile by (`data-path`) and the lightbox carries on `currentFile.path`. That key
 * alone decides the answer; the surface is only the name of the place it is
 * drawn (see above).
 *
 * ── TAGS ARE NEVER MASKED, ON ANY SURFACE (owner, 2026-11-06 → 2026-11-10) ──
 * 2026-11-06, owner, verbatim: «хештеги можно показывать в gallery». The gallery
 * masks the PHOTOGRAPH — the picture and the video, on the tile and behind the
 * plate — and it leaves every label readable: the tile's own caption chips and
 * the sidebar's chips. The mask is not a content filter; a tag list is the
 * index of the collection, and hiding it made the wall uncrossable in the mode
 * that is supposed to make it safe to look at.
 *
 * 2026-11-10 that answer was extended to EVERY surface, after the owner found
 * the lightbox sideways: «теги НЕ НАДО БЛЮРИТЬ В ЛАЙТБОКСЕ И НА КАРТОЧКАХ,
 * только фото при вкл sfw мод». He could not read his own tag sidebar — the
 * chips were frosted and he had to retype a tag into a search box to find out
 * what it said. So the rule is now one sentence, and it holds everywhere:
 *
 *   the mask is drawn on the PIXELS of a photograph or a video, and on nothing
 *   else. Every tag, category label, filename, count and button stays legible
 *   and interactive while the mode is on.
 *
 * That is why {@link isSfwMasked} answers `false` for a tag surface (see
 * `SfwMaskTarget`): a caller that asks about a label gets a documented "no",
 * not a mask. The lightbox's chip blur was a CSS rule keyed on the ROOT
 * attribute (`[data-sfw-mask='true'] .tag-chip`), so it hit every chip in the
 * panel without any component asking for it; it is gone, and
 * `__tests__/SfwMode.test.ts` asserts its ABSENCE rather than its presence.
 *
 * Do NOT re-add a chip rule from the older comments that said "tags are blurred
 * with `filter` (metrics intact)". Those rules were removed on purpose — here,
 * in `GallerySidebar.css`, in the lightbox and in the gallery's sheets.
 *
 * ── A REVEAL LASTS AS LONG AS ITS ITEM IS IN VIEW ──────────────────────────
 * The set is not a session-wide allow-list. `forgetReveal()` exists for the other
 * half of the contract: a reveal belongs to the item the reader is looking at, so
 * it is dropped the moment that item leaves the wall — paged away, filtered out,
 * or replaced in its slot by another file (owner, 2026-11-06: «если материал
 * скрылся… то фото должно заного заблюрится»). Without it the set only ever grew,
 * and a file the reader had uncovered once came back uncovered every time for the
 * rest of the session. The gallery's wall forgets by DIFFING the paths it renders;
 * a re-flow that moves the SAME file to another slot does not forget it, because
 * that is still the same item in view.
 *
 * AND THE WALL MAY NOT UNDO A VIEWER'S REVEAL WHILE THE VIEWER IS OPEN. With one
 * set instead of two, a tile that leaves the wall would otherwise delete the
 * reveal of the file the reader is looking at full-size — the exact regression
 * collapsing the sets can cause. So `forgetReveal(..., 'tile')` is a NO-OP for
 * the path the lightbox currently holds ({@link holdViewerReveal}), and the
 * forgetting is replayed by {@link releaseViewerReveal} when the viewer moves to
 * another file or closes: the conceal was requested, it is only deferred until
 * the item is no longer in view. That is why the gallery call site did not need
 * a new argument — it keeps saying "this tile is gone", and the module knows
 * whether the file is still on screen somewhere.
 *
 * Neither the set nor the forgetting is persisted: a reload still clears both.
 *
 * ── A FILE THE COLLECTION RATES IS PLATED ONLY WHEN IT SAYS `explicit` ──────
 * (2026-11-09, retuned 2026-11-10.) `files.content_rating` used to be written by
 * nobody. A background job now fills it (`src/app/tasks/sfw_classify.py`,
 * taxonomy `general | sensitive | questionable | explicit`, `RATING_CLASSES`
 * there), and `GET /api/gallery` ships it per row as `rating`
 * (`media_gallery.py:223`, `schemas.py:21`; `None` means "not classified yet").
 * So the mode stops having to guess.
 *
 * THE RULE: **`explicit` is plated, and so is a row with no usable rating.
 * Everything else is not.** The owner's words for the first version of this
 * block, «SFW должен показывать SFW картинки БЕЗ ПРЕДУПРЕЖДЕНИЯ», landed on
 * `general` alone; the live wall then told him what that meant: «откровенно sfw
 * арты имеют блюр», with a screenshot of a fully clothed character behind a
 * plate. `sensitive` and `questionable` ARE the "sfw art" he was looking at, so
 * they are unplated. Measured on the live DB the day this changed
 * (`sqlite3 -readonly`, 2981 rows): `explicit` 1506 · `questionable` 809 ·
 * `sensitive` 488 · `general` 84 · no rating 94. Under this rule 1381 rows are
 * drawn plain and 1600 keep the plate.
 *
 * WHY THE LINE SITS AT `explicit`. The taxonomy's own description of
 * `questionable` is "suggestive, posted on a public board", and that is the art
 * the mode is FOR: a screen somebody else can see, showing pictures the
 * collection already admits to. A fourth band would mean a mode that hides
 * three quarters of the wall and is therefore switched off. `explicit` is the
 * one bucket that claims more than a public board would show, and it is the one
 * that stays behind the plate.
 *
 * WHY AN ABSENT OR UNKNOWN RATING PLATES. Same principle as `shared/perms.ts`
 * failing closed: a privacy switch that guesses is worse than one that masks one
 * already-safe picture too many. `None` (unclassified — 94 rows above), `''`,
 * and any string outside the taxonomy all reach the plate. And because the
 * argument is optional, every caller that has no rating in its payload keeps
 * its current behaviour without changing a line — that is deliberate, not an
 * oversight: those surfaces (content-mgmt cards, `/api/samples`, admin
 * `recent_activity`, remote search posts) have no rating to pass, and inventing
 * one is forbidden.
 *
 * A REVEAL STILL WINS, and the switch is still the outer gate: with the mode OFF
 * nothing is plated whatever the rating says, and with it ON a revealed path is
 * unplated whether its rating is missing or not.
 */
import { reactive, ref, type Ref } from 'vue'

/**
 * Where a masked copy is being drawn. Both names select the SAME reveal scope —
 * a reveal made on either one unmasks the file on both; see the header. The
 * argument survives so existing call sites keep compiling and reading as
 * before, not because the surfaces answer differently.
 */
export type SfwSurface = 'tile' | 'lightbox'

/**
 * A surface that is a LABEL rather than a picture — a tag, a category name, a
 * filename. `isSfwMasked` answers `false` for it, always, on every surface: the
 * mask exists to hide a photograph, and a tag list is the index that makes the
 * mode usable at all (see "TAGS ARE NEVER MASKED" in the header).
 *
 * It is a member of the ACCEPTED argument rather than a fourth reveal set
 * because a tag can never be revealed: there is nothing about it to uncover.
 * Keeping it in the signature means a caller may ask the question and get a
 * documented answer instead of teaching each one to remember the rule.
 */
export type SfwTagSurface = 'tag'

/** Everything {@link isSfwMasked} accepts as a surface. */
export type SfwMaskTarget = SfwSurface | SfwTagSurface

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
 * Files the reader has explicitly revealed, in THIS session. ONE set for the
 * tile and the viewer: a reveal is a property of the FILE (see "ONE REVEAL
 * STATE" in the header; the reversal is dated there).
 *
 * `reactive` (not a plain `Set`) so a `computed` over `isSfwMasked()`
 * re-evaluates when a path is added or removed — Vue instruments
 * `Set.prototype.has`, which is what every consumer ultimately calls.
 */
const revealed: Set<string> = reactive(new Set<string>())

/**
 * The path the full-size viewer is showing right now, or `null`. Not a reveal —
 * a HOLD, so the wall's item-lifecycle forgetting cannot delete a reveal the
 * reader made while looking at that file in the viewer (see "A REVEAL LASTS AS
 * LONG AS ITS ITEM IS IN VIEW" in the header). Kept by `Lightbox.vue`.
 */
const viewerHeld = ref<string | null>(null)

/**
 * Conceals that the wall asked for while the viewer held the path. Replayed by
 * {@link holdViewerReveal} when the hold moves or is released, so deferring a
 * forget never turns into forgetting it forever.
 */
const deferredConceal: Set<string> = reactive(new Set<string>())

/** Turn the mask on or off and persist the choice. */
export function setSfwEnabled(on: boolean): void {
  // A flip of the switch starts a fresh reveal session: the switch is the outer
  // gate that decides whether the plate exists at all, not a way to bank an
  // uncover across it. Off and on again re-masks everything (pinned by
  // `__tests__/SfwMode.test.ts`). Setting the value it already has is not a
  // flip, so a component that re-asserts the current mode wipes nothing.
  if (on !== sfwEnabled.value) resetRevealed()
  sfwEnabled.value = on
  writeStoredSfw(on)
}

/** The switch's own click handler. */
export function toggleSfwEnabled(): void {
  setSfwEnabled(!sfwEnabled.value)
}

/** Has this exact file been revealed? Both picture surfaces share the answer;
 *  the surface argument is accepted for call-site compatibility and ignored. */
export function isRevealed(path: string, _surface: SfwSurface = 'tile'): boolean {
  return revealed.has(path)
}

/**
 * Reveal one file. Empty paths are ignored — there would be nothing to key on —
 * and the reveal is visible on BOTH picture surfaces whatever the argument says.
 */
export function revealFile(path: string, _surface: SfwSurface = 'tile'): void {
  if (path) revealed.add(path)
}

/**
 * Drop one file's reveal — the mirror of {@link revealFile}, and the reason a
 * revealed item does not stay revealed after it leaves the wall (see "A REVEAL
 * LASTS AS LONG AS ITS ITEM IS IN VIEW" in the header).
 *
 * A no-op for a path that was never revealed, so a caller can hand it anything
 * that left the screen without asking first.
 *
 * THE ONE PLACE THE SINGLE SET NEEDS A GUARD: the gallery wall calls this with
 * `'tile'` whenever a tile leaves the wall, and the reader may be looking at
 * that very file in the viewer. So a `'tile'` forget for the held path is
 * RECORDED, not applied — {@link releaseViewerReveal} replays it once the file
 * is no longer held. A `'lightbox'` forget is a hard delete: it means "this file
 * is no longer in the viewer", which is the end of the reason to hold it.
 */
export function forgetReveal(path: string, surface: SfwSurface = 'tile'): void {
  if (!path) return
  if (surface === 'tile' && viewerHeld.value === path) {
    deferredConceal.add(path)
    return
  }
  deferredConceal.delete(path)
  revealed.delete(path)
}

/**
 * Tell the module which file the viewer is showing (or `null` when it closes).
 * Called by `Lightbox.vue` on every current-file change and on unmount.
 *
 * Moving the hold onto another path releases the previous one, replaying a
 * conceal the wall asked for in the meantime: the file that scrolled away under
 * an open viewer is masked again as soon as it stops being in view.
 */
export function holdViewerReveal(path: string | null | undefined): void {
  const next = typeof path === 'string' && path.length > 0 ? path : null
  if (next === viewerHeld.value) return
  const previous = viewerHeld.value
  if (previous !== null && deferredConceal.delete(previous)) revealed.delete(previous)
  viewerHeld.value = next
}

/** The viewer closed: release the hold and replay any deferred conceal. */
export function releaseViewerReveal(): void {
  holdViewerReveal(null)
}

/**
 * Should this file's PHOTO be hidden right now?
 *
 * `false` when the switch is off, `false` for a row with no path — a mask that
 * cannot be lifted is worse than no mask — and `false` for a TAG surface, which
 * is never masked anywhere (see "TAGS ARE NEVER MASKED" in the header). `false`
 * too when the caller knows the row's rating and it is anything but `explicit`:
 * `general`, `sensitive` and `questionable` are the art this mode exists to make
 * showable, so none of them gets a plate (see "A FILE THE COLLECTION RATES" in
 * the header). Everything else is masked until its own path lands in the shared
 * reveal set.
 *
 * `surface` no longer changes the answer for a picture: `'tile'` and
 * `'lightbox'` read the same set; only `'tag'` is special.
 *
 * `rating` is `files.content_rating` as a payload spells it — `'general' |
 * 'sensitive' | 'questionable' | 'explicit'` or `null` — and it is OPTIONAL on
 * purpose. A caller whose payload has no rating omits it and keeps the old
 * behaviour; a caller that passes garbage, `null` or `undefined` gets the mask.
 * A string is accepted rather than the union so an unexpected label can never be
 * a type error at the call site: it falls through to `false` from
 * {@link isSfwPlainRating}, i.e. to the plate.
 */
export function isSfwMasked(
  path: string | null | undefined,
  surface: SfwMaskTarget = 'tile',
  rating?: string | null,
): boolean {
  if (!sfwEnabled.value) return false
  if (typeof path !== 'string' || path.length === 0) return false
  if (surface === 'tag') return false
  if (isSfwPlainRating(rating)) return false
  return !revealed.has(path)
}

/**
 * `files.content_rating` values, verbatim from the classifier that writes them
 * (`src/app/services/sfw_classify.py`'s `RATING_CLASSES`). Exported as a TYPE,
 * not a runtime list: nothing here needs to own the taxonomy, and a fifth value
 * added on the backend must be a compile error nowhere and a plate here — see
 * {@link isSfwPlainRating}.
 */
export type SfwRating = 'general' | 'sensitive' | 'questionable' | 'explicit'

/**
 * The ratings drawn WITHOUT a plate. Everything else — `explicit`,
 * `questionable`, and any value we do not recognise — is plated.
 *
 * ── THIS LIST CHANGED ON 2026-11-10, AFTER THE OWNER LOOKED AT THE WALL ─────
 * It used to be `['general', 'sensitive', 'questionable']`, on the theory that
 * the middle two bands were "sfw art". Measured on his live gallery with the mode
 * ON: 30 visible tiles, 13 plated — and all 13 were `explicit`, while the other
 * 17 (`questionable` 15, `sensitive` 2) were fully drawn. His word for what he
 * saw: «ПОРНО арты видно, хотя врублен sfw мод».
 *
 * The band that made him file the ORIGINAL complaint (a clothed character in a
 * tank top) is `sensitive`, and it is the one band that still stays visible.
 * `questionable` is the classifier's "explicit but not provably an act" verdict —
 * on a drawn corpus it is mostly nudity, so it belongs under the plate. That is a
 * judgement about his corpus, not about the taxonomy: the numbers are
 * general 84 · sensitive 488 · questionable 809 · explicit 1507 · unrated 3, and
 * `sensitive` is the smallest band of the three.
 *
 * Tighten or widen by editing THIS list and nothing else.
 */
const SFW_PLAIN_RATINGS: readonly string[] = ['general', 'sensitive']

/**
 * Is this rating drawn WITHOUT a plate? `true` for exactly the members of
 * {@link SFW_PLAIN_RATINGS}; `false` for `explicit`, and `false` for a missing,
 * empty, unknown or non-string value — the mask fails CLOSED, the same way the
 * permission mirror does. An unknown label is NOT read as "probably fine".
 */
function isSfwPlainRating(rating: string | null | undefined): boolean {
  if (typeof rating !== 'string') return false
  return SFW_PLAIN_RATINGS.includes(rating.trim().toLowerCase())
}

/** Forget every reveal — the reload path, exposed for tests and for a future
 *  "hide everything again" control. There is one scope now, so the `surface`
 *  argument is accepted for compatibility and clears the whole set. */
export function resetRevealed(_surface?: SfwSurface): void {
  revealed.clear()
  deferredConceal.clear()
}

/**
 * The plate's copy, in the page's own language.
 *
 * ── ONE LABEL, AND IT IS THE BUTTON (owner, 2026-11-10) ─────────────────────
 * There used to be two strings here: the hint printed on the plate and an «ОК»
 * confirm button under it. The owner looked at that pair and said «просто сделай
 * кнопку show foto, убери OK везде в подобных кнопках и местах». So the plate
 * now has ONE control, and this is its text: the action names itself, and there
 * is no second, generic press that means the same thing.
 *
 * The passive stamp (the gallery wall's reveal caption) uses the same string as
 * a label, because there the CALLER's button is the control and this plate is
 * only its accessible name.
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
  /** The action's own name — the plate's only control, or the stamp's caption. */
  readonly label: string
}

export const SFW_COPY: Readonly<Record<'ru' | 'en', SfwCopy>> = {
  ru: { label: 'Показать фото' },
  en: { label: 'Show photo' },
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
  resetRevealed()
  viewerHeld.value = null
  uiLang.value = detectLang()
  try {
    localStorage.removeItem(SFW_STORAGE_KEY)
  } catch {
    /* nothing to clean up when storage is unavailable */
  }
}

