<script setup lang="ts">
import { computed } from 'vue'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion-v'
import { PhCheckCircle, PhXCircle, PhWarning, PhInfo, PhX } from '@phosphor-icons/vue'
import { useNotify } from './useNotify'

const { toasts, dismiss } = useNotify()

/* motion-v default is `reducedMotion: 'never'` (motion-config/context.mjs), so a
   spring ignores the OS setting unless `MotionConfig` opts in. `'user'` only
   collapses POSITIONAL keys (y / scale); opacity would still fade, so the
   `useReducedMotion()` branch below zeroes the transition and skips `initial`
   as well — the same idiom as LightboxToolbar / PageFilmstrip. */
const reduceMotion = useReducedMotion()

/** Four intentional type colours — NOT tokens (the KB forbids re-tokenising
 *  them): success / error / warn / info. */
const typeColor: Record<string, string> = {
  success: '#34d399',
  error: '#ef4444',
  warn: '#f59e0b',
  info: '#6366f1',
}

const typeIcon: Record<string, typeof PhCheckCircle> = {
  success: PhCheckCircle,
  error: PhXCircle,
  warn: PhWarning,
  info: PhInfo,
}

/* ── The "prismatic" arrival glow, kept but no longer a CSS keyframe ──
   Until 2026-11-09 this was the `mv-prismatic-glow` / `-glow-out` keyframe pair
   in an unscoped `<style>` block. Motion animates box-shadow only
   when BOTH ends declare the same number of layers, so REST repeats the glow's
   six slots with the four coloured ones at alpha 0: it interpolates to exactly
   the rest shadow the keyframe ended on (`0 8px 24px rgba(0,0,0,.4)`). */
const GLOW =
  '0 8px 24px rgba(0, 0, 0, 0.5), 0 0 30px rgba(200, 170, 115, 0.65), ' +
  '0 0 50px rgba(185, 131, 0, 0.45), 0 0 60px rgba(99, 102, 241, 0.4), ' +
  '0 0 75px rgba(168, 85, 247, 0.3), inset 0 0 16px rgba(168, 85, 247, 0.2)'
const REST =
  '0 8px 24px rgba(0, 0, 0, 0.4), 0 0 30px rgba(200, 170, 115, 0), ' +
  '0 0 50px rgba(185, 131, 0, 0), 0 0 60px rgba(99, 102, 241, 0), ' +
  '0 0 75px rgba(168, 85, 247, 0), inset 0 0 16px rgba(168, 85, 247, 0)'

/** Enter: 350 ms expo-out travel + the 1.2 s glow settle that used to be a
 *  second `animation` on the same rule. Under reduce the toast renders finished. */
const enterMotion = computed(() =>
  reduceMotion.value
    ? {
        initial: false as const,
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { duration: 0 },
      }
    : {
        initial: { opacity: 0, y: 12, scale: 0.96, boxShadow: GLOW },
        animate: { opacity: 1, y: 0, scale: 1, boxShadow: REST },
        transition: {
          default: { duration: 0.35, ease: [0.16, 1, 0.3, 1] },
          boxShadow: { duration: 1.2, delay: 0.2, ease: 'easeOut' },
          layout: { duration: 0.25, ease: 'easeInOut' },
        },
      },
)

/** Exit is `undefined` under reduce: AnimatePresence then removes the node on
 *  the same tick, which is what the deleted CSS kill-block used to fake. */
const exitMotion = computed(() =>
  reduceMotion.value ? undefined : { opacity: 0, y: -8, scale: 0.96, duration: 0.22, ease: 'easeIn' },
)
</script>

<template>
  <MotionConfig reduced-motion="user" :skip-animations="reduceMotion">
    <div class="mv-notify-host" aria-live="polite" aria-atomic="false">
      <div class="mv-notify-list">
        <!-- `layout` replaces the deleted CSS move-class transition: when the
             middle toast is dismissed, the ones below travel to their new slot. -->
        <AnimatePresence>
          <motion.div
            v-for="toast in toasts"
            :key="toast.id"
            v-bind="enterMotion"
            :exit="exitMotion"
            :layout="!reduceMotion"
            class="mv-toast"
            :class="`mv-toast-${toast.type}`"
          >
            <component :is="typeIcon[toast.type]" class="mv-toast-icon" :style="{ color: typeColor[toast.type] }" />
            <div class="mv-toast-body">
              <div v-if="toast.title" class="mv-toast-title">{{ toast.title }}</div>
              <div class="mv-toast-message">{{ toast.message }}</div>
            </div>
            <button
              type="button"
              class="mv-toast-close"
              :aria-label="'Dismiss'"
              @click="dismiss(toast.id)"
            >
              <PhX class="mv-toast-close-icon" />
            </button>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  </MotionConfig>
</template>

<style scoped>
.mv-notify-host {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 10002;
  pointer-events: none;
}

.mv-notify-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-end;
}

.mv-toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: 380px;
  min-width: 280px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border, #333);
  background: color-mix(in srgb, var(--surface, #1e1e1e) 85%, transparent);
  /* backdrop-filter removed for testing */
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 13px;
  line-height: 1.45;
  color: var(--text, #e0e0e0);
  position: relative;
}

.mv-toast-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  margin-top: 1px;
}

.mv-toast-body {
  flex: 1;
  min-width: 0;
}

.mv-toast-title {
  font-weight: 700;
  font-size: 13px;
  margin-bottom: 2px;
}

.mv-toast-message {
  word-break: break-word;
}

.mv-toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text2, #999);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  margin: -2px -4px 0 0;
}

.mv-toast-close:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text, #e0e0e0);
}

.mv-toast-close-icon {
  width: 14px;
  height: 14px;
}

/* Type-specific border tints */
.mv-toast-success {
  border-color: color-mix(in srgb, #34d399 40%, transparent);
}

.mv-toast-error {
  border-color: color-mix(in srgb, #ef4444 40%, transparent);
}

.mv-toast-warn {
  border-color: color-mix(in srgb, #f59e0b 40%, transparent);
}

.mv-toast-info {
  border-color: color-mix(in srgb, #6366f1 40%, transparent);
}

/* Enter / exit / reflow all live in the motion-v props above; the only
   transition left in this file is the close button's colour, gated below. */
@media (prefers-reduced-motion: reduce) {
  .mv-toast-close {
    transition: none;
  }
}
</style>
