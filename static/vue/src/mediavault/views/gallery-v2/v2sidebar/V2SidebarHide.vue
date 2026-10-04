<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { PhEyeClosed } from '@phosphor-icons/vue'

/* Permanently docked hide control: no pin/unpin toggle exists anywhere in the
 * app, so this button only collapses the panel (GalleryV2View owns the state).
 * Extracted from V2Sidebar.vue together with the .gv2-chrome-btn recipe. */
const emit = defineEmits<{ hide: [] }>()
const { t: tt } = useI18n()
</script>

<template>
  <button
    type="button"
    class="gv2-chrome-btn gv2-top-hide"
    data-testid="gv2-sidebar-hide"
    :aria-label="tt('mv.galleryV2.sidebarHide')"
    :title="tt('mv.galleryV2.sidebarHide')"
    @click="emit('hide')"
  >
    <PhEyeClosed :size="14" aria-hidden="true" />
  </button>
</template>

<style scoped>
.gv2-chrome-btn {
  display: inline-flex;
  align-items: center;
  padding: 7px 13px;
  border-radius: 9999px;
  background: var(--v2c-surface-container);
  border: 1px solid transparent;
  color: var(--v2c-on-surface-variant);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.gv2-chrome-btn:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-chrome-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
/* Docked to the right edge of the filter input's row (was the descendant
 * selector .gv2-top-row .gv2-top-hide; equal specificity now, so this rule
 * must stay AFTER .gv2-chrome-btn to keep padding: 7px 10px winning). */
.gv2-top-hide {
  flex: none;
  padding: 7px 10px;
}
</style>
