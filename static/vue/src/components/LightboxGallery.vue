<script setup lang="ts">
/**
 * LightboxGallery.vue — gallery spread viewer.
 *
 * Replaces GalleryViewer.vue with inject-based container sizing
 * (no DOM traversal hack) and emit-based navigation (no keydown listener).
 */
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick, inject } from 'vue'
import { MEDIA_URL_FN_KEY, SET_CONTAINER_SIZE_KEY, useShellState } from '../composables/useMediaUrl'
import { useViewportSize } from '../composables/useViewportSize'

/* ───────── Emits ─────────
 * page-up / page-down are emitted at navigation boundaries so the
 * parent (LightboxShell) can change the current file. */
const emit = defineEmits<{
  'page-up': []
  'page-down': []
}>()

/* ───────── Props ───────── */
const props = defineProps<{
  pageUrls: string[]
  pageTypes?: string[]
  pagePosters?: string[]
  title?: string
}>()

/* ───────── Inject ───────── */
const mediaUrlFn = inject(MEDIA_URL_FN_KEY, (path: string): string => path)
const setContainerSize = inject(SET_CONTAINER_SIZE_KEY, (_w: number, _h: number): void => {})
const { isFullscreen } = useShellState()
/* Волна F1: reactive viewport size — заменяет innerWidth/innerHeight
   в calcContainerSize (95vw / 90vh). */
const viewport = useViewportSize()

/* ───────── Types ───────── */
interface SpreadItem {
  url: string
  type?: string
  poster?: string
}

interface SpreadData {
  items: SpreadItem[]
}

/* ───────── Computed ───────── */
const isSingle = computed(() => props.pageUrls.length <= 1)

const spreads = computed<SpreadData[]>(() => {
  if (props.pageUrls.length === 0) return []

  const result: SpreadData[] = []
  const total = Math.ceil(props.pageUrls.length / 2)
  for (let s = 0; s < total; s++) {
    const start = s * 2
    const end = Math.min(start + 2, props.pageUrls.length)
    const items: SpreadItem[] = []
    for (let i = start; i < end; i++) {
      items.push({
        url: props.pageUrls[i],
        type: props.pageTypes?.[i],
        poster: props.pagePosters?.[i],
      })
    }
    result.push({ items })
  }
  return result
})

const totalSpreads = computed(() => spreads.value.length)

/* ───────── State ───────── */
const curSpread = ref(0)
const spreadRefs: Record<number, HTMLElement> = {}
const spreadOpacity = reactive<Record<number, number>>({})

function setSpreadRef(sIdx: number, el: unknown): void {
  if (el instanceof HTMLElement) {
    spreadRefs[sIdx] = el
  }
}

/* ───────── Navigation ─────────
 * Within-spread nav is internal.  At boundaries we emit
 * page-up / page-down so LightboxShell changes the file. */
function goTo(idx: number): void {
  if (idx < 0) idx = 0
  if (idx >= totalSpreads.value) idx = totalSpreads.value - 1
  curSpread.value = idx
  nextTick(() => showSpread(idx))
}

function goPrev(): void {
  if (curSpread.value > 0) {
    goTo(curSpread.value - 1)
    return
  }
  emit('page-up')
}

function goNext(): void {
  if (curSpread.value < totalSpreads.value - 1) {
    goTo(curSpread.value + 1)
    return
  }
  emit('page-down')
}

/* ───────── Image load tracking ───────── */
function showSpread(sIdx: number): void {
  const el = spreadRefs[sIdx]
  if (!el) return

  spreadOpacity[sIdx] = 0

  const imgs: HTMLImageElement[] = Array.from(el.querySelectorAll('img'))
  const need = imgs.length
  let done = 0
  let scheduled = false

  if (need === 0) {
    calcContainerSize(el)
    layoutSpread(el)
    spreadOpacity[sIdx] = 1
    return
  }

  const finalize = (): void => {
    scheduled = true
    const tryLayout = (): void => {
      calcContainerSize(el)
      requestAnimationFrame((): void => {
        layoutSpread(el)
        const allOk = imgs.every(img => !(img.complete && !img.naturalWidth))
        if (allOk) {
          spreadOpacity[sIdx] = 1
        } else {
          requestAnimationFrame(tryLayout)
        }
      })
    }
    requestAnimationFrame(tryLayout)
  }

  for (const img of imgs) {
    img.onload = () => { if (!scheduled) { done++; if (done >= need) finalize() } }
    img.onerror = () => { if (!scheduled) { done++; if (done >= need) finalize() } }
    if (img.complete) done++
  }

  if (done >= need && !scheduled) finalize()
}

