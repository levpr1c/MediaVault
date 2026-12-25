<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AnimatePresence, motion, useReducedMotion } from 'motion-v'
import {
  PhMagnifyingGlassPlus, PhMinus, PhPlus,
  PhRectangle, PhArrowSquareOut,
  PhSpeakerSimpleHigh, PhSpeakerSimpleSlash, PhCornersIn, PhCornersOut,
  PhPause, PhPlay,
} from '@phosphor-icons/vue'
import { consumeToolbarFlip, rememberToolbarRect } from '../shared/viewer/toolbarFlip'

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
  /**
   * `document.fullscreenElement` exists. Drives the corners icon ONLY — the
   * host owns the state (`document.fullscreenElement` is the truth, and
   * `fullscreenchange` is the event that reports it).
   */
  isFullscreen: boolean
  videoPlaying: boolean
  isVideoFullscreen: boolean
  videoCurrentTime: number
  videoDuration: number
  videoVolume: number
  /** Bumped by the host when the mute button should draw attention (a masked
   *  video was just revealed, or the session's first video opened). */
  muteHintTick?: number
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
  'fullscreen-toggle': []
  'download': [file: Record<string, unknown>]
  'open-source': []
  'video-toggle-play': []
  'video-toggle-fullscreen': []
  'video-seek': [value: number]
  'video-volume': [value: number]
}>()

/* ───────── Helpers ───────── */

const p = () => props.prefix || 'lb'

