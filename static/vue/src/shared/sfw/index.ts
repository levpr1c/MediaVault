/**
 * SFW mode — a purely CLIENT-SIDE display preference.
 *
 * Nothing here talks to the server. There is no `/api/settings` call, no
 * `settings.json` entry and no new dependency: the ENABLED flag is one
 * `localStorage` string, and the list of files the reader has opened is in
 * memory only.
 *
 * ── WHAT IS PERSISTED AND WHAT IS NOT ───────────────────────────────────────
 * Only the switch survives a reload. The REVEALED sets deliberately do not:
 * a mask you can permanently peel off once is not a mode, it is a one-time
 * click, and the next reload would hand the whole wall back. So a reload puts
 * every surface back under its plate — both sets — while the switch stays where
 * the reader left it. That asymmetry is the feature.
 *
 * ── TWO SURFACES, AND A REVEAL NEVER CROSSES THEM ───────────────────────────
 * THE RULE, and the whole of it: **revealing one surface never reveals the
 * other.** The state is two independent sets, keyed on the surface a component
 * is drawing:
 *
 *   · `'tile'` — an IN-PLACE surface. The gallery wall's picture, a
 *     content-mgmt card or scan result, a page in the comic reader. Revealing
 *     here means "let me see this one card where it stands", and it is the
 *     DEFAULT argument, because every caller that predates this split meant
 *     exactly that.
 *   · `'lightbox'` — the full-size viewer. Revealing here means "let me see
 *     this one file at full size".
 *
 * They used to share one set, and the owner found the consequence in use: press
 * «Show photo» on the wall, then click the same picture to open it, and the
 * lightbox was already unblurred — the tile's reveal had silently answered the
 * viewer's question too. That contradicts the interaction the wall now has
 * (clicking the PICTURE opens the viewer masked, clicking the PLATE reveals the
 * tile in place), so the two answers are two sets. Both reset on reload; a
 * caller that forgets the argument gets `'tile'`, never a cross-surface leak.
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
 * tile by (`data-path`) and the lightbox carries on `currentFile.path` — and by
 * the SURFACE it was drawn on (see above).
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

/** Where a masked copy is being drawn. See the surface rule in the header. */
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
 * Files the reader has explicitly revealed, PER SURFACE, in THIS session.
 * `reactive` (not plain `Set`s) so a `computed` over `isSfwMasked()`
 * re-evaluates when a path is added — Vue tracks `Set.prototype.has`.
 *
 * Two sets and not one: see the surface rule in the header. Collapsing them
 * again reintroduces the defect the owner reported (a tile reveal unblurring
 * the viewer).
 */
const revealed: Readonly<Record<SfwSurface, Set<string>>> = {
  tile: reactive(new Set<string>()),
  lightbox: reactive(new Set<string>()),
}

/** Turn the mask on or off and persist the choice. */
export function setSfwEnabled(on: boolean): void {
  sfwEnabled.value = on
  writeStoredSfw(on)
}

/** The switch's own click handler. */
export function toggleSfwEnabled(): void {
  setSfwEnabled(!sfwEnabled.value)
}

/** Has this exact file been revealed on this surface? */
export function isRevealed(path: string, surface: SfwSurface = 'tile'): boolean {
  return revealed[surface].has(path)
}

/**
 * Reveal one file on ONE surface. Empty paths are ignored — there would be
 * nothing to key on — and the surface defaults to `'tile'`, which is what every
 * in-place caller means.
 */
export function revealFile(path: string, surface: SfwSurface = 'tile'): void {
  if (path) revealed[surface].add(path)
}

/**
 * Drop one file's reveal on ONE surface — the mirror of {@link revealFile}, and
 * the reason a revealed item does not stay revealed after it leaves the wall
 * (see "A REVEAL LASTS AS LONG AS ITS ITEM IS IN VIEW" in the header).
 *
 * A no-op for a path that was never revealed, so a caller can hand it anything
 * that left the screen without asking first. It forgets ONLY the surface named:
 * the gallery wall calls it with `'tile'`, and a viewer's reveal is untouched by
 * a wall repack — the same rule that keeps the two sets apart.
 */
export function forgetReveal(path: string, surface: SfwSurface = 'tile'): void {
  if (path) revealed[surface].delete(path)
}

/**
 * Should this file's PHOTO be hidden right now — ON THIS SURFACE?
 *
 * `false` when the switch is off, `false` for a row with no path — a mask that
 * cannot be lifted is worse than no mask — and `false` for a TAG surface, which
 * is never masked anywhere (see "TAGS ARE NEVER MASKED" in the header). `false`
 * too when the caller knows the row's rating and it is anything but `explicit`:
 * `general`, `sensitive` and `questionable` are the art this mode exists to make
 * showable, so none of them gets a plate (see "A FILE THE COLLECTION RATES" in
 * the header). Everything else is masked until its own path lands in the set for
 * the surface being drawn.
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
  return !revealed[surface].has(path)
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
 *  "hide everything again" control. Pass a surface to clear only that one. */
export function resetRevealed(surface?: SfwSurface): void {
  if (surface === undefined) {
    revealed.tile.clear()
    revealed.lightbox.clear()
    return
  }
  revealed[surface].clear()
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
  uiLang.value = detectLang()
  try {
    localStorage.removeItem(SFW_STORAGE_KEY)
  } catch {
    /* nothing to clean up when storage is unavailable */
  }
}

