<script setup lang="ts">
/**
 * LightboxZoom — Fullscreen spread zoom overlay.
 *
 * Full-viewport overlay with navigation. Close emits `close` to parent.
 * LightboxShell owns the Escape dispatch.
 */

import { computed, inject, ref, watch } from 'vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'
import { useZoomPan } from '../composables/useZoomPan'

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

const emit = defineEmits<{
  'close': []
}>()

const mediaUrlFn = inject(MEDIA_URL_FN_KEY) || ((p: string) => p)

/* ─── Zoom + pan (manga/gallery fullscreen) ─── */
const areaRef = ref<HTMLElement | null>(null)
const spreadRef = ref<HTMLElement | null>(null)
const { scale, x, y, zoomIn, zoomOut, reset, onWheel, onPointerDown, onPointerMove, onPointerUp, isDragging } =
  useZoomPan(areaRef, spreadRef)

const spreadStyle = computed(() => ({
  transform: `translate(${x.value}px, ${y.value}px) scale(${scale.value})`,
}))

// New spread → fresh zoom state (scale 1, centered) — never carry a pan/zoom
// from the previous spread into the next one.
watch(() => props.currentSpread, () => reset())

// Ignore drag start on nav/zoom/close buttons (they are children of .manga-area)
function onAreaPointerDown(e: PointerEvent): void {
  if ((e.target as HTMLElement).closest('button')) return
  onPointerDown(e)
}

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
</script>

<template>
  <div
    class="manga-area"
    ref="areaRef"
    @wheel.prevent="onWheel"
    @pointerdown="onAreaPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @dblclick="reset"
  >
    <div
      class="manga-spread"
      ref="spreadRef"
      :class="{ 'no-transition': isDragging }"
      :style="spreadStyle"
      v-if="currentSpreadData"
    >
      <template v-for="(page, j) in currentSpreadData.pages" :key="j">
        <video
          v-if="page.type === 'video'"
          :src="mediaUrlFn(page.url)"
          :poster="page.poster ? mediaUrlFn(page.poster) : ''"
          controls
          preload="none"
          class="manga-page"
        ></video>
        <img
          v-else
          :src="mediaUrlFn(page.url)"
          alt=""
          class="manga-page"
        />
      </template>
    </div>

    <div class="manga-zoom-toolbar">
      <button class="manga-zoom-btn manga-zoom-minus" @click="zoomOut" aria-label="Zoom out">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
          <path d="M5 12h14"/>
        </svg>
      </button>
      <button class="manga-zoom-btn manga-zoom-reset" @click="reset" aria-label="Reset zoom">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
          <rect x="4" y="4" width="16" height="16" rx="2"/>
        </svg>
      </button>
      <button class="manga-zoom-btn manga-zoom-plus" @click="zoomIn" aria-label="Zoom in">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
          <path d="M12 5v14M5 12h14"/>
        </svg>
      </button>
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
      @click="$emit('close')"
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
  width: max-content;
  max-width: 92vw;
  max-height: 88vh;
  box-sizing: border-box;
  transform-origin: center center;
  transition: transform .15s ease;
}

.manga-spread.no-transition {
  transition: none;
}

.manga-zoom-toolbar {
  position: fixed;
  top: 16px;
  left: 16px;
  z-index: 20;
  display: flex;
  gap: 4px;
  background: rgba(0, 0, 0, .5);
  padding: 4px;
  border-radius: 22px;
}

.manga-zoom-btn {
  width: 34px;
  height: 34px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background .15s;
}

.manga-zoom-btn:hover {
  background: rgba(255, 255, 255, .2);
}

.manga-page {
  min-width: 0;
  max-height: 88vh;
  width: auto;
  max-width: 46vw;
  height: auto;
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
