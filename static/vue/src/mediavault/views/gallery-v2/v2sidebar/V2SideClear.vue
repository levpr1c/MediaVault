<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'

/* Clear-X anchored to the filter input's right edge. Absolute positioning is
 * resolved against .gv2-side-searchwrap, which stays in V2Sidebar (the input
 * itself lives there too), so the wrap never became a child of this. */
const emit = defineEmits<{ clear: [] }>()
const { t: tt } = useI18n()
</script>

<template>
  <button
    type="button"
    class="gv2-side-clear"
    :aria-label="tt('mv.gallery.searchClear')"
    :title="tt('mv.gallery.searchClear')"
    data-testid="gv2-side-clear"
    @mousedown.prevent="emit('clear')"
  >
    <PhX aria-hidden="true" />
  </button>
</template>

<style scoped>
.gv2-side-clear {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--v2c-on-surface-variant);
  background: none;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
}
.gv2-side-clear:hover {
  color: var(--v2c-on-surface);
  background: var(--v2c-surface-container-high);
}
.gv2-side-clear:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
</style>
