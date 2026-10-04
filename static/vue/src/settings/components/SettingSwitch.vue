<script setup lang="ts">
/**
 * SettingSwitch — карточка-переключатель для косметических настроек (M3 Prismatic).
 *
 * Контракт: дефолтный слот ОБЯЗАН содержать `<label class="st-label" :for="switchId">`
 * (и, опционально, `.st-hint`) — слот компилируется в скопе вызывающего
 * компонента, поэтому label/hint наследуют стили секции без дублирования
 * диалекта `.st-*`. Здесь живут только раскладка строки и сам переключатель.
 *
 * Значение наружу НЕ пишется само: наружу уходит `change(next)` — сохранение
 * делает вызывающий (единый путь store.save → POST /api/settings), как у
 * SettingsDropdown, который эмитит `change` и тоже ничего не сохраняет.
 */
import { motion } from 'motion-v'

const props = defineProps<{
  /** Текущее значение (v-model не используется — сохранение у вызывающего). */
  modelValue: boolean
  /** id кнопки; на него вешается `<label for>` из слота. */
  switchId: string
  /** Задержка появления, чтобы встать в каскад соседних карточек. */
  delay?: number
}>()

const emit = defineEmits<{ (e: 'change', value: boolean): void }>()

function onToggle(): void {
  emit('change', !props.modelValue)
}
</script>

<template>
  <motion.div
    class="st-card"
    :initial="{ opacity: 0, y: 14 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ type: 'spring', stiffness: 220, damping: 22, delay }"
  >
    <div class="st-switch-row">
      <div class="st-switch-text">
        <slot />
      </div>
      <button
        :id="switchId"
        type="button"
        class="st-switch"
        :class="{ 'st-switch-on': modelValue }"
        role="switch"
        :aria-checked="modelValue"
        @click="onToggle"
      >
        <span class="st-switch-knob" />
      </button>
    </div>
  </motion.div>
</template>

<style scoped>
/* Раскладка строки повторяет .st-row/.st-row-between родителя (flex, z-index
   над .st-card::before-бликом), но объявлена здесь: только КОРЕНЬ дочернего
   компонента получает scope-id родителя, вложенные элементы — нет. */
.st-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  position: relative;
  z-index: 2;
}
.st-switch-text {
  min-width: 0;
}

/* Переключатель: тот же M3-рельс, что .plugins-switch в админке
   (42×24, ручка ⌀16), но в акценте секции — как .st-seg-btn.st-seg-active. */
.st-switch {
  flex: none;
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 42px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--st-border, #333);
  border-radius: 999px;
  background: var(--st-surface2, #2a2a2a);
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s;
}

.st-switch:hover:not(:disabled) {
  border-color: var(--sec-accent, var(--st-accent, #64b5f6));
}

.st-switch:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--sec-accent, var(--st-accent, #64b5f6)) 18%, transparent);
}

.st-switch-on {
  background: color-mix(in srgb, var(--sec-accent, var(--st-accent, #64b5f6)) 60%, var(--st-surface2, #2a2a2a));
  border-color: color-mix(in srgb, var(--sec-accent, var(--st-accent, #64b5f6)) 70%, transparent);
}

.st-switch-knob {
  position: absolute;
  left: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--st-text2, #999);
  transition: left 0.2s var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), background 0.2s;
}

.st-switch-on .st-switch-knob {
  left: calc(100% - 19px);
  background: var(--st-text, #e0e0e0);
}

@media (prefers-reduced-motion: reduce) {
  .st-switch,
  .st-switch-knob { transition: none; }
}
</style>