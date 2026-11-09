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
 * lightbox is its own build step (`BUILD_STEP=lightbox`, an IIFE) mounted from
 * legacy pages, and no Pinia instance exists in it. The gallery SPA and the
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
 * owner — `stores/useGallery.ts` `selectedTags` — which is why a tile chip may
 * mark a tag without filtering the wall out from under the reader. Do not
 * collapse the two.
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