/* ───────── Container sizing (replaces fitLb() DOM hack) ───────── */
function calcContainerSize(spreadEl: HTMLElement): void {
  const imgs: HTMLImageElement[] = Array.from(spreadEl.querySelectorAll('img'))
  let sumAspect = 0
  for (const img of imgs) {
    if (img.naturalWidth && img.naturalHeight) {
      sumAspect += img.naturalWidth / img.naturalHeight
    }
  }
  const maxW = viewport.width.value * 0.95
  const maxH = viewport.height.value * 0.9

  if (sumAspect <= 0) {
    setContainerSize(maxW, maxH)
    return
  }

  const boxH = Math.min(maxH, viewport.height.value * 0.9)
  let mediaW = boxH * sumAspect
  if (mediaW > maxW) {
    mediaW = maxW
  }
  setContainerSize(mediaW, boxH)
}

/* ───────── Spread layout ───────── */
function layoutSpread(spreadEl: HTMLElement): void {
  const imgs: HTMLImageElement[] = Array.from(spreadEl.querySelectorAll('img'))
  if (imgs.length === 0) return

  const availW = spreadEl.clientWidth
  const availH = spreadEl.clientHeight
  if (availW <= 0 || availH <= 0) return

  const items: Array<{ el: HTMLImageElement; iw: number; ih: number }> = []
  let sumAspect = 0

  for (const img of imgs) {
    const iw = img.naturalWidth || 100
    const ih = img.naturalHeight || 100
    if (iw <= 0 || ih <= 0) return
    sumAspect += iw / ih
    items.push({ el: img, iw, ih })
  }

  if (items.length === 0) return

  // Single image in a spread — let CSS handle it
  if (items.length === 1) {
    items[0].el.style.cssText =
      'height:100%;width:auto;object-fit:contain;flex:none;display:block;max-width:100%'
    return
  }

  // Multiple images — proportional layout from sum of aspect ratios
  const needH = Math.min(availH - 2, (availW - 4) / sumAspect)
  for (const item of items) {
    const w = needH * (item.iw / item.ih)
    item.el.style.width = w + 'px'
    item.el.style.height = needH + 'px'
    item.el.style.flex = 'none'
    item.el.style.maxWidth = 'none'
    item.el.style.maxHeight = 'none'
  }
}

/* ───────── Fullscreen (single image) ───────── */
const singleImgRef = ref<HTMLElement | null>(null)

function toggleFullscreen(): void {
  if (document.fullscreenElement) {
    document.exitFullscreen()
  } else if (singleImgRef.value) {
    singleImgRef.value.requestFullscreen()
  }
}

/* ───────── Single image load ───────── */
/**
 * The single-page mode had NO entrance at all: `<img>` appeared the frame its
 * bytes decoded. `singleLoaded` gives it the same 140ms fade the default mode
 * uses (`Lightbox.vue`'s `navFading`), and it is set on `load`/`error` — never
 * earlier — so the photograph is never held back waiting for a transition to
 * finish. Reset on every `pageUrls` change.
 */
const singleLoaded = ref(false)

function onSingleImgLoad(e: Event): void {
  singleLoaded.value = true
  const img = e.target as HTMLImageElement
  if (img.naturalWidth) {
    setContainerSize(img.naturalWidth, img.naturalHeight)
  }
}

/* ───────── Resize ───────── */
let resizeRaf: number | null = null

function onResize(): void {
  if (resizeRaf !== null) return
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null
    const el = spreadRefs[curSpread.value]
    if (!el) return
    calcContainerSize(el)
    layoutSpread(el)
  })
}

/* ───────── Watch pageUrls → reset ───────── */
watch(() => props.pageUrls, () => {
  curSpread.value = 0
  singleLoaded.value = false
  nextTick(() => showSpread(0))
})

/* ───────── Lifecycle ───────── */
onMounted(() => {
  window.addEventListener('resize', onResize)
  nextTick(() => showSpread(0))
})

onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  if (resizeRaf !== null) cancelAnimationFrame(resizeRaf)
})
</script>

