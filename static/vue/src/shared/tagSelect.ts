/**
 * ONE tag selection, every surface that can render a tag.
 *
 * ── WHAT THIS IS, AND WHAT IT IS NOT ────────────────────────────────────────
 * A tag is clickable in five places — the gallery's tile captions, the gallery's
 * tag panel, the shared lightbox's tag list, the content-search result cards and
 * content-mgmt's file / comic tag rows. The owner's rule (2026-11-09) is that a
 * click there is a CHOICE, not an action: «при нажатии на тег в галерее сделать
 * ПОИСК … не тупо right-click, а ВЫБОР: нажал на тег — снизу в лайтбоксе кнопка
 * "поиск", плюс тег выделяется … Можно выбрать несколько». So a click marks the
 * tag, and the SEARCH happens once, from one button, with every marked tag in it.
 *
 * That only works if the marks are the same marks everywhere: mark a tag on the
 * wall, open the photo, and the viewer has to already know. Hence one module and
 * one array — five renderers reading it, not five selections agreeing by luck.
 *
 * ── WHY MODULE STATE AND NOT A PINIA STORE ──────────────────────────────────
 * The same reason `shared/sfw/index.ts` gives, and it is stronger here. The
 * lightbox is mounted into a DETACHED app by `lightbox/mount.ts` and used to be
 * its own IIFE build step (`BUILD_STEP=lightbox`, deleted 2026-11-15); it has no
 * Pinia instance of its own either way. The gallery SPA and the
 * lightbox panel both render tags; a Pinia store would be readable by exactly one
 * of them. A module-level `ref` is the one shape every build can read.
 *
 * ── THE `window` MIRROR, AND WHY IT IS NOT REDUNDANT ────────────────────────
 * Two bundles on one page are two module instances: an IIFE and an SPA each get
 * their own copy of this file, so a plain module-level ref would be two
 * selections that never meet. The instance is therefore published on
 * `window.__mvTagSelection` and REUSED if it is already there — the same bridge
 * `lightbox/mount.ts` uses for `window.Lb`. Today no page loads both (a
 * mediavault page loads only `mediavault.js`, and content-mgmt mounts its own
 * lightbox inside its own bundle), so this is insurance rather than a load-bearing
 * path; it costs three lines and makes a second mount a no-op instead of a second
 * selection.
 *
 * ── NOTHING IS PERSISTED, AND THAT IS THE DECISION ──────────────────────────
 * The selection is a PREPARED SEARCH, not a preference. It is spent the moment
 * the search runs (`clearSelection` on navigation), and a reload that restored it
 * would put a highlighted chip on the wall with no button in sight. The gallery's
 * own FILTER is the persisted thing and it is a different object with a different
 * owner — `stores/useGallery.ts` `selectedTags`.
 *
 * Since 2026-11-10 those two are MIRRORED rather than merely adjacent (owner:
 * «ПРИ ВЫБОРЕ ТЕГОВ, ПОИСК ДОЛЖЕН ПО ЛОКАЛЬНОЙ ГАЛЕРЕЕ ДЕЛАТЬСЯ, А НЕ ЧЕРЕЗ
 * SEARCH»): `views/gallery/ui/use-gallery-tag-selection.ts` keeps them equal in
 * both directions while the wall is mounted, so marking a tag on a tile filters
 * the wall in place. The owners stay separate — the store still owns the filter
 * and its persistence, this module still owns the cross-build marks, and the
 * mirror is a view-local hook that goes away with the view. Do not collapse them
 * into one ref: the lightbox build has no store, and the store has no business
 * knowing about a prepared search.
 *
 * ── ORDER IS INSERTION ORDER, AND IT IS THE QUERY ───────────────────────────
 * `selectedTags` is ordered because the reader built it in that order and the
 * search string shows it back to them. It is also the exact text that goes into
 * `?q=`: space-separated, which is what `ContentSearch` already splits on.
 */

