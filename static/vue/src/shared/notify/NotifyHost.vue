<script setup lang="ts">
import { PhCheckCircle, PhXCircle, PhWarning, PhInfo, PhX } from '@phosphor-icons/vue'
import { useNotify } from './useNotify'

const { toasts, dismiss } = useNotify()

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
</script>

<template>
  <div class="mv-notify-host" aria-live="polite" aria-atomic="false">
    <TransitionGroup
      tag="div"
      name="mv-toast"
      class="mv-notify-list"
    >
      <div
        v-for="toast in toasts"
        :key="toast.id"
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
      </div>
    </TransitionGroup>
  </div>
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
  font-family: var(--font, 'IBM Plex Sans', sans-serif);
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

/* Enter / exit animations */
.mv-toast-enter-active {
  animation: mv-toast-in 0.35s cubic-bezier(0.16, 1, 0.3, 1),
            mv-prismatic-glow 1.2s ease-out 0.2s forwards;
}

.mv-toast-leave-active {
  animation: mv-toast-out 0.4s ease forwards,
            mv-prismatic-glow-out 0.4s ease forwards;
}

.mv-toast-move {
  transition: transform 0.25s ease;
}

/* Reduced motion */
@media (prefers-reduced-motion: reduce) {
  .mv-toast-enter-active,
  .mv-toast-leave-active,
  .mv-toast-move {
    animation: none !important;
    transition: none !important;
  }
}
</style>

<!-- Unscoped: Vue 3 scoped styles break @keyframes name matching -->
<style>
@keyframes mv-toast-in {
  from {
    opacity: 0;
    transform: translateY(12px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes mv-toast-out {
  from {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  to {
    opacity: 0;
    transform: translateY(-8px) scale(0.96);
  }
}

@keyframes mv-prismatic-glow {
  0% {
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5),
                0 0 30px rgba(200, 170, 115, 0.65),
                0 0 50px rgba(185, 131, 0, 0.45),
                0 0 60px rgba(99, 102, 241, 0.4),
                0 0 75px rgba(168, 85, 247, 0.3),
                inset 0 0 16px rgba(168, 85, 247, 0.2);
  }
  100% {
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  }
}

@keyframes mv-prismatic-glow-out {
  0% {
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5),
                0 0 25px rgba(200, 170, 115, 0.55),
                0 0 40px rgba(185, 131, 0, 0.35),
                0 0 50px rgba(99, 102, 241, 0.35);
  }
  100% {
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  }
}
</style>
