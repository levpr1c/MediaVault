<script setup lang="ts">
/**
 * The "other sources" accordion.
 *
 * Ported from `setup-mockup/src/ui/Collapse.vue`. Two things it must not become:
 *
 *  - A `v-if`. The body is ALWAYS in the DOM. Collapsing it with `v-if` would
 *    unmount five labelled inputs, so a collapsed source's values would be
 *    dropped by the framework's own re-render — and a user who fills in nhentai,
 *    collapses the section and re-opens it would find their key gone.
 *  - A `display: none` / `max-height` animation. The track animates on
 *    `grid-template-rows: 0fr → 1fr` (portal/style.css), which reaches the
 *    content's real height with no magic number in it.
 *
 * Keyboard: the toggle is a real `<button>`, so Enter and Space work, and
 * `aria-expanded` / `aria-controls` tell a screen reader which way it points.
 */
import { useId } from 'vue'

defineProps<{
  open: boolean
  label: string
}>()

const emit = defineEmits<{ toggle: [] }>()

const bodyId = useId()
</script>

<template>
  <div class="portal-collapse" :class="{ open }">
    <button
      type="button"
      class="portal-collapse-toggle"
      :aria-expanded="open"
      :aria-controls="bodyId"
      @click="emit('toggle')"
    >
      <span>{{ label }}</span>
      <svg
        class="chevron"
        width="14"
        height="14"
        viewBox="0 0 14 14"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M3.5 5.5 7 9l3.5-3.5"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
    <div :id="bodyId" class="portal-collapse-body">
      <slot />
    </div>
  </div>
</template>
