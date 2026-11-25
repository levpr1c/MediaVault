<script setup lang="ts">
/**
 * PageFilmstrip — vertical filmstrip of comic pages, used by the editor
 * modal (right pane); the creation wizard that also mounted it was removed
 * on 2026-11-25.
 *
 * BINDING layout decision (user decision 12): thumbnail with info BELOW is
 * NOT used here — the strip is a vertical list where each row carries the
 * thumb LEFT and name/page#/dims RIGHT; the COVER badge marks the cover
 * candidate. Reordering via motion-v Reorder.Group on STABLE item ids
 * (drag = direct manipulation, always available); springs collapse to
 * duration-0 under prefers-reduced-motion.
 *
 * Pure presentation: order lives in the parent (`items` v-model), cover /
 * selection / removal are emitted upward.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Reorder, useReducedMotion } from 'motion-v'
import {
  PhBookmarkSimple,
  PhCheck,
  PhDotsSixVertical,
  PhX,
} from '@phosphor-icons/vue'

/** One page row. `id` is stable across reorders within a session. */
export interface FilmstripItem {
  id: number
  path: string
  name: string
}

const props = defineProps<{
  /** Ordered pages (same object references are kept on reorder). */
  items: FilmstripItem[]
  /** Cover candidate path ('' = none → badge falls back to the first row). */
  coverPath: string
  /** Enable drag-to-reorder (default true). */
  draggable?: boolean
  /** Show per-row remove buttons. */
  removable?: boolean
  /** Show natural image dimensions captured client-side on img load. */
  showDims?: boolean
  /** Highlighted row id (editor split-target selection). */
  selectedId?: number | null
}>()

const emit = defineEmits<{
  /** Reordered list (same item references, new order). */
  'update:items': [items: FilmstripItem[]]
  /** Remove button pressed. */
  'remove': [item: FilmstripItem]
  /** Thumbnail clicked → parent promotes/demotes the cover. */
  'pickCover': [item: FilmstripItem]
  /** Row body clicked → parent selection (split target etc.). */
  'select': [item: FilmstripItem]
}>()

const { t } = useI18n()
const reduceMotion = useReducedMotion()

/** Spring for sibling layout shifts; collapses when motion is reduced. */
const rowTransition = computed<Record<string, unknown>>(() =>
  reduceMotion.value
    ? { duration: 0 }
    : { type: 'spring', stiffness: 500, damping: 40, mass: 0.8 },
)

function onReorder(next: FilmstripItem[]): void {
  if (!props.draggable) return
  emit('update:items', next)
}

/** Effective cover path: explicit pick or first page fallback. */
function isCover(item: FilmstripItem, index: number): boolean {
  return props.coverPath ? item.path === props.coverPath : index === 0
}

function thumbUrl(path: string): string {
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

// ── Client-side dimensions (no extra requests) ───────────────────────────────

const dims = ref(new Map<number, string>())

function onImgLoad(event: Event, id: number): void {
  const img = event.target as HTMLImageElement
  if (!img.naturalWidth) return
  dims.value.set(id, `${img.naturalWidth}×${img.naturalHeight}`)
}
</script>

<template>
  <Reorder.Group
    as="ol"
    class="pfs"
    axis="y"
    :values="items"
    @update:values="onReorder"
  >
    <!-- @vue-expect-error: native click via fallthrough (Reorder.Item has no click prop) -->
    <Reorder.Item
      v-for="(item, idx) in items"
      :key="item.id"
      as="li"
      :value="item"
      class="pfs-row"
      :class="{
        'pfs-row--cover': isCover(item, idx),
        'pfs-row--selected': selectedId === item.id,
        'pfs-row--static': !draggable,
      }"
      :transition="rowTransition"
      @click="emit('select', item)"
    >
      <span v-if="draggable" class="pfs-handle" :title="t('cm.editor.dragHandle')">
        <PhDotsSixVertical :size="14" :aria-hidden="true" />
      </span>
      <span v-else class="pfs-index">{{ idx + 1 }}</span>

      <button
        class="pfs-thumb"
        type="button"
        :title="t('cm.editor.pickCover')"
        :aria-label="t('cm.editor.pickCover')"
        @click.stop="emit('pickCover', item)"
      >
        <img
          :src="thumbUrl(item.path)"
          :alt="item.name"
          loading="lazy"
          draggable="false"
          @load="onImgLoad($event, item.id)"
        >
        <span v-if="isCover(item, idx)" class="pfs-cover-badge">
          <PhBookmarkSimple :size="10" weight="fill" :aria-hidden="true" />
          {{ t('cm.editor.coverBadge') }}
        </span>
      </button>

      <div class="pfs-info">
        <span class="pfs-name" :title="item.name">{{ item.name }}</span>
        <span class="pfs-sub">
          {{ t('cm.editor.pageOf', { n: idx + 1 }) }}
          <template v-if="showDims && dims.get(item.id)"> · {{ dims.get(item.id) }}</template>
        </span>
      </div>

      <span v-if="selectedId === item.id" class="pfs-selected" :aria-hidden="true">
        <PhCheck :size="12" weight="bold" />
      </span>

      <button
        v-if="removable"
        class="pfs-remove"
        type="button"
        :aria-label="t('cm.editor.removePage')"
        :title="t('cm.editor.removePage')"
        @click.stop="emit('remove', item)"
      >
        <PhX :size="13" weight="bold" :aria-hidden="true" />
      </button>
    </Reorder.Item>
  </Reorder.Group>
</template>

<style scoped>
.pfs {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pfs-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--transition), box-shadow var(--transition);
  touch-action: none;
}

.pfs-row:hover {
  border-color: var(--border-light);
}

.pfs-row--cover {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}

.pfs-row--selected {
  border-color: var(--accent);
  background: var(--accent-glow);
}

/* Non-draggable variant keeps the default list cursor */
.pfs-row--static {
  cursor: default;
}

.pfs-handle {
  display: inline-flex;
  align-items: center;
  color: var(--text2);
  cursor: grab;
  flex-shrink: 0;
}

.pfs-row:active .pfs-handle {
  cursor: grabbing;
}

.pfs-index {
  width: 18px;
  flex-shrink: 0;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.pfs-thumb {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  overflow: hidden;
  cursor: pointer;
  transition: border-color var(--transition);
}

.pfs-thumb:hover {
  border-color: var(--accent);
}

.pfs-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.pfs-cover-badge {
  position: absolute;
  left: 0;
  bottom: 0;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 5px;
  border-radius: 6px 0 0 0;
  background: var(--accent);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  pointer-events: none;
}

.pfs-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pfs-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.pfs-sub {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.pfs-selected {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
}

.pfs-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface2);
  color: var(--text2);
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.pfs-remove:hover {
  background: color-mix(in srgb, var(--danger) 15%, transparent);
  color: var(--danger);
  border-color: var(--danger);
}

@media (prefers-reduced-motion: reduce) {
  .pfs-row,
  .pfs-thumb,
  .pfs-remove {
    animation: none !important;
    transition: none !important;
  }
}
</style>
