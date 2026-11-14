<script setup lang="ts">
/**
 * The tag picker — the wall's only way in.
 *
 * ── WHAT IT OFFERS, AND WHY THOSE TAGS ─────────────────────────────────────
 * Three groups — artist, copyright, character — read from `/api/categories`
 * `members`, i.e. the LOCAL vocabulary. That is the point: a tag with no dated
 * local file contributes NOTHING to the wall (the server removes it from the
 * request and reports `boundary.source === 'none'`), so offering a typeahead over
 * everything the sources know would hand the reader eight tags that all render as
 * silence.
 *
 * ── MULTI-SELECT, AND THE CAP IS SAID OUT LOUD ────────────────────────────
 * A press ADDS; the `×` on the selection row removes. The server caps a wall at
 * eight tags (`MAX_WALL_TAGS`), so the ninth press is refused HERE with a sentence
 * — sending it would come back 400 `too_many_tags`, and a rejected request cannot
 * say which press caused it.
 *
 * ── WHY THE PANEL IS BOUNDED ──────────────────────────────────────────────
 * `artist` is small, `copyright` is not: a live install has thousands of tags in
 * these families. So a group draws its first `VISIBLE_PER_GROUP` rows and offers
 * «ещё», and a search narrows the list before that cap applies. The DOM stays a
 * panel, not the library.
 *
 * ── THE STAR WRITES THE SAVED LIST, THE TAG WRITES THE WALL ────────────────
 * Two different gestures: pressing a tag selects it for THIS wall (no request);
 * pressing the star saves it as a favourite (`POST /api/new/feeds {tag, kind,
 * action}`), which is what the strip above the wall draws. The second is a WRITE
 * and can fail — it says so in place and leaves the selection untouched.
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhMagnifyingGlass, PhStar, PhX } from '@phosphor-icons/vue'

import ModalShell from '../../../../shared/modal/ModalShell.vue'
import { useModalMotion } from '../../../../shared/modal/useModalMotion'
import type { CategoriesStatus } from '../use-categories'
import type { CategoryGroup } from '../types'

const props = defineProps<{
  groups: CategoryGroup[]
  status: CategoriesStatus
  selected: readonly string[]
  /** At the server's cap — the next press needs a sentence, not a request. */
  full: boolean
  /**
   * Tags saved as PINNED favourites — the star's pressed state.
   *
   * Not «every row `/api/new/feeds` returns»: that list also carries a computed row
   * per artist with local files, and `remove` on such a row is a 404 `not_pinned`
   * — a star that cannot be turned off is a trap. A pin is a real row.
   */
  pinned: readonly string[]
  /** A favourite write is in flight. */
  busy: boolean
  /** The parent's write failed; the sentence is shown here, not on the wall. */
  failure?: string | null
}>()

const emit = defineEmits<{
  close: []
  add: [tag: string]
  remove: [tag: string]
  favourite: [tag: string, kind: string]
}>()

const { t } = useI18n()
const modalMotion = useModalMotion()

/** Rows drawn per group before its own «ещё». */
const VISIBLE_PER_GROUP = 30
/** How many a press of «ещё» adds. */
const GROUP_PAGE = 90

const query = ref('')
const shown = ref<Record<string, number>>({})

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, ' ')
}

function matches(tag: string): boolean {
  const needle = normalise(query.value)
  if (needle === '') return true
  return normalise(tag).includes(needle)
}

/** The groups with their matches, empty ones dropped — a heading with nothing is noise. */
const visibleGroups = computed(() =>
  props.groups
    .map((group) => ({ ...group, matches: group.members.filter(matches) }))
    .filter((group) => group.matches.length > 0),
)

function shownFor(name: string): number {
  return shown.value[name] ?? VISIBLE_PER_GROUP
}

function rowsFor(group: CategoryGroup & { matches: string[] }): string[] {
  return group.matches.slice(0, shownFor(group.name))
}

function moreFor(group: CategoryGroup & { matches: string[] }): number {
  return Math.max(0, group.matches.length - shownFor(group.name))
}

function showMore(name: string): void {
  shown.value = { ...shown.value, [name]: shownFor(name) + GROUP_PAGE }
}

function isSelected(tag: string): boolean {
  return props.selected.includes(tag)
}

