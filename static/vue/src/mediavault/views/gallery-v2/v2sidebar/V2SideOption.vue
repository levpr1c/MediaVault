<script setup lang="ts">
/* One autocomplete row of the side-search dropdown. The <li> root carries
 * .gv2-side-item, so V2Sidebar's scoped rule for it (flex row, 6px radius —
 * pinned by GalleryV2Radius.test.ts against the SFC source) keeps applying:
 * a child component's root element inherits the parent's scope id. Only the
 * two spans inside need styles owned here. */
defineProps<{
  id: string
  name: string
  count: number
  active: boolean
}>()

const emit = defineEmits<{ pick: [string]; hover: [] }>()
</script>

<template>
  <li
    :id="id"
    role="option"
    :aria-selected="active"
    class="gv2-side-item"
    :class="{ 'gv2-side-item-on': active }"
    data-testid="gv2-side-item"
    @mousedown.prevent="emit('pick', name)"
    @mousemove="emit('hover')"
  >
    <span class="gv2-side-name">{{ name }}</span>
    <span class="gv2-side-count">({{ count }})</span>
  </li>
</template>

<style scoped>
.gv2-side-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-side-count {
  margin-left: auto;
  font-size: 11px;
  opacity: 0.75;
}
</style>
