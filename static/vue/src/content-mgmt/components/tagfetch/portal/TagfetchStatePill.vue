<script setup lang="ts">
/**
 * TagfetchStatePill — one file state, spoken three ways at once: a dot SHAPE, a
 * hue, and a word. Nothing here is colour-only, which is the whole reason the
 * vocabulary exists (`states.ts`).
 *
 * The glyph is a `<span>` with modifiers, not an icon font: the half-pill, the
 * hollow ring, the struck ring and the diamond are 4 CSS rules and survive the
 * phosphor tree-shake. `aria-hidden` on the glyph keeps the WORD as the only
 * thing a screen reader reads.
 *
 * Sizes: default (rows, legend) and `sm` (inside another pill / card footer).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { STATE_TONES, type FileState } from './states'

const props = withDefaults(
  defineProps<{
    state: FileState
    /** Override the word (e.g. «4 совпадения»); the tone stays the state's. */
    label?: string
    size?: 'sm' | 'md'
  }>(),
  { label: '', size: 'md' },
)

const { t } = useI18n()

const tone = computed(() => STATE_TONES[props.state])
const text = computed(() => props.label || t(tone.value.labelKey))
</script>

<template>
  <span
    class="tfs-pill"
    :class="[`tfs-pill--${state}`, size === 'sm' ? 'tfs-pill--sm' : '']"
    :style="{ '--st': tone.color, '--st-light': tone.light }"
  >
    <i class="tfs-dot" aria-hidden="true" />
    <span class="tfs-word">{{ text }}</span>
  </span>
</template>

<style scoped>
.tfs-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px 2px 7px;
  border-radius: var(--radius-pill);
  border: 1px solid color-mix(in srgb, var(--st) 30%, transparent);
  background: color-mix(in srgb, var(--st) 12%, transparent);
  color: var(--st-ink, var(--st));
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.55;
  white-space: nowrap;
}

.tfs-pill--sm {
  font-size: 10.5px;
  padding: 1px 8px 1px 6px;
  gap: 5px;
}

/* Light theme: darker ink, same wash. The tint keeps the dark colour on purpose
   — a 12 % wash of it is a pastel either way, and one tint token is one thing to
   trust. */
[data-theme='light'] .tfs-pill {
  --st-ink: var(--st-light);
}

/* The dot is 8px and its SHAPE is the message: filled / half / hollow / struck /
   diamond. Every one of them is a border/background recipe on the same box, so
   the five states stay aligned on one baseline. */
.tfs-dot {
  position: relative;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}

.tfs-pill--sm .tfs-dot {
  width: 7px;
  height: 7px;
}

/* half: a filled left half inside a ring */
.tfs-pill--unresolved .tfs-dot {
  background: linear-gradient(90deg, currentColor 50%, transparent 50%);
  box-shadow: inset 0 0 0 1.2px currentColor;
}

/* hollow: nothing was asked yet */
.tfs-pill--never .tfs-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1.4px currentColor;
}

/* struck ring: asked, and no source answered — never a "no" */
.tfs-pill--void .tfs-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1.4px currentColor;
}

.tfs-pill--void .tfs-dot::after {
  content: '';
  position: absolute;
  left: -1px;
  right: -1px;
  top: 3px;
  height: 1.4px;
  background: currentColor;
  transform: rotate(-45deg);
}

/* diamond: model output, never written without a human */
.tfs-pill--proposed .tfs-dot {
  width: 7px;
  height: 7px;
  border-radius: 1.5px;
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  .tfs-pill {
    transition: none !important;
  }
}
</style>
