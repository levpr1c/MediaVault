<script setup lang="ts">
import { chipStyle } from './useV2SidebarSections'

/* One tag chip of the wrapping chip flow (legacy tags.js:166). The <button>
 * root carries .gv2-tagrow, so V2Sidebar's scoped base rule (12px/500,
 * 3px 7px, pill radius, the hover transition) keeps applying to it — a child
 * component's root element inherits the parent's scope id. Only the state and
 * the inner spans are owned here. */
defineProps<{
  name: string
  count: number
  color: string
  active: boolean
}>()

const emit = defineEmits<{ toggle: [string] }>()
</script>

<template>
  <button
    type="button"
    class="gv2-tagrow"
    :class="{ on: active }"
    :style="chipStyle(color)"
    :data-tag="name"
    data-testid="gv2-tagrow"
    :aria-label="name"
    :aria-pressed="active"
    @click="emit('toggle', name)"
  >
    <span class="gv2-tag-name">{{ name }}</span><span class="n">({{ count }})</span>
  </button>
</template>

<style scoped>
/* Category color rides the inline chipStyle (color-mix 12% wash, v1 TagSidebar
 * idiom); hover/on/focus complete the base rule V2Sidebar keeps for .gv2-tagrow.
 * Source order is load-bearing: .on must follow :hover so an active chip
 * keeps the primary-container wash while hovered. */
.gv2-tagrow:hover {
  filter: brightness(1.25);
  color: var(--v2c-on-surface);
}
.gv2-tagrow.on {
  color: var(--v2c-on-surface);
  background: var(--v2c-primary-container);
  border-color: var(--v2c-primary);
}
.gv2-tagrow:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
.gv2-tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-tagrow .n {
  font-size: 11px;
  opacity: 0.5;
}
</style>
