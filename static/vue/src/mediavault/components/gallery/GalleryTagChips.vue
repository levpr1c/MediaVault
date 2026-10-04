<template>
  <span class="gv3-chips" :class="`gv3-chips--${size}`" data-testid="gv3-chips">
    <span
      v-for="tag in tags"
      :key="tag"
      class="gv3-chip"
      :data-tag="tag"
      :style="galleryTagChipStyle(tag)"
      >{{ tag }}</span
    >
  </span>
</template>

<script setup lang="ts">
import { galleryTagChipStyle } from './useLightboxBridge'

/* Пресентational-ряд чипов. Цвет/фон/рамку берёт СЕРВЕРНАЯ карта категорий
 * через `galleryTagChipStyle` (холодный кэш → `{}`, плоский CSS выигрывает) —
 * своя палитра здесь была бы вторым источником правды о цвете тега.
 * Список приходит уже отфильтрованным: META вырезает вызывающий
 * (`contentTags` из ./galleryTags), здесь повторного фильтра нет намеренно. */
withDefaults(defineProps<{ tags: string[]; size?: 'sm' | 'md' }>(), { size: 'md' })
</script>

<style scoped>
.gv3-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.gv3-chip {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: 9999px;
  background: var(--v2c-surface-container-high, #262836);
  color: var(--v2c-on-surface-variant, #9395a6);
}
.gv3-chips--md .gv3-chip {
  font-size: 11px;
  padding: 4px 8px;
}
.gv3-chips--sm .gv3-chip {
  font-size: 10px;
  padding: 4px 8px;
}
</style>
