<script setup lang="ts">
/**
 * Рендерер глифов — порт `ui/GlyphIcon.vue` мокапа tagfetch.
 *
 * Один `<svg>`, один штриховой рецепт, данные — в `glyphs.ts`. Поэтому у
 * всех иконок навигации одинаковый вес и оптический размер, а замена набора
 * — это правка одного импорта, а не девяти шаблонов.
 */
import { computed } from 'vue'
import { GLYPHS, type GlyphName } from '../../glyphs'

const props = withDefaults(defineProps<{ name: GlyphName; size?: number }>(), { size: 14 })

const paths = computed<readonly string[]>(() => GLYPHS[props.name])
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path v-for="(d, index) in paths" :key="index" :d="d" />
  </svg>
</template>
