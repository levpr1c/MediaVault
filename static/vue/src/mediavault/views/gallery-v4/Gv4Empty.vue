<template>
  <div
    v-if="error"
    class="gv4-banner gv4-banner-error"
    role="alert"
    data-testid="gv4-error"
  >
    <span class="gv4-banner-text">{{ error }}</span>
    <button
      type="button"
      class="gv4-btn"
      data-testid="gv4-retry"
      @click="emit('retry')"
    >{{ t('mv.galleryV4.gridRetry') }}</button>
  </div>
  <div v-else class="gv4-banner" role="status" data-testid="gv4-empty">
    <PhImageBroken :size="28" class="gv4-banner-icon" aria-hidden="true" />
    <span class="gv4-banner-body">{{ t('mv.galleryV4.gridEmpty') }}</span>
    <a class="gv4-btn" data-testid="gv4-empty-cta" :href="TAGFETCH_PATH">
      {{ t('mv.galleryV4.gridEmptyCta') }}
    </a>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { PhImageBroken } from '@phosphor-icons/vue'

/* Empty AND error in one component: both are "no grid, one action" states
 * (desing-v2.md §11). Empty offers the TagFetch CTA; error offers a retry
 * of the SAME page — the view re-fetches without bumping the page number.
 * content-mgmt is a separate SPA build, so the CTA is a plain anchor. */

const TAGFETCH_PATH = '/content-mgmt/tagfetch'

defineProps<{ error: string | null }>()

const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()
</script>

<style scoped>
.gv4-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 20px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-card-radius);
  background: var(--gv4-surface);
  color: var(--gv4-text-2);
  font-size: 13px;
}
.gv4-banner-error { border-color: color-mix(in srgb, var(--gv4-danger) 45%, transparent); }
.gv4-banner-icon { flex: none; }
.gv4-banner-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gv4-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 8px 20px;
  border: 1px solid var(--gv4-border);
  border-radius: var(--gv4-radius-control);
  background: var(--gv4-surface-2);
  color: var(--gv4-text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--gv4-transition), border-color var(--gv4-transition);
}
.gv4-btn:hover { background: var(--gv4-surface-3); }
.gv4-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gv4-accent) 45%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .gv4-btn { animation: none; transition: none; }
}
</style>
