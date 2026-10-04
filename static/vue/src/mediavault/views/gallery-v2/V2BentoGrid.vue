<template>
  <!-- Bento grid: auto-fill minmax cols + minmax content-safe rows. No dense
    flow: dense reorders visual vs DOM order and breaks j/k. S/M/L pairs
    arrive verbatim from BENTO_DENSITY as --bento-col/--bento-row vars;
    spans stay 1 (branding-only). Высота плитки ФИКСИРОВАНА и задаётся
    тем же var --bento-row, поэтому minmax(..., auto) здесь — страховка
    для баннера ошибки, а не «резиновая» высота плитки. -->
  <div
    class="gv2-grid-bento"
    data-testid="gv2-grid-bento"
    :style="gridVars"
    role="list"
    :aria-label="t('mv.galleryV2.layoutBento')"
  >
    <div
      v-if="error"
      class="gv2-error"
      role="alert"
      data-testid="gv2-error"
    >
      <span class="gv2-error-dot" aria-hidden="true" />
      <span class="gv2-error-text">{{ error }}</span>
      <button class="gv2-retry" type="button" data-testid="gv2-retry" @click="emit('retry')">
        {{ t('mv.gallery.gridRetry') }}
      </button>
    </div>
    <template v-else>
    <V2BentoCard
      v-for="item in items"
      :key="item.path"
      :item="item"
      @open="emit('open', $event)"
    />
    <div
      v-for="n in skeletonCount"
      :key="'skel-' + n"
      class="gv2-skeleton"
      role="status"
      :aria-label="t('mv.gallery.gridLoading')"
      data-testid="gv2-skeleton"
    />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import V2BentoCard from './V2BentoCard.vue'
import { BENTO_DENSITY } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'
import type { GalleryItem } from '../../stores/useGallery'

const props = withDefaults(
  defineProps<{
    items: GalleryItem[]
    density?: Density
    /* W2-4 states (v1 FlowGrid.vue:322-330,280-303 logic, v2 tokens):
     * same pure-props contract as the masonry grid. */
    loading?: boolean
    error?: string | null
  }>(),
  {
    density: 'M',
    loading: false,
    error: null,
  },
)

const emit = defineEmits<{
  open: [item: GalleryItem]
  /* Retry re-requests the same page (view calls fetchPage, no page bump —
   * v1 FlowGrid.vue:101-104 onRetry idiom). */
  retry: []
}>()

const { t } = useI18n()

/* W2-4 skeletons: 6 flat pulsing cards while the first page loads
 * (loading + empty), v1 bento branch verbatim count. */
const GV2_SKELETONS = 6

const skeletonCount = computed<number>(() =>
  props.loading && props.items.length === 0 ? GV2_SKELETONS : 0,
)

/* Preview pair verbatim from BENTO_DENSITY — the single source of S/M/L. */
const gridVars = computed<Record<string, string>>(() => ({
  '--bento-col': BENTO_DENSITY[props.density].cols,
  '--bento-row': BENTO_DENSITY[props.density].rows,
}))
</script>

<style scoped>
.gv2-grid-bento {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(auto-fill, minmax(var(--bento-col), 1fr));
  /* Плитка задаёт свою высоту (V2BentoCard.vue: height var(--bento-row)),
   * а эта строка лишь не даёт треку стать ниже неё. Голый
   * `var(--bento-row)` запрещён (FlowGrid.vue:398-404): он не переваривал
   * высокие плитки. minmax(..., auto) держит ряд на высоте плитки и при
   * этом не обрезает баннер ошибки. */
  grid-auto-rows: minmax(var(--bento-row), auto);
}
/* W2-4 error banner (v1 FlowGrid.vue:280-286 amber recipe, v2 tokens):
 * spans the full row, message + Retry, static dot. */
.gv2-error {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 16px;
  border-radius: 16px;
  font-size: 13px;
  font-weight: 500;
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: var(--v2c-on-surface-variant);
}
.gv2-error-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #fbbf24;
  box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.22);
}
.gv2-error-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-retry {
  flex: none;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.gv2-retry:hover {
  background: rgba(245, 158, 11, 0.2);
}
.gv2-retry:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
/* W2-4 skeleton (v1 .flow-skeleton pulse idiom, radius on the D-B09
 * token): opaque surface, one pulse keyframes, reduce-gated below.
 * Высота = та же фиксированная, что у плитки (--bento-row), иначе первая
 * отрисованная страница дёргала бы ряд после загрузки. */
.gv2-skeleton {
  height: var(--bento-row, 230px);
  border-radius: var(--gv2-card-radius, 10px);
  background: var(--v2c-surface-container-high);
  animation: gv2-skeleton-pulse 1.4s ease-in-out infinite;
}
@keyframes gv2-skeleton-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .gv2-skeleton {
    animation: none;
    opacity: 1;
  }
}</style>