function isPinned(tag: string): boolean {
  return props.pinned.includes(tag)
}

/** Scraper HTML survives in tag names; the few entities that appear are decoded. */
function label(tag: string): string {
  return tag.replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
}

function onAdd(tag: string): void {
  if (props.full && !isSelected(tag)) return
  emit('add', tag)
}
</script>

<template>
  <Teleport to="body">
    <ModalShell
      overlay-class="nww-pick-backdrop"
      panel-class="nww-pick"
      :close-on-backdrop="true"
      :close-on-esc="true"
      :lock-scroll="true"
      :dialog-label="t('mv.wall.pickTitle')"
      :motion-preset="modalMotion"
      @close="emit('close')"
    >
      <header class="nww-pick-head">
        <div class="nww-pick-head-text">
          <h2 class="nww-pick-title">{{ t('mv.wall.pickTitle') }}</h2>
          <p class="nww-pick-hint">{{ t('mv.wall.pickHint', { max: 8 }) }}</p>
        </div>
        <button
          class="nww-pick-close"
          type="button"
          data-testid="nww-pick-close"
          :aria-label="t('mv.wall.pickClose')"
          @click="emit('close')"
        >
          <PhX :size="15" weight="bold" aria-hidden="true" />
        </button>
      </header>

      <!-- The selection lives here as well as on the page: a reader adding six
           tags should not have to close the panel to see what they chose. -->
      <ul v-if="selected.length > 0" class="nww-pick-chosen" data-testid="nww-pick-chosen">
        <li v-for="tag in selected" :key="tag">
          <span class="nww-chosen" :data-tag="tag">
            <span class="nww-chosen-label">{{ label(tag) }}</span>
            <button
              class="nww-chosen-x"
              type="button"
              data-testid="nww-pick-remove"
              :data-tag="tag"
              :aria-label="t('mv.wall.removeTag', { tag })"
              @click="emit('remove', tag)"
            >
              <PhX :size="10" weight="bold" aria-hidden="true" />
            </button>
          </span>
        </li>
      </ul>

      <label class="nww-pick-search">
        <PhMagnifyingGlass :size="13" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          data-testid="nww-pick-search"
          :placeholder="t('mv.wall.pickSearch')"
          :aria-label="t('mv.wall.pickSearch')"
        />
      </label>

      <p v-if="full" class="nww-pick-cap" role="status" data-testid="nww-pick-cap">
        {{ t('mv.wall.pickCap', { max: 8 }) }}
      </p>

      <p v-if="failure" class="nww-pick-error" role="status" data-testid="nww-pick-error">{{ failure }}</p>

      <p v-if="status === 'loading'" class="nww-pick-state" data-testid="nww-pick-loading">
        {{ t('mv.wall.pickLoading') }}
      </p>
      <p v-else-if="status === 'error'" class="nww-pick-state" data-testid="nww-pick-unavailable">
        {{ t('mv.wall.pickUnavailable') }}
      </p>
      <p v-else-if="visibleGroups.length === 0" class="nww-pick-state" data-testid="nww-pick-empty">
        {{ query.trim() === '' ? t('mv.wall.pickNoVocabulary') : t('mv.wall.pickNoMatch') }}
      </p>

      <div v-else class="nww-pick-body">
        <section v-for="group in visibleGroups" :key="group.name" class="nww-pick-group">
          <h3 class="nww-pick-group-title" :data-family="group.name">
            <span class="nww-dot" :style="{ background: group.colour }" aria-hidden="true"></span>
            {{ t(`mv.wall.family.${group.name}`) }}
            <span class="nww-pick-group-count">{{ group.matches.length }}</span>
          </h3>
          <ul class="nww-pick-list">
            <li v-for="tag in rowsFor(group)" :key="tag" class="nww-pick-row">
              <button
                class="nww-pick-tag"
                type="button"
                data-testid="nww-pick-option"
                :data-tag="tag"
                :data-family="group.name"
                :aria-pressed="isSelected(tag)"
                @click="onAdd(tag)"
              >
                <PhCheck v-if="isSelected(tag)" :size="10" weight="bold" aria-hidden="true" />
                <span class="nww-pick-tag-label">{{ label(tag) }}</span>
              </button>
              <button
                class="nww-pick-star"
                type="button"
                data-testid="nww-pick-star"
                :data-tag="tag"
                :aria-pressed="isPinned(tag)"
                :disabled="busy"
                :aria-label="isPinned(tag) ? t('mv.wall.unfavourite', { tag }) : t('mv.wall.favourite', { tag })"
                :title="isPinned(tag) ? t('mv.wall.unfavourite', { tag }) : t('mv.wall.favourite', { tag })"
                @click="emit('favourite', tag, group.name)"
              >
                <PhStar :size="12" :weight="isPinned(tag) ? 'fill' : 'regular'" aria-hidden="true" />
              </button>
            </li>
          </ul>
          <button
            v-if="moreFor(group) > 0"
            class="nww-pick-more"
            type="button"
            data-testid="nww-pick-more"
            :data-family="group.name"
            @click="showMore(group.name)"
          >
            {{ t('mv.wall.pickMore', { n: moreFor(group) }) }}
          </button>
        </section>
      </div>
    </ModalShell>
  </Teleport>
