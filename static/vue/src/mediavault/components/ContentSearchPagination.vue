<script setup lang="ts">
import { computed, ref } from 'vue'
import { PhCaretLeft, PhCaretRight } from '@phosphor-icons/vue'

/* ───────── Props / Emits ─────────
 * One pagination bar rendered twice (top + bottom) via the `position` prop —
 * replaces the monolith's two near-identical .cs-pagination-bar blocks.
 * Page-list computation (paginationPages) lives here; only navigation
 * intent (goToPage) is re-emitted.
 */
const props = defineProps<{
  position: 'top' | 'bottom'
  show: boolean
  currentPage: number
  totalPages: number
}>()

const emit = defineEmits<{
  page: [value: number]
}>()

const paginationPages = computed(() => {
  const tp = props.totalPages
  const cp = props.currentPage
  const maxVisible = 7
  const pages: Array<{ type: 'page' | 'ellipsis'; value: number }> = []

  let start = 1
  let end = tp
  if (tp > maxVisible) {
    const half = Math.floor(maxVisible / 2)
    if (cp <= half + 1) { end = maxVisible }
    else if (cp >= tp - half) { start = tp - maxVisible + 1 }
    else { start = cp - half; end = cp + half }
  }

  if (start > 1) {
    pages.push({ type: 'page', value: 1 })
    if (start > 2) pages.push({ type: 'ellipsis', value: -1 })
  }
  for (let i = start; i <= end; i++) {
    pages.push({ type: 'page', value: i })
  }
  if (end < tp) {
    if (end < tp - 1) pages.push({ type: 'ellipsis', value: -1 })
    pages.push({ type: 'page', value: tp })
  }
  return pages
})

// Manual page jump. Clamped to 1..totalPages; the parent decides whether the
// page is already loaded or needs a fetch.
const jumpValue = ref<string>('')

function jumpToPage(): void {
  const n = Number.parseInt(jumpValue.value, 10)
  if (!Number.isFinite(n)) { jumpValue.value = ''; return }
  const clamped = Math.max(1, Math.min(n, props.totalPages))
  jumpValue.value = String(clamped)
  emit('page', clamped)
}
</script>

<template>
  <div
    v-if="show"
    class="cs-pagination-bar"
    :class="{ 'cs-pagination-bar-bottom': position === 'bottom' }"
  >
    <button
      class="cs-page-prev-next"
      :disabled="currentPage <= 1"
      @click="emit('page', currentPage - 1)"
    >
      <PhCaretLeft :size="14" weight="bold" />
      <span>Prev</span>
    </button>
    <span class="cs-page-numbers">
      <template v-for="p in paginationPages" :key="p.type + p.value">
        <span v-if="p.type === 'ellipsis'" class="cs-page-num-ellipsis">...</span>
        <button
          v-else
          class="cs-page-num"
          :class="{ active: p.value === currentPage }"
          @click="emit('page', p.value)"
        >
          {{ p.value }}
        </button>
      </template>
    </span>
    <!--
      The phone readout. A page list of seven 28px numbers plus the jump box
      cannot fit 390px, and shrinking the targets under 44px is the defect, not
      the fix — so a phone shows one line that says where it is, and Prev/Next
      (which are the two targets a thumb reaches) stay full size.
    -->
    <span class="cs-page-compact" data-testid="cs-page-compact">
      {{ currentPage }} / {{ totalPages }}
    </span>
    <span class="cs-page-jump">
      <input
        v-model="jumpValue"
        class="cs-page-jump-input"
        type="number"
        min="1"
        :max="totalPages"
        placeholder="№"
        aria-label="Go to page"
        @keyup.enter="jumpToPage"
      />
      <button class="cs-page-jump-go" @click="jumpToPage">Go</button>
    </span>
    <button
      class="cs-page-prev-next"
      :disabled="currentPage >= totalPages"
      @click="emit('page', currentPage + 1)"
    >
      <span>Next</span>
      <PhCaretRight :size="14" weight="bold" />
    </button>
  </div>
</template>

<style scoped>
/* ── Pagination ── */
.cs-pagination-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 0;
  margin-bottom: 8px;
}

.cs-pagination-bar-bottom {
  margin-bottom: 0;
  margin-top: 8px;
}

.cs-page-prev-next {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border, #333);
  border-radius: 6px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.cs-page-prev-next:hover:not(:disabled) {
  background: var(--surface2, #2a2a2a);
  color: var(--text, #e0e0e0);
}

.cs-page-prev-next:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cs-page-numbers {
  display: flex;
  align-items: center;
  gap: 2px;
}

.cs-page-num {
  min-width: 28px;
  padding: 4px 6px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.cs-page-num:hover {
  background: var(--surface2, #2a2a2a);
}

.cs-page-num.active {
  background: var(--primary, #6366f1);
  color: #fff;
}

.cs-page-num-ellipsis {
  padding: 0 4px;
  color: var(--text2, #aaa);
  font-size: 12px;
}

/* Manual page jump */
.cs-page-jump {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 4px;
}

.cs-page-jump-input {
  width: 48px;
  padding: 4px 6px;
  border: 1px solid var(--border, #333);
  border-radius: 6px;
  background: transparent;
  color: var(--text, #e0e0e0);
  font-size: 12px;
  text-align: center;
  /* Hide native number spinners — the Go button is the affordance. */
  -moz-appearance: textfield;
  appearance: textfield;
}

.cs-page-jump-input::-webkit-outer-spin-button,
.cs-page-jump-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.cs-page-jump-go {
  padding: 4px 8px;
  border: 1px solid var(--border, #333);
  border-radius: 6px;
  background: transparent;
  color: var(--text2, #aaa);
  font-size: 12px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.cs-page-jump-go:hover {
  background: var(--surface2, #2a2a2a);
  color: var(--text, #e0e0e0);
}

/* ── Page readout: the phone's only pagination text ──
   Not rendered above the breakpoint, where the full page list is the readout. */
.cs-page-compact {
  display: none;
  min-width: 64px;
  text-align: center;
  color: var(--text2, #aaa);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

/* ── Phone: Prev · 3 / 12 · Next ──
   The number list and the jump box are what overflow 390px, so they give way to
   the readout; both navigation targets grow past their desktop size instead of
   shrinking, because the whole point is that a thumb can hit them. */
@media (max-width: 599.98px) {
  .cs-pagination-bar {
    gap: 8px;
    padding: 6px 0;
    margin-bottom: 6px;
    flex-wrap: nowrap;
  }

  .cs-page-numbers {
    display: none;
  }

  .cs-page-jump {
    display: none;
  }

  .cs-page-compact {
    display: block;
    flex: 0 0 auto;
  }

  .cs-page-prev-next {
    flex: 1 1 0;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    font-size: 13px;
  }
}

@media (pointer: coarse) {
  .cs-page-prev-next {
    min-height: 48px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cs-page-prev-next,
  .cs-page-num,
  .cs-page-jump-go {
    transition: none;
  }
}
</style>
