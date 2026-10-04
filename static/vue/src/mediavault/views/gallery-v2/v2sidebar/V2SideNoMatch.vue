<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/* No-match hint of the side-search dropdown — shown when neither the local
 * page scan nor the cached popular_tags fallback matched (offline included). */
const { t: tt } = useI18n()
</script>

<template>
  <div
    class="gv2-side-empty"
    data-testid="gv2-side-empty"
  >
    {{ tt('mv.gallery.searchEmpty') }}
  </div>
</template>

<style scoped>
.gv2-side-empty {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  background: var(--v2c-surface-container-high);
  border: 1px solid var(--input-border);
  border-radius: 8px;
}
</style>