</template>

<style>
/* Teleported to `<body>`, so the panel's frame is unscoped (a scoped selector
   would need this page's scope id, which a Teleport keeps — the class names here
   are what `ModalShell` is handed). */
.nww-pick-backdrop {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.66);
}

.nww-pick {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(94vw, 560px);
  max-height: min(86vh, 720px);
  padding: 16px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--text);
}
</style>

<style scoped>
.nww-pick-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.nww-pick-head-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.nww-pick-title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.nww-pick-hint {
  max-width: 44ch;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
}

.nww-pick-close {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.nww-pick-close:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.nww-pick-close:focus-visible,
.nww-pick-tag:focus-visible,
.nww-pick-star:focus-visible,
.nww-pick-more:focus-visible,
.nww-chosen-x:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ---------- the chosen row ---------- */
.nww-pick-chosen {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.nww-chosen {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 4px 2px 7px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  font-size: 11px;
  line-height: 16px;
}

.nww-chosen-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nww-chosen-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text2);
  cursor: pointer;
}

.nww-chosen-x:hover {
  background: var(--surface2);
  color: var(--text);
}

/* ---------- search ---------- */
.nww-pick-search {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--input-bg);
  color: var(--text2);
}

.nww-pick-search:focus-within {
  border-color: var(--accent);
}

.nww-pick-search input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}

.nww-pick-cap,
.nww-pick-error,
.nww-pick-state {
  padding: 6px 9px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text2);
}

.nww-pick-cap {
  border-left: 2px solid var(--warning);
}

.nww-pick-error {
  border-left: 2px solid var(--danger);
  overflow-wrap: anywhere;
}

/* ---------- groups ---------- */
.nww-pick-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  padding-right: 2px;
}

.nww-pick-group + .nww-pick-group {
  margin-top: 12px;
}

.nww-pick-group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text2);
}

.nww-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.nww-pick-group-count {
  font-weight: 400;
  letter-spacing: 0.04em;
  opacity: 0.7;
}

.nww-pick-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.nww-pick-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

/* A row is a bar, not a chip wall: the picker is a list being scanned, and one
   row per tag is what makes the search result legible. */
.nww-pick-tag {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.nww-pick-tag:hover {
  background: var(--surface);
  border-color: var(--border);
}

.nww-pick-tag[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-glow);
  color: var(--text);
}

.nww-pick-tag-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nww-pick-star {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.nww-pick-star:hover:not(:disabled) {
  border-color: var(--border);
  color: var(--text);
}

.nww-pick-star[aria-pressed='true'] {
  color: var(--warning);
}

.nww-pick-star:disabled {
  opacity: 0.4;
  cursor: default;
}

.nww-pick-more {
  margin-top: 4px;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.nww-pick-more:hover {
  border-color: var(--accent);
  color: var(--accent);
}

@media (max-width: 599.98px) {
  .nww-pick-backdrop {
    padding: 10px;
  }

  .nww-pick {
    width: 100%;
    max-height: 92vh;
    padding: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nww-pick-close,
  .nww-pick-tag,
  .nww-pick-star {
    transition: none;
  }
}
</style>