<template>
  <div class="lb-gallery-viewer" :class="{ 'is-single': isSingle }">
    <!-- ─── Single image mode ─── -->
    <template v-if="isSingle && pageUrls.length === 1">
      <div
        ref="singleImgRef"
        class="gal-single"
        @dblclick="toggleFullscreen"
      >
        <template v-if="pageTypes?.[0] === 'video'">
          <video
            :src="mediaUrlFn(pageUrls[0])"
            :poster="pagePosters?.[0] ? mediaUrlFn(pagePosters[0]) : undefined"
            controls
            preload="none"
          />
        </template>
        <img
          v-else
          :src="mediaUrlFn(pageUrls[0])"
          class="gal-single-img"
          :class="{ 'is-loaded': singleLoaded }"
          alt=""
          @load="onSingleImgLoad"
          @error="singleLoaded = true"
        />
      </div>

      <!-- Navigation zones → emit page-up / page-down -->
      <div class="gal-prev-zone" @click.stop="goPrev"></div>
      <div class="gal-next-zone" @click.stop="goNext"></div>

      <!-- Fullscreen toggle -->
      <button
        class="gal-fs-btn"
        :title="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
        @click="toggleFullscreen"
      >
        <!-- CornersOut / CornersIn icon -->
        <svg
          v-if="!isFullscreen"
          width="18" height="18" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round"
        >
          <polyline points="15 3 21 3 21 9" />
          <polyline points="9 21 3 21 3 15" />
          <line x1="21" y1="3" x2="14" y2="10" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </svg>
        <svg
          v-else
          width="18" height="18" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round"
        >
          <polyline points="4 14 10 14 10 20" />
          <polyline points="20 10 14 10 14 4" />
          <line x1="14" y1="10" x2="21" y2="3" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </svg>
      </button>
    </template>

    <!-- ─── Multi-page spread mode ─── -->
    <template v-else-if="pageUrls.length > 0">
      <div
        class="gal-track"
        :style="{ transform: 'translateX(-' + (curSpread * 100) + '%)' }"
      >
        <div
          v-for="(spread, sIdx) in spreads"
          :key="sIdx"
          :ref="(el) => setSpreadRef(sIdx, el)"
          class="gal-spread"
          :style="{ opacity: spreadOpacity[sIdx] ?? 0 }"
        >
          <template v-for="(item, iIdx) in spread.items" :key="iIdx">
            <video
              v-if="item.type === 'video'"
              :src="mediaUrlFn(item.url)"
              :poster="item.poster ? mediaUrlFn(item.poster) : undefined"
              controls
              preload="none"
            />
            <img v-else :src="mediaUrlFn(item.url)" loading="eager" />
          </template>
        </div>
      </div>

      <!-- Navigation zones -->
      <div
        v-if="totalSpreads > 1"
        class="gal-prev-zone"
        @click.stop="goPrev"
      ></div>
      <div
        v-if="totalSpreads > 1"
        class="gal-next-zone"
        @click.stop="goNext"
      ></div>

      <!-- Spread counter -->
      <div v-if="totalSpreads > 1" class="gal-counter">
        {{ curSpread + 1 }} / {{ totalSpreads }}
      </div>
    </template>

    <!-- ─── Empty state ─── -->
    <div v-else class="gal-empty">
      <span class="gal-empty-text">No pages</span>
    </div>
  </div>
</template>

<style scoped>
/* ─── Root ─── */
.lb-gallery-viewer {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* ─── Single image mode ─── */
.gal-single {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.gal-single img,
.gal-single video {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  display: block;
}

.gal-single-img {
  cursor: zoom-in;
  /* The entrance: 140ms, opacity plus 0.6% of the image's own size, exactly the
     default mode's swap (`Lightbox.vue`, "THE PHOTO SWAP"). It starts on `load`,
     so the frame the pixels exist is the frame the fade starts — never before. */
  opacity: 0;
  transform: scale(0.994);
  transition:
    opacity 140ms ease-out,
    transform 140ms ease-out;
}

.gal-single-img.is-loaded {
  opacity: 1;
  transform: none;
}

.gal-fs-btn {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 10;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  border: none;
  background: rgba(0, 0, 0, 0.35);
  color: rgba(255, 255, 255, 0.8);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  transition: background 0.15s;
}

.gal-fs-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
}

/* ─── Spread track ─── */
.gal-track {
  display: flex;
  height: 100%;
  /* 180ms, not 250: the spread steps aside on the same beat the incoming one
     fades in, so a page turn reads as one movement instead of a slide plus a
     pop. No overshoot — the curve is the standard decelerate. */
  transition: transform 180ms cubic-bezier(0.4, 0, 0.2, 1);
}

.gal-spread {
  flex: 0 0 100%;
  height: 100%;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  /* A spread is revealed by `showSpread()` only once its images are decoded; the
     old code assigned `opacity: 1` with no transition, so a page turn used to
     POP. 140ms matches the default mode's swap. */
  transition: opacity 140ms ease-out;
}

@media (prefers-reduced-motion: reduce) {
  .gal-track,
  .gal-spread,
  .gal-single-img {
    transition: none;
  }
}

.gal-spread img,
.gal-spread video {
  max-height: 100%;
  max-width: calc(50% - 2px);
  object-fit: contain;
  flex: none;
  display: block;
}

/* ─── Navigation zones ─── */
.gal-prev-zone {
  position: absolute;
  left: 0;
  top: 0;
  width: 33%;
  height: 100%;
  cursor: w-resize;
  z-index: 2;
}

.gal-next-zone {
  position: absolute;
  right: 0;
  top: 0;
  width: 33%;
  height: 100%;
  cursor: e-resize;
  z-index: 2;
}

/* ─── Spread counter ─── */
.gal-counter {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  padding: 3px 10px;
  border-radius: 10px;
  font-size: 12px;
  pointer-events: none;
  z-index: 5;
}

/* ─── Empty state ─── */
.gal-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.gal-empty-text {
  color: rgba(255, 255, 255, 0.35);
  font-size: 14px;
}
</style>