function formatTime(s: number): string {
  if (!s || !isFinite(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

/* ───────── Mute state ───────── */

/**
 * MUTED IS NOT THIS COMPONENT'S DECISION. The host owns it, as
 * `videoVolume === 0` (see the state block in `Lightbox.vue`): videos open
 * silent, every file change resets it to 0, and only a reader press changes
 * it. Deriving the icon instead of keeping a local boolean is what makes the
 * reset VISIBLE — the old local `isMuted` stayed `false` while the host's
 * volume was 0, so the first silent video showed a "sound is on" speaker.
 *
 * `prevVolume` is the one thing that survives: it remembers how loud the
 * reader likes it, so unmuting restores that level. Loudness persists, silence
 * does not.
 */
const isMuted = computed(() => props.videoVolume <= 0)
const prevVolume = ref(1)

function toggleMute(): void {
  if (isMuted.value) {
    // Never restore 0 — that would emit "unmute" and change nothing.
    emit('video-volume', prevVolume.value > 0 ? prevVolume.value : 1)
  } else {
    prevVolume.value = props.videoVolume
    emit('video-volume', 0)
  }
}

/* ───────── Volume popup (hover-open, 1.5s autohide) ───────── */

const volOpen = ref(false)
let volTimer: ReturnType<typeof setTimeout> | null = null

/** Project idiom (PageFilmstrip): motion-v useReducedMotion, springs collapse
 *  to duration-0, initial skipped so the popup renders finished. */
const reduceMotion = useReducedMotion()

const volTransition = computed<Record<string, unknown>>(() =>
  reduceMotion.value
    ? { duration: 0 }
    : { type: 'spring', stiffness: 420, damping: 30 },
)

const volInitial = computed(() =>
  reduceMotion.value ? false : { opacity: 0, y: 8 },
)

function openVol(): void {
  if (volTimer) {
    clearTimeout(volTimer)
    volTimer = null
  }
  volOpen.value = true
}

function scheduleVolClose(): void {
  if (volTimer) clearTimeout(volTimer)
  volTimer = setTimeout(() => {
    volOpen.value = false
    volTimer = null
  }, 1500)
}

/* ───────── "The sound is off" hint ───────── */

/**
 * Two beats of blink + scale ON THE MUTE BUTTON ITSELF, because the button is
 * the thing the reader has to press: the animation points at the control, it
 * does not decorate the frame with a badge, a toast or a caption. 2 × 220ms =
 * 440ms total (keyframes `lb-vol-hint` below). Both halves of the reduced-
 * motion gate are real:
 *   1. JS — under `prefers-reduced-motion: reduce` the class is never applied,
 *   2. CSS — a `@media (prefers-reduced-motion: reduce)` block neutralises the
 *      animation as well, so a stale class cannot animate anyone either.
 * The tick is a nonce shared across instances (`lastHintTick` is module-
 * scoped): entering zoom swaps the toolbar component, and without it the new
 * instance would replay a hint that already played.
 */
const HINT_MS = 440
let lastHintTick = 0

const hintActive = ref(false)
let hintTimer: ReturnType<typeof setTimeout> | null = null

function clearHint(): void {
  if (hintTimer) {
    clearTimeout(hintTimer)
    hintTimer = null
  }
  hintActive.value = false
}

watch(
  () => props.muteHintTick ?? 0,
  (tick) => {
    if (tick <= lastHintTick) return
    lastHintTick = tick
    if (reduceMotion.value) return
    clearHint()
    hintActive.value = true
    hintTimer = setTimeout(clearHint, HINT_MS)
  },
  { immediate: true },
)

/* ───────── Toolbar swap FLIP (normal ↔ zoom overlay) ─────────
 * The host swaps between two toolbar instances when zoom opens/closes. The
 * outgoing instance leaves its measured rect; the incoming one animates from
 * that rect to its own with transform only (motion-v). Reduced motion skips the
 * hand-off entirely and renders the toolbar in its final place. */
const toolbarRef = ref<unknown>(null)
function ownToolbarElement(): HTMLElement | null {
  const raw: unknown = toolbarRef.value
  if (raw instanceof HTMLElement) return raw
  const el = (raw as { $el?: unknown } | null)?.$el
  if (el instanceof HTMLElement) return el
  // Fallback only when the component ref is unavailable.
  return document.getElementById(p() + 'Toolbar')
}

const flipState = ref({ x: 0, y: 0, scaleX: 1, scaleY: 1 })
const flipTransition = ref<Record<string, unknown>>({ duration: 0 })

onMounted(() => {
  const el = ownToolbarElement()
  const flip = el ? consumeToolbarFlip(p(), el.getBoundingClientRect()) : null
  if (reduceMotion.value || !flip) return
  flipState.value = { x: flip.x, y: flip.y, scaleX: flip.scaleX, scaleY: flip.scaleY }
  flipTransition.value = { duration: 0 }
  nextTick(() => {
    requestAnimationFrame(() => {
      flipTransition.value = { duration: 0.26, ease: [0.22, 1, 0.36, 1] }
      flipState.value = { x: 0, y: 0, scaleX: 1, scaleY: 1 }
    })
  })
})

onBeforeUnmount(() => {
  if (!reduceMotion.value) {
    rememberToolbarRect(p(), ownToolbarElement()?.getBoundingClientRect() ?? null)
  }
  if (volTimer) {
    clearTimeout(volTimer)
    volTimer = null
  }
  if (hintTimer) {
    clearTimeout(hintTimer)
    hintTimer = null
  }
})
</script>

<template>
  <motion.div
    ref="toolbarRef"
    :id="p() + 'Toolbar'"
    class="lightbox-toolbar lb-toolbar-motion"
    :class="{
      'lb-toolbar-hidden': toolbarHidden || !mediaLoaded,
      'lb-video-toolbar': isVideo,
      'lb-zoom-toolbar': isZoomed,
    }"
    :style="{
      top: toolbarPos.top,
      left: toolbarPos.left,
      bottom: toolbarPos.bottom,
      translate: toolbarPos.translate,
    }"
    :initial="false"
    :animate="flipState"
    :transition="flipTransition"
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
      <!--
        FULLSCREEN — the door to the keyboard map (2026-11-22). The owner gated
        navigation on «только в полноэкранном режиме», and until this button a
        plain photo had no way in: only the video branch and `LightboxGallery`'s
        single-image mode ever called `requestFullscreen`, so `isFullscreen` was
        permanently false for a gallery photo and the map was unreachable for the
        one case the type-ahead was asked for.
      -->
      <button
        :id="p() + 'FullscreenBtn'"
        :title="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
        @click="emit('fullscreen-toggle')"
      >
        <PhCornersIn v-if="isFullscreen" :size="18" weight="bold" />
        <PhCornersOut v-else :size="18" weight="bold" />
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
      <div
        class="lb-video-volume-wrap"
        @mouseenter="openVol"
        @mouseleave="scheduleVolClose"
      >
        <button
          class="lb-vol-btn"
          :class="{ 'lb-vol-btn--hint': hintActive }"
          @click.stop="toggleMute"
          :title="isMuted ? 'Unmute' : 'Mute'"
          :aria-label="isMuted ? 'Unmute' : 'Mute'"
          :aria-pressed="isMuted ? 'false' : 'true'"
          :data-muted="isMuted ? 'true' : 'false'"
          data-testid="lb-mute"
        >
          <PhSpeakerSimpleSlash v-if="isMuted" :size="16" weight="bold" />
          <PhSpeakerSimpleHigh v-else :size="16" weight="bold" />
        </button>
        <AnimatePresence>
          <motion.div
            v-if="volOpen"
            class="lb-volume-popup"
            :initial="volInitial"
            :animate="{ opacity: 1, y: 0 }"
            :exit="{ opacity: 0, y: 6 }"
            :transition="volTransition"
          >
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              :value="videoVolume"
              @input="emit('video-volume', parseFloat(($event.target as HTMLInputElement).value))"
              class="lb-volume-slider"
            />
          </motion.div>
        </AnimatePresence>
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

  </motion.div>
</template>

<style scoped>
.lb-toolbar-sep {
  display: inline-block;
  width: 1px;
  height: 18px;
  background: var(--ob-rule-soft, rgba(255, 255, 255, 0.15));
  flex-shrink: 0;
}

.lb-video-seek {
  -webkit-appearance: none; appearance: none;
  height: 4px; background: rgba(255,255,255,0.2); border-radius: 2px;
  cursor: pointer; flex-grow: 1; flex-shrink: 1; min-width: 0;
}

/* The video toolbar shrink-wraps its content (absolute, no width in the
 * host), so flex-grow has nothing to fill until the bar itself stretches.
 * Scoped to this component's root: beats the host max-width without touching
 * Lightbox.vue. 100% tracks the media box (the host clips anything wider via
 * overflow:hidden on .lightbox-content); the cap keeps ultra-wide media at a
 * sane control width. min() keeps it responsive with no media query. The
 * doubled class outranks the host's tied-specificity rule (later bundle). */
.lightbox-toolbar.lb-video-toolbar.lb-video-toolbar {
  width: 100%;
  max-width: min(760px, 92vw);
}

.lb-volume-slider {
  -webkit-appearance: none; appearance: none;
  height: 4px; background: rgba(255,255,255,0.2); border-radius: 2px;
  cursor: pointer; min-width: 60px;
}

.lb-video-volume-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* Volume popup: narrow dark column above the mute button (toolbar
 * aesthetic), centered over the 24px button (40px popup -> right:-8px);
 * right-anchored so motion's y-transform never fights a centering offset. */
.lb-volume-popup {
  position: absolute;
  bottom: calc(100% + 8px);
  right: -8px;
  padding: 12px 8px;
  background: var(--ob-well, rgba(0,0,0,.85));
  border: var(--ob-lb-toolbar-border, 1px solid rgba(255,255,255,.15));
  border-radius: 8px;
  box-shadow: var(--ob-lb-shadow, 4px 20px rgba(0,0,0,.4));
}

/* Vertical scale: modern cross-browser idiom (rtl puts 0 at the bottom,
 * value grows upward). Input box carries hit area; the visible 4px bar
 * lives on the track pseudos. Contract unchanged: 0..1 step 0.05. */
.lb-volume-popup .lb-volume-slider {
  display: block;
  writing-mode: vertical-lr;
  direction: rtl;
  width: 24px;
  height: 96px;
  min-width: 0;
  background: transparent;
}

.lb-volume-popup .lb-volume-slider::-webkit-slider-runnable-track {
  width: 4px;
  background: rgba(255,255,255,0.2);
  border-radius: 2px;
}

.lb-volume-popup .lb-volume-slider::-moz-range-track {
  width: 4px;
  background: rgba(255,255,255,0.2);
  border-radius: 2px;
}

.lb-vol-btn {
  background: none;
  border: none;
  color: var(--ob-muted, rgba(255,255,255,.8));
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
  background: var(--ob-raise, rgba(255,255,255,.12));
  color: var(--ob-ink-bright, #fff);
}

/* «The sound is off» hint: two beats of blink + scale on the button itself.
 * 220ms per beat, 2 iterations = 440ms (HINT_MS in the script keeps the
 * class-removal timer in step with this). `transform-origin: center` reuses
 * the 24px hit box, so the pulse grows around a control that does not move —
 * nothing in the toolbar is reflowed. Motion is opt-out twice: the class is
 * never applied under reduce (JS), and this block's reduced-motion twin
 * neutralises it anyway. */
@keyframes lb-vol-hint {
  0%   { transform: scale(1);    background: rgba(255,255,255,0);    color: rgba(255,255,255,.8); }
  45%  { transform: scale(1.28); background: rgba(255,255,255,.22);  color: #fff; }
  100% { transform: scale(1);    background: rgba(255,255,255,0);    color: rgba(255,255,255,.8); }
}

.lb-vol-btn--hint {
  animation: lb-vol-hint 220ms ease-in-out 2;
  transform-origin: center;
  will-change: transform;
}

@media (prefers-reduced-motion: reduce) {
  .lb-vol-btn--hint {
    animation: none;
    transform: none;
  }
}

.lb-video-seek::-webkit-slider-thumb, .lb-volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none; width: 12px; height: 12px;
  border-radius: 50%; background: #fff; border: none;
}

.lb-video-seek::-moz-range-thumb, .lb-volume-slider::-moz-range-thumb {
  width: 12px; height: 12px; border-radius: 50%; background: #fff; border: none;
}

@media (prefers-reduced-motion: reduce) {
  .lb-vol-btn { transition: none; }
}
</style>