import { computed, readonly, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

/** The mutable state, so the `window` mirror can carry one shared copy. */
interface TagSelectionState {
  /** Insertion order. A `Set` would need a second array to keep the order anyway. */
  tags: Ref<readonly string[]>
  /** Bumped on every mutation; a cheap dependency for code that cannot track `tags`. */
  version: Ref<number>
}

const MIRROR_KEY = '__mvTagSelection'

function freshState(): TagSelectionState {
  return { tags: ref<readonly string[]>([]), version: ref(0) }
}

function sharedState(): TagSelectionState {
  const host = globalThis as unknown as Record<string, TagSelectionState | undefined>
  const existing = host[MIRROR_KEY]
  if (existing !== undefined && Array.isArray(existing.tags?.value)) return existing
  const created = freshState()
  try {
    host[MIRROR_KEY] = created
  } catch {
    // A frozen `globalThis` (some test sandboxes) simply keeps the local copy.
  }
  return created
}

const state = sharedState()

/** The raw list. Read-only to every consumer; mutate through the actions below. */
export const tagSelection: Readonly<Ref<readonly string[]>> = readonly(state.tags) as Readonly<
  Ref<readonly string[]>
>

/** Every selected tag, in the order the reader picked them. */
export const selectedTags: ComputedRef<readonly string[]> = computed(() => state.tags.value)

/** How many tags are selected — what the lightbox button prints. */
export const selectionCount: ComputedRef<number> = computed(() => state.tags.value.length)

/** Monotonic counter, bumped on every mutation. */
export const tagSelectionVersion: ComputedRef<number> = computed(() => state.version.value)

/**
 * The `?q=` payload: the selected tags, space-separated. Not URL-encoded — the
 * caller owns the encoding, because the caller owns the URL.
 */
export const selectionQuery: ComputedRef<string> = computed(() => state.tags.value.join(' '))

/** Membership test used by `aria-pressed` on every chip. */
export function isSelected(tag: string): boolean {
  return state.tags.value.includes(tag)
}

function bump(): void {
  state.version.value += 1
}

/** Add if absent, remove if present. The one action a chip click performs. */
export function toggleTag(tag: string): void {
  const trimmed = tag.trim()
  if (trimmed === '') return
  state.tags.value = state.tags.value.includes(trimmed)
    ? state.tags.value.filter((current) => current !== trimmed)
    : [...state.tags.value, trimmed]
  bump()
}

/** Add without toggling — for a caller that already knows the answer. */
export function selectTag(tag: string): void {
  const trimmed = tag.trim()
  if (trimmed === '' || state.tags.value.includes(trimmed)) return
  state.tags.value = [...state.tags.value, trimmed]
  bump()
}

/**
 * Replace the whole selection in ONE write — the mirror of a holder that owns the
 * same marks somewhere else (the gallery's own tag filter, which lives in the
 * store). {@link toggleTag} is the CLICK's action and must stay a toggle; this is
 * a SET, so a caller that is carrying state across cannot turn one mark into two
 * or one into zero by applying it twice.
 *
 * Blanks are dropped and duplicates collapse, keeping first-seen order: the
 * selection is also the `?q=` text, and a repeated tag in a query is noise.
 * A write that changes nothing does not bump the version, exactly like
 * {@link clearSelection}, so a two-way mirror cannot loop.
 */
export function setSelection(tags: readonly string[]): void {
  const next: string[] = []
  for (const tag of tags) {
    const trimmed = tag.trim()
    if (trimmed === '' || next.includes(trimmed)) continue
    next.push(trimmed)
  }
  const current = state.tags.value
  if (next.length === current.length && next.every((tag, index) => tag === current[index])) return
  state.tags.value = next
  bump()
}

/** Drop one tag, leaving the rest of the order alone. */
export function deselectTag(tag: string): void {
  if (!state.tags.value.includes(tag)) return
  state.tags.value = state.tags.value.filter((current) => current !== tag)
  bump()
}

/**
 * Forget every mark. Called when the prepared search runs, and by the lightbox's
 * «Сбросить». Idempotent: clearing an empty selection does not bump the version,
 * so a `watch` on it cannot loop.
 */
export function clearSelection(): void {
  if (state.tags.value.length === 0) return
  state.tags.value = []
  bump()
}

/**
 * ── THE SELECTION'S COPY, IN THE PAGE'S OWN LANGUAGE (2026-11-09) ───────────
 * The bar under the tag list is painted by `components/LightboxPanel.vue`,
 * which compiles into the LIGHTBOX IIFE — a build that registers no i18n instance
 * at all (`src/i18n/index.ts` is imported by the five SPAs, never by
 * `lightbox/mount.ts`). So `t()` is not available where these strings are
 * read, and the panel used to fall back to a hard-coded Russian literal: on an
 * English page the button said «Искать».
 *
 * `shared/sfw/index.ts`'s `sfwCopy()` had already solved exactly this problem for
 * the SFW plate, and this is the same mechanism, not a second one: read the page
 * language off `<html lang>` — the one signal both builds agree on, since the SPA
 * i18n initialises from it and the legacy shell renders it from the settings — and
 * keep it in a `ref` the header's `languageChanged` event updates, so a template
 * that calls {@link tagSelectCopy} re-labels without a reload.
 *
 * WHY HERE AND NOT A `shared/tagSelectCopy.ts`. The strings belong to this
 * control and nothing else reads them; a second file would be a second place to
 * forget when the bar grows another label. The module is already shared by both
 * builds, and it already owns the state these labels describe (the count is
 * `selectionCount`).
 *
 * ── THREE LABELS SINCE 2026-11-22: TWO ACTIONS AND ONE RESET ────────────────
 * The owner, verbatim: «Я бы не добавил Shift+click. Сделал бы две кнопки: поиск
 * по галерее и поиск по тегам, и кнопку снятия.» There used to be ONE «Искать»
 * button whose only destination was `/mediavault/search`, and the local wall was
 * filtered as a SIDE EFFECT of marking a chip. Now the two destinations are two
 * buttons and nothing happens silently:
 *   · {@link gallery} — filter the wall that is already behind the viewer
 *     (rendered only by a host that owns such a wall);
 *   · {@link sites} — the old job: `/mediavault/search?q=…`;
 *   · {@link reset} — forget the marks, stay in the viewer.
 */
export interface TagSelectCopy {
  /** «Поиск по галерее» — narrow the wall in place, then close the viewer. */
  readonly gallery: string
  /** «Поиск по сайтам» — leave for `/mediavault/search?q=…`. */
  readonly sites: string
  /** «Снять» — forget every mark without leaving the viewer. */
  readonly reset: string
}

export const TAG_SELECT_COPY: Readonly<Record<'ru' | 'en', TagSelectCopy>> = {
  ru: { gallery: 'Поиск по галерее', sites: 'Поиск по сайтам', reset: 'Снять' },
  en: { gallery: 'Search gallery', sites: 'Search sites', reset: 'Clear' },
}

/** The page language, as `<html lang>` spells it. Anything not `ru*` is `en`. */
function detectLang(): 'ru' | 'en' {
  try {
    return (document.documentElement.lang || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en'
  } catch {
    return 'en'
  }
}

/** Reactive, so a template calling {@link tagSelectCopy} tracks the language. */
const uiLang = ref<'ru' | 'en'>(detectLang())

if (typeof document !== 'undefined') {
  document.addEventListener('languageChanged', () => {
    uiLang.value = detectLang()
  })
}

/** The copy for the current page language. */
export function tagSelectCopy(): TagSelectCopy {
  return uiLang.value === 'ru' ? TAG_SELECT_COPY.ru : TAG_SELECT_COPY.en
}

/** Put the language back to the page's own. Test helper only. */
export function resetTagSelectCopyForTests(): void {
  uiLang.value = detectLang()
}
