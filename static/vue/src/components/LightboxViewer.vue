<script setup lang="ts">
/**
 * LightboxViewer — Single image/video viewer.
 *
 * Renders <video> with controls or <img> for a single file.
 * Emits 'media-loaded' with natural dimensions so LightboxShell can
 * set the container size. Does NOT register fullscreenchange —
 * LightboxShell owns the single handler. Basic CSS-scale zoom only;
 * fullscreen spread zoom belongs in LightboxZoom.
 */

import { ref, computed, inject } from 'vue'
import { MEDIA_URL_FN_KEY, SET_CONTAINER_SIZE_KEY } from '../composables/useMediaUrl'

defineOptions({ name: 'LightboxViewer' })

/** Minimal file interface for the viewer */
interface ViewerFile {
  path?: string
  name?: string
  tags?: string
  [key: string]: unknown
}

/* ───────── Props ───────── */

const props = defineProps<{
  file: ViewerFile
  isVideo: boolean
  onDownload: () => void
  onOpenSource: () => void
  isVideoFullscreen?: boolean
}>()

/* ───────── Emits ───────── */

const emit = defineEmits<{
  'media-loaded': [payload: { width: number; height: number }]
}>()

/* ───────── Injections ───────── */

const _mediaUrlFn = inject(MEDIA_URL_FN_KEY, null)
const setContainerSize = inject(SET_CONTAINER_SIZE_KEY, null)

/* ───────── Media URL resolver ───────── */

const resolveUrl = _mediaUrlFn || ((path: string): string => {
  if (!path?.trim()) return ''
  if (path.startsWith('/api/')) return path
  if (path.startsWith('http://') || path.startsWith('https://')) return path
  const b = (window as any).CONFIG?.cacheBuster
  return '/api/media?path=' + encodeURIComponent(path) + (b ? '&cb=' + b : '')
})

const mediaUrl = computed(() => (props.file?.path ? resolveUrl(props.file.path) : ''))

/* ───────── State ───────── */

const hasError = ref(false)
const mediaLoaded = ref(false)
const zoomLevel = ref(1)
const videoRef = ref<HTMLVideoElement | null>(null)
const imgRef = ref<HTMLImageElement | null>(null)

/* ───────── Zoom (CSS scale only — no fullscreen) ───────── */

const zoomTransform = computed(() => `scale(${zoomLevel.value})`)

function zoomIn(): void {
  zoomLevel.value = Math.min(10, zoomLevel.value * 1.4)
}

function zoomOut(): void {
  zoomLevel.value = Math.max(0.3, zoomLevel.value / 1.4)
}

function resetZoom(): void {
  zoomLevel.value = 1
}

/* ───────── Image handlers ───────── */

function onImgLoad(e: Event): void {
  const img = e.target as HTMLImageElement
  if (!img?.isConnected) return
  hasError.value = false
  mediaLoaded.value = true
  const { naturalWidth: w, naturalHeight: h } = img
  if (w && h) {
    emit('media-loaded', { width: w, height: h })
    setContainerSize?.(w, h)
  }
}

function onImgError(): void {
  hasError.value = true
  mediaLoaded.value = false
}

/* ───────── Video handlers ───────── */

function onVideoLoaded(e: Event): void {
  const video = e.target as HTMLVideoElement
  hasError.value = false
  mediaLoaded.value = true
  video.play().catch(() => {})
  if (video.videoWidth && video.videoHeight) {
    emit('media-loaded', { width: video.videoWidth, height: video.videoHeight })
    setContainerSize?.(video.videoWidth, video.videoHeight)
  }
}

function onVideoError(): void {
  hasError.value = true
  mediaLoaded.value = false
}
</script>

<template>
  <div class="lbv-root">
    <!-- Error fallback -->
    <div v-if="hasError" class="lbv-error">
      <span class="lbv-error-icon">⚠</span>
      <span>Failed to load media</span>
    </div>

    <!-- Video -->
    <video
      v-else-if="isVideo && mediaUrl"
      ref="videoRef"
      :src="mediaUrl"
      controls
      autoplay
      class="lbv-media lbv-video"
      :class="{ 'lbv-fullscreen-video': isVideoFullscreen }"
      preload="metadata"
      @loadeddata="onVideoLoaded"
      @error="onVideoError"
    ></video>

    <!-- Image -->
    <img
      v-else-if="!isVideo && mediaUrl"
      ref="imgRef"
      :src="mediaUrl"
      class="lbv-media lbv-img"
      :style="{ transform: zoomTransform }"
      alt=""
      @load="onImgLoad"
      @error="onImgError"
    />

    <!-- Toolbar -->
    <div v-if="mediaUrl && !hasError" class="lbv-toolbar">
      <!-- Zoom controls (image only) -->
      <template v-if="!isVideo">
        <button class="lbv-btn" title="Zoom in" @click="zoomIn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <path d="M12 5v14M5 12h14"/>
          </svg>
        </button>
        <button class="lbv-btn" title="Zoom out" @click="zoomOut">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <path d="M5 12h14"/>
          </svg>
        </button>
        <button class="lbv-btn" title="Reset zoom" @click="resetZoom">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <path d="M1 4v6h6M23 20v-6h-6"/>
            <path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/>
          </svg>
        </button>
        <span class="lbv-zoom-label">{{ Math.round(zoomLevel * 100) }}%</span>
      </template>

      <!-- Action buttons -->
      <button v-if="onDownload" class="lbv-btn" title="Download" @click="onDownload">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>
        </svg>
      </button>
      <button v-if="onOpenSource" class="lbv-btn" title="Open source" @click="onOpenSource">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/>
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.lbv-root {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* ── Media ── */

.lbv-media {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.lbv-video {
  width: auto;
  height: auto;
}

.lbv-img {
  transition: transform 0.2s ease;
}

/* ── Error ── */

.lbv-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: #aaa;
  font-size: 14px;
  padding: 40px;
  user-select: none;
}

.lbv-error-icon {
  font-size: 20px;
}

/* ── Toolbar ── */

.lbv-toolbar {
  position: absolute;
  bottom: 8px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  pointer-events: auto;
  z-index: 10;
}

.lbv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #ddd;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.lbv-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
}

.lbv-btn:active {
  background: rgba(255, 255, 255, 0.25);
}

.lbv-zoom-label {
  color: #bbb;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  min-width: 32px;
  text-align: center;
  user-select: none;
}
</style>
