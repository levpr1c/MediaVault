<script setup lang="ts">
/**
 * LightboxZoom — Fullscreen spread zoom overlay.
 *
 * Dispatches requestFullscreen on mount, exitFullscreen on close.
 * Does NOT listen to fullscreenchange — LightboxShell owns that.
 * Escape handling: browser exits fullscreen natively; LightboxShell
 * checks document.fullscreenElement and guards against double-close.
 */

import { ref, onMounted, computed, type ComputedRef } from 'vue'

export interface SpreadPage {
  url: string
  type?: string
  poster?: string
}

export interface Spread {
  pages: SpreadPage[]
}

const props = defineProps<{
  spreads: Spread[]
  currentSpread: number
  onNavigate: (dir: number) => void
}>()

const mangaArea = ref<HTMLElement | null>(null)

const currentSpreadData = computed(() => props.spreads[props.currentSpread])

const totalSpreads = computed(() => props.spreads.length)

const counterLabel = computed(() => {
  if (totalSpreads.value === 0) return ''
  return `${props.currentSpread + 1} / ${totalSpreads.value}`
})

function prev(): void {
  props.onNavigate(-1)
}

function next(): void {
  props.onNavigate(1)
}

function close(): void {
  document.exitFullscreen()
}

onMounted(() => {
  const el = mangaArea.value
  if (el) {
    el.requestFullscreen()
  }
})
</script>

<template>
  <div ref="mangaArea" class="manga-area">
    <div class="manga-spread" v-if="currentSpreadData">
      <template v-for="(page, j) in currentSpreadData.pages" :key="j">
        <video
          v-if="page.type === 'video'"
          :src="page.url"
          :poster="page.poster ?? ''"
          controls
          preload="none"
          class="manga-page"
        ></video>
        <img
          v-else
          :src="page.url"
          alt=""
          class="manga-page"
        />
      </template>
    </div>

    <button
      class="manga-nav manga-prev"
      @click="prev"
      aria-label="Previous spread"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
        <path d="M15 18l-6-6 6-6"/>
      </svg>
    </button>

    <button
      class="manga-nav manga-next"
      @click="next"
      aria-label="Next spread"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
        <path d="M9 18l6-6-6-6"/>
      </svg>
    </button>

    <button
      class="manga-nav manga-close"
      @click="close"
      aria-label="Close zoom"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
        <path d="M18 6L6 18M6 6l12 12"/>
      </svg>
    </button>

    <span v-if="counterLabel" class="manga-counter">{{ counterLabel }}</span>
  </div>
</template>

<style scoped>
.manga-area {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: #000;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.manga-spread {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 100%;
  padding: 8px;
  box-sizing: border-box;
}

.manga-page {
  min-width: 0;
  height: 100%;
  width: auto;
  max-width: calc(50% - 4px);
  object-fit: contain;
  border-radius: 2px;
}

.manga-nav {
  position: fixed;
  z-index: 10;
  background: rgba(0, 0, 0, .5);
  border: none;
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background .15s;
}

.manga-nav:hover {
  background: rgba(0, 0, 0, .8);
}

.manga-prev {
  top: 50%;
  left: 16px;
  transform: translateY(-50%);
  width: 44px;
  height: 44px;
  border-radius: 50%;
}

.manga-next {
  top: 50%;
  right: 16px;
  transform: translateY(-50%);
  width: 44px;
  height: 44px;
  border-radius: 50%;
}

.manga-close {
  top: 16px;
  right: 16px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
}

.manga-counter {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  background: rgba(0, 0, 0, .7);
  color: #fff;
  padding: 6px 18px;
  border-radius: 14px;
  font-size: 14px;
  font-weight: 600;
  pointer-events: none;
}
</style>
