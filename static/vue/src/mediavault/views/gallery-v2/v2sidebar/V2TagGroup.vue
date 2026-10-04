<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/* One tag group: category header (legacy tags.js:164 verbatim recipe — 12px/700
 * in the group color, section total inline in parens at opacity .5 / weight
 * 400), the chip flow, and the "+N more" expander (legacy tags.js:173 recipe —
 * 10px, half opacity, 2px 0 0 4px) as a keyboard-focusable toggle button.
 *
 * The chip flow is SLOT content rendered by V2Sidebar on purpose: the chip
 * buttons live in the parent so its scoped .gv2-tagrow rule and reduced-motion
 * gate keep applying to them, while this component owns the group box. */
defineProps<{
  name: string
  color: string
  total: number
  more: number
  expanded: boolean
}>()

const emit = defineEmits<{ toggle: [] }>()
const { t: tt } = useI18n()
</script>

<template>
  <section
    class="gv2-tags-group"
    :data-testid="`gv2-tags-group-${name}`"
  >
    <div class="gv2-cat-name" :style="{ color }">
      <span>{{ name }}</span><span class="gv2-cat-total">({{ total }})</span>
    </div>
    <slot />
    <button
      v-if="more > 0"
      type="button"
      class="gv2-tags-more"
      :data-testid="`gv2-tags-more-${name}`"
      :aria-expanded="expanded"
      @click="emit('toggle')"
    >
      {{ expanded ? tt('mv.galleryV2.tagsLess') : tt('mv.gallery.tagsMore', { n: more }) }}
    </button>
  </section>
</template>

<style scoped>
.gv2-tags-group {
  display: flex;
  flex-direction: column;
}
.gv2-cat-name {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  margin: 6px 0 4px;
  font-size: 12px;
  font-weight: 700;
}
.gv2-cat-total {
  font-weight: 400;
  opacity: 0.5;
}
/* "+N more" expander — legacy tags.js:173 recipe as a toggle button. */
.gv2-tags-more {
  margin: 2px 0 0 4px;
  padding: 0;
  align-self: flex-start;
  font-family: inherit;
  font-size: 10px;
  color: var(--v2c-on-surface-variant);
  opacity: 0.5;
  background: none;
  border: 0;
  cursor: pointer;
}
.gv2-tags-more:hover {
  opacity: 1;
}
.gv2-tags-more:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
</style>
