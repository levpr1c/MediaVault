<script setup lang="ts">
/* Autocomplete dropdown of the side-search input. Only the listbox box belongs
 * here; the options are SLOT content rendered by V2Sidebar so its scoped
 * .gv2-side-item rule keeps applying to each row root (6px radius pinned by
 * GalleryV2Radius.test.ts). Anchored to the input via the parent's
 * .gv2-side-searchwrap (position: relative), never position: relative here. */
defineProps<{ label: string }>()
</script>

<template>
  <ul
    id="gv2-side-list"
    class="gv2-side-list"
    role="listbox"
    :aria-label="label"
    data-testid="gv2-side-list"
  >
    <slot />
  </ul>
</template>

<style scoped>
.gv2-side-list {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  max-height: 240px;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
  background: var(--v2c-surface-container-high);
  border: 1px solid var(--input-border);
  border-radius: 8px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
}
</style>
