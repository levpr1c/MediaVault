<script setup lang="ts">
import { ref } from 'vue'
import {
  PhMagnifyingGlassPlus, PhMinus, PhPlus,
  PhRectangle, PhArrowSquareOut,
  PhSpeakerSimpleHigh, PhSpeakerSimpleSlash, PhCornersIn, PhCornersOut,
  PhPause, PhPlay,
} from '@phosphor-icons/vue'

import { useShellState } from '../composables/useMediaUrl'

/* ───────── Props ───────── */

const props = defineProps<{
  prefix?: string
  isVideo: boolean
  zoomPercent: string
  positionText: string
  slideshowActive: boolean
  toolbarPos: Record<string, string>
  toolbarHidden: boolean
  mediaLoaded: boolean
  isZoomed: boolean
  showOpenSource: boolean
  videoPlaying: boolean
  isVideoFullscreen: boolean
  videoCurrentTime: number
  videoDuration: number
  videoVolume: number
  currentFile?: { path?: string; [key: string]: unknown } | null
  downloadLabelFn?: ((file: Record<string, unknown>) => string) | null
}>()

/* ───────── Emits ───────── */

const emit = defineEmits<{
  'zoom-toggle': []
  'zoom-in': []
  'zoom-out': []
  'zoom-reset': []
  'slideshow-toggle': []
  'download': [file: Record<string, unknown>]
  'open-source': []
  'video-toggle-play': []
  'video-toggle-fullscreen': []
  'video-seek': [value: number]
  'video-volume': [value: number]
}>()

/* ───────── Manga mode guard ───────── */

const { mangaMode } = useShellState()

/* ───────── Helpers ───────── */

const p = () => props.prefix || 'lb'

function formatTime(s: number): string {
  if (!s || !isFinite(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

/* ───────── Mute state ───────── */

const isMuted = ref(false)
const prevVolume = ref(1)

function toggleMute(): void {
  if (isMuted.value) {
    isMuted.value = false
    emit('video-volume', prevVolume.value)
  } else {
    isMuted.value = true
    prevVolume.value = props.videoVolume
    emit('video-volume', 0)
  }
}
</script>

<template>
  <div
    v-if="!mangaMode || isZoomed"
    :id="p() + 'Toolbar'"
    class="lightbox-toolbar"
    :class="{
      'lb-toolbar-hidden': toolbarHidden || !mediaLoaded,
      'lb-video-toolbar': isVideo,
      'lb-zoom-toolbar': isZoomed,
    }"
    :style="{
      top: toolbarPos.top,
      left: toolbarPos.left,
      bottom: toolbarPos.bottom,
      transform: toolbarPos.transform,
    }"
  >
    <!-- Non-video toolbar: zoom, position, slideshow, open source -->
    <template v-if="!isVideo">
      <button @click="emit('zoom-toggle')" title="Zoom">
        <PhMagnifyingGlassPlus :size="18" weight="bold" />
      </button>
      <button :id="p() + 'ZoomOutBtn'" title="Zoom Out" @click="emit('zoom-out')">
        <PhMinus :size="18" weight="bold" />
      </button>
      <span class="zoom-level" :id="p() + 'ZoomLevel'">{{ zoomPercent }}</span>
      <span class="lb-pos" :id="p() + 'Position'">{{ positionText }}</span>
      <button :id="p() + 'ZoomInBtn'" title="Zoom In" @click="emit('zoom-in')">
        <PhPlus :size="18" weight="bold" />
      </button>
      <button :id="p() + 'ZoomResetBtn'" title="Reset Zoom" @click="emit('zoom-reset')">
        <PhRectangle :size="18" weight="bold" />
      </button>
      <button
        v-if="showOpenSource"
        :id="p() + 'OpenSourceBtn'"
        title="Open source"
        @click="emit('open-source')"
      >
        <PhArrowSquareOut :size="18" weight="bold" />
      </button>
      <button
        @click="emit('slideshow-toggle')"
        :title="slideshowActive ? 'Stop Slideshow' : 'Start Slideshow'"
      >
        <PhPause v-if="slideshowActive" :size="18" weight="bold" />
        <PhPlay v-else :size="18" weight="bold" />
      </button>
    </template>

    <!-- Video toolbar: fullscreen, play/pause, seek, volume, position, open source -->
    <template v-else>
      <button class="lb-video-btn" @click="emit('video-toggle-fullscreen')" title="Fullscreen">
        <PhCornersIn v-if="isVideoFullscreen" :size="18" weight="bold" />
        <PhCornersOut v-else :size="18" weight="bold" />
      </button>
      <button
        class="lb-video-btn"
        @click="emit('video-toggle-play')"
        :title="videoPlaying ? 'Pause' : 'Play'"
      >
        <PhPause v-if="videoPlaying" :size="18" weight="bold" />
        <PhPlay v-else :size="18" weight="bold" />
      </button>
      <span class="zoom-level">{{ formatTime(videoCurrentTime) }} / {{ formatTime(videoDuration) }}</span>
      <input
        type="range"
        min="0"
        :max="videoDuration || 0"
        step="0.1"
        :value="videoCurrentTime"
        @input="emit('video-seek', parseFloat(($event.target as HTMLInputElement).value))"
        class="lb-video-seek"
      />
      <div class="lb-video-volume-wrap">
        <button class="lb-vol-btn" @click.stop="toggleMute" :title="isMuted ? 'Unmute' : 'Mute'">
          <PhSpeakerSimpleSlash v-if="isMuted" :size="16" weight="bold" />
          <PhSpeakerSimpleHigh v-else :size="16" weight="bold" />
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          :value="videoVolume"
          @input="emit('video-volume', parseFloat(($event.target as HTMLInputElement).value))"
          class="lb-volume-slider"
        />
      </div>
      <span class="lb-pos" :id="p() + 'Position'">{{ positionText }}</span>
      <button
        v-if="showOpenSource"
        :id="p() + 'OpenSourceBtn'"
        title="Open source"
        @click="emit('open-source')"
      >
        <PhArrowSquareOut :size="18" weight="bold" />
      </button>
    </template>

  </div>
</template>

<style scoped>
.lb-toolbar-sep {
  display: inline-block;
  width: 1px;
  height: 18px;
  background: rgba(255, 255, 255, 0.15);
  flex-shrink: 0;
}

.lb-video-seek {
  -webkit-appearance: none; appearance: none;
  height: 4px; background: rgba(255,255,255,0.2); border-radius: 2px;
  cursor: pointer; min-width: 60px;
}

.lb-volume-slider {
  -webkit-appearance: none; appearance: none;
  height: 4px; background: rgba(255,255,255,0.2); border-radius: 2px;
  cursor: pointer; min-width: 60px;
}

.lb-video-volume-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.lb-vol-btn {
  background: none;
  border: none;
  color: rgba(255,255,255,.8);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 4px;
  transition: background .15s, color .15s;
}

.lb-vol-btn:hover {
  background: rgba(255,255,255,.12);
  color: #fff;
}

.lb-video-seek::-webkit-slider-thumb, .lb-volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none; width: 12px; height: 12px;
  border-radius: 50%; background: #fff; border: none;
}

.lb-video-seek::-moz-range-thumb, .lb-volume-slider::-moz-range-thumb {
  width: 12px; height: 12px; border-radius: 50%; background: #fff; border: none;
}
</style>
