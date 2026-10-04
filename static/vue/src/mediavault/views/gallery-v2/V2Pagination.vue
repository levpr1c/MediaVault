<template>
  <!-- V2Pagination (W4-2, D-PAGER): the ONE pager in gallery-v2, owned by
    GalleryV2View and rendered below the grid in paged modes only (All uses
    the explicit Load-more button — auto-sentinel plus pager together are
    forbidden, so no sentinel API lives here or in the view). -->
  <nav class="gv2-pager" data-testid="gv2-pager" :aria-label="t('mv.galleryV2.pagerLabel')">
    <button
      type="button"
      class="gv2-pager-btn"
      data-testid="gv2-page-prev"
      :disabled="page <= 1"
      :aria-label="t('mv.galleryV2.pagerPrev')"
      @click="go(page - 1)"
    >
      {{ t('mv.galleryV2.pagerPrev') }}
    </button>
    <button
      v-for="p in pageNumbers"
      :key="p"
      type="button"
      class="gv2-pager-num"
      :class="{ on: p === page }"
      :aria-current="p === page ? 'page' : undefined"
      :aria-label="t('mv.galleryV2.pagerGoTo', { p })"
      data-testid="gv2-page-num"
      :data-page="p"
      @click="go(p)"
    >
      {{ p }}
    </button>
    <button
      type="button"
      class="gv2-pager-btn"
      data-testid="gv2-page-next"
      :disabled="page >= pageCount"
      :aria-label="t('mv.galleryV2.pagerNext')"
      @click="go(page + 1)"
    >
      {{ t('mv.galleryV2.pagerNext') }}
    </button>
    <span class="gv2-pager-info" data-testid="gv2-page-info">
      {{ t('mv.galleryV2.pagerPage', { p: page, n: pageCount }) }}
    </span>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    page?: number
    perPage?: number
    total?: number
  }>(),
  {
    page: 1,
    perPage: 60,
    total: 0,
  },
)

const emit = defineEmits<{
  'update:page': [page: number]
}>()

const { t } = useI18n()

/* Server pages truth lives in the store; the pager derives its own count
 * from total/perPage so the props contract stays page/perPage/total. */
const pageCount = computed<number>(() => Math.max(1, Math.ceil(props.total / Math.max(1, props.perPage))))

/* Numbered window: all pages when few, else up to 5 centered on current. */
const pageNumbers = computed<number[]>(() => {
  const n = pageCount.value
  if (n <= 7) return Array.from({ length: n }, (_, i) => i + 1)
  const start = Math.min(Math.max(1, props.page - 2), n - 4)
  return Array.from({ length: 5 }, (_, i) => start + i)
})

function go(p: number): void {
  const next = Math.min(pageCount.value, Math.max(1, p))
  if (next === props.page) return
  emit('update:page', next)
}
</script>

<style scoped>
/* Pager row: centered, wraps as a whole, motion-free (no transition or
 * animation anywhere — the Motion exhaustive sweep stays green). */
.gv2-pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px 0 4px;
}
.gv2-pager-btn,
.gv2-pager-num {
  border: 1px solid var(--glass-border);
  background: var(--v2c-surface);
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  padding: 6px 13px;
  border-radius: 9999px;
  cursor: pointer;
  min-width: 0;
}
.gv2-pager-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.gv2-pager-btn:not(:disabled):hover,
.gv2-pager-num:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-pager-num.on {
  background: var(--v2c-primary);
  border-color: var(--v2c-primary);
  color: #fff;
}
.gv2-pager-btn:focus-visible,
.gv2-pager-num:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
.gv2-pager-info {
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  padding: 0 6px;
  white-space: nowrap;
}
/* Motion-free by construction — named here so the view ONE-gate covers
 * the pager tree for composed reduced-motion users. */
@media (prefers-reduced-motion: reduce) {
  .gv2-pager,
  .gv2-pager-btn,
  .gv2-pager-num,
  .gv2-pager-info {
    animation: none;
    transition: none;
  }
}
</style>
