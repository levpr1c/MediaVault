<script setup lang="ts">
/**
 * A segmented control: mutually exclusive options, one of them active.
 *
 * Used for theme (2), language (2) and the effects level (4). It is a
 * `radiogroup` with real `role="radio"` buttons rather than a `<select>`, because
 * every option here applies IMMEDIATELY and visibly — a dropdown hides the
 * choice behind a second click, and the whole point of step 2 is watching the
 * wizard change while you choose.
 *
 * Keyboard: arrow keys move between options and select as they go, which is the
 * WAI-ARIA radiogroup pattern. Tab enters the group once and lands on the active
 * option, so a keyboard user does not tab through four effects levels to reach
 * the next control.
 */
import { ref, useId } from 'vue'

interface Option {
  readonly value: string
  readonly label: string
  /** Small leading glyph — the effects levels show their number here. */
  readonly marker?: string
}

const props = defineProps<{
  options: readonly Option[]
  modelValue: string
  label: string
  /** Show the marker (a number) before the label. */
  withMarker?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const groupId = useId()
const buttons = ref<HTMLButtonElement[]>([])

function select(value: string): void {
  emit('update:modelValue', value)
}

function onKeydown(event: KeyboardEvent): void {
  const delta =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
  if (delta === 0) return
  event.preventDefault()
  const current = props.options.findIndex((option) => option.value === props.modelValue)
  const nextIndex = (current + delta + props.options.length) % props.options.length
  const target = props.options[nextIndex]
  if (target === undefined) return
  emit('update:modelValue', target.value)
  buttons.value[nextIndex]?.focus()
}

function register(el: Element | null, index: number): void {
  const node = el as HTMLButtonElement | null
  if (node) buttons.value[index] = node
}
</script>

<template>
  <div
    class="segmented"
    role="radiogroup"
    :aria-label="props.label"
    :id="groupId"
    @keydown="onKeydown"
  >
    <button
      v-for="(option, index) in props.options"
      :key="option.value"
      :ref="(el) => register(el as Element | null, index)"
      type="button"
      role="radio"
      class="segmented-btn"
      :class="{ active: props.modelValue === option.value }"
      :aria-checked="props.modelValue === option.value"
      :tabindex="props.modelValue === option.value ? 0 : -1"
      @click="select(option.value)"
    >
      <span v-if="props.withMarker && option.marker" class="seg-num" aria-hidden="true">
        {{ option.marker }}
      </span>
      <span>{{ option.label }}</span>
    </button>
  </div>
</template>
