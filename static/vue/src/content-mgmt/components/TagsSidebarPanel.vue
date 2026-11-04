<script setup lang="ts">
/**
 * TagsSidebarPanel — LEFT panel of the tag manager: tag search box +
 * draggable tag chips grouped by category (color-coded, searchable).
 *
 * Extracted from TagManagerView.vue where the same markup was duplicated
 * in the files tab and the comics tab. Pure structural extraction: DOM
 * structure, class names and i18n keys are identical to the original
 * inline markup; only the drag-start handler differs per tab and is
 * delegated to the parent via the `dragStart` emit.
 *
 * Styling note: `.tm-search` stays local because parent-scoped CSS does not
 * reach into child internals. The CHIP does not need a local copy any more:
 * `.cm-chip` lives in `content-mgmt/style.css`, a GLOBAL class, so all four
 * chip surfaces (this panel, file cards, page viewer, scan results) share one
 * recipe instead of restating it per component.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhMagnifyingGlass, PhTag } from '@phosphor-icons/vue'
import { chipStyle } from './tagfetch/categoryColors'

/** One category with resolved color + member tags (TagManagerView CategoryVm). */
interface SidebarCategory {
  name: string
  color: string
  members: string[]
}

const props = defineProps<{
  /** Categories to render, already filtered by the parent's tag search. */
  categories: SidebarCategory[]
  /** Tag search box value (v-model:search). */
  search: string
}>()

const emit = defineEmits<{
  /** v-model:search payload. */
  'update:search': [value: string]
  /** Chip drag started — parent owns drop handling (files vs comics differ). */
  'dragStart': [event: DragEvent, tag: string, category: string]
}>()

const { t } = useI18n()

/** Writable computed bridging the prop to v-model on the input. */
const searchValue = computed<string>({
  get: () => props.search,
  set: (value: string) => emit('update:search', value),
})

/** Inline style for a colored chip (text color + translucent bg/border). */

</script>

<template>
  <aside class="tm-tags-panel">
    <!-- Tag search box -->
    <div class="tm-search tm-search--panel">
      <PhMagnifyingGlass :size="15" class="tm-search-icon" aria-hidden="true" />
      <input
        v-model="searchValue"
        type="search"
        class="tm-search-input"
        :placeholder="t('cm.tags.searchTags')"
      >
    </div>

    <!-- Scrollable categories list -->
    <div class="tm-tags-scroll">
      <div v-if="categories.length === 0" class="tm-panel-empty">
        <PhTag :size="18" :aria-hidden="true" />
        <span>{{ t('cm.tags.noTags') }}</span>
      </div>

      <section v-for="cat in categories" :key="cat.name" class="tm-cat">
        <header class="tm-cat-head">
          <span class="tm-dot" :style="{ background: cat.color }" aria-hidden="true"></span>
          <span class="tm-cat-name">{{ cat.name === 'uncategorized' ? t('cm.tags.uncategorized') : cat.name }}</span>
          <span class="tm-cat-count">{{ cat.members.length }}</span>
        </header>

        <div class="cm-chips">
          <button
            v-for="tag in cat.members"
            :key="tag"
            type="button"
            class="cm-chip cm-chip--drag"
            :style="chipStyle(cat.color)"
            draggable="true"
            :title="tag"
            @dragstart="emit('dragStart', $event, tag, cat.name)"
          >
            {{ tag }}
          </button>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
/* ═══════════════════════════════════════════════════════════════════════════
   TagsSidebarPanel — the LEFT column of the tags screen, vision 2f.

   Stays FLAT on `--surface` + hairline even though it sits inside the page's
   glass panel: a translucent surface INSIDE the translucent panel would be a
   second blur over the same pixels and would read as a lighter rectangle with
   no depth. Only the chrome is glass; the panels inside it are solid.
   ═══════════════════════════════════════════════════════════════════════════ */

/* ═══ LEFT PANEL: tags sidebar ═══ */
.tm-tags-panel {
  display: flex;
  flex-direction: column;
  width: 250px;
  min-width: 250px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
  overflow: hidden;
}

/* ── Search boxes (shared) ── */
.tm-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}

.tm-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.tm-search-icon {
  width: 15px;
  height: 15px;
  color: var(--text2);
  flex-shrink: 0;
}

.tm-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}

.tm-search-input::placeholder {
  color: var(--text2);
}

/* ── Scrollable categories list ── */
.tm-tags-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 10px 12px 14px;
}

.tm-panel-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  /* `min-height: 100%` resolves against the scroll box (definite flex item),
     so the empty state sits in the middle of the panel instead of hugging the
     search field. Harmless when categories exist — then this rule never runs. */
  min-height: 100%;
  padding: 28px 4px;
  color: var(--text2);
  font-size: 13px;
  text-align: center;
}

.tm-panel-empty svg {
  opacity: 0.6;
}

.tm-cat {
  margin-bottom: 14px;
}

.tm-cat:last-child {
  margin-bottom: 0;
}

.tm-cat-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 7px;
}

.tm-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}

.tm-cat-name {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--text2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm-cat-count {
  margin-left: auto;
  padding: 0 7px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 17px;
  flex-shrink: 0;
}

/* ── Тег-чипы ──
   Рецепт — глобальный `.cm-chip` / `.cm-chip--drag` в `content-mgmt/style.css`;
   здесь остаётся только то, что относится к этой панели. */

/* ═══ Responsive ═══ */

/* Narrow screens: stack panels vertically */
@media (max-width: 900px) {
  .tm-tags-panel {
    width: 100%;
    min-width: 0;
    max-height: 220px;
  }

  .tm-tags-scroll {
    padding: 8px 10px 10px;
  }
}

/* ═══ Motion gate ═══
   The only movement in this panel is the chip's press-scale and its hover
   brighten; the search ring is a ring, not a movement, but it is gated with
   them so nothing here responds to a pointer under `reduce`. */
@media (prefers-reduced-motion: reduce) {
  .tm-search {
    transition: none !important;
  }

  .cm-chip--drag:active {
    transform: none;
  }
}
</style>
