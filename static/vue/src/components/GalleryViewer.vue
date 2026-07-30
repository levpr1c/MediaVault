<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted, nextTick } from 'vue'

/* ───────── Props ───────── */
const props = defineProps<{
  pageUrls: string[]
  pageTypes?: string[]
  pagePosters?: string[]
  galleryType?: string
}>()

/* ───────── Types ───────── */
interface SpreadItem {
  url: string
  type?: string
  poster?: string
}

interface SpreadData {
  items: SpreadItem[]
}

/* ───────── Computed spreads ───────── */
const spreads = computed<SpreadData[]>(() => {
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

/* ───────── Navigation ───────── */
function goTo(idx: number): void {
  if (idx < 0) idx = 0
  if (idx >= totalSpreads.value) idx = totalSpreads.value - 1
  curSpread.value = idx
  nextTick(() => showSpread(idx))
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
    fitLb()
    layoutCurrentSpread()
    spreadOpacity[sIdx] = 1
    return
  }

  const onDone = (): void => {
    if (scheduled) return
    done++
    if (done >= need) {
      scheduled = true
      const tryLayout = (): void => {
        fitLb()
        requestAnimationFrame((): void => {
          layoutCurrentSpread()
          let allOk = true
          for (const img of imgs) {
            if (img.complete && !img.naturalWidth) {
              allOk = false
              break
            }
          }
          if (allOk) {
            spreadOpacity[sIdx] = 1
          } else {
            requestAnimationFrame(tryLayout)
          }
        })
      }
      requestAnimationFrame(tryLayout)
    }
  }

  for (const img of imgs) {
    img.onload = onDone
    img.onerror = onDone
    if (img.complete) done++
  }

  if (done >= need && !scheduled) {
    scheduled = true
    const tryLayout = (): void => {
      fitLb()
      requestAnimationFrame((): void => {
        layoutCurrentSpread()
        let allOk = true
        for (const img of imgs) {
          if (img.complete && !img.naturalWidth) {
            allOk = false
            break
          }
        }
        if (allOk) {
          spreadOpacity[sIdx] = 1
        } else {
          requestAnimationFrame(tryLayout)
        }
      })
    }
    requestAnimationFrame(tryLayout)
  }
}

/* ───────── Layout ───────── */
function fitLb(): void {
  const el = spreadRefs[curSpread.value]
  if (!el) return
  const imgs: HTMLImageElement[] = Array.from(el.querySelectorAll('img'))
  let sumAspect = 0
  for (const img of imgs) {
    if (img.naturalWidth && img.naturalHeight) {
      sumAspect += img.naturalWidth / img.naturalHeight
    }
  }
  if (sumAspect <= 0) return

  const boxH = window.innerHeight * 0.9
  const mediaW = boxH * sumAspect

  // Find .lightbox-content via DOM traversal (no lb._el() legacy API)
  let parent: HTMLElement | null = el
  while (parent && !parent.classList.contains('lightbox-content')) {
    parent = parent.parentElement
  }
  if (!parent) {
    parent = document.querySelector('.lightbox-content') as HTMLElement | null
  }
  if (parent) {
    parent.style.width = mediaW + 'px'
    parent.style.height = boxH + 'px'
  }
}

function layoutCurrentSpread(): void {
  const el = spreadRefs[curSpread.value]
  if (!el) return
  const imgs: HTMLImageElement[] = Array.from(el.querySelectorAll('img'))
  if (imgs.length === 0) return

  const availW = el.clientWidth
  const availH = el.clientHeight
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

  // Single image: let CSS handle it
  if (items.length === 1) {
    items[0].el.style.cssText =
      'height:100%;width:auto;object-fit:contain;flex:none;display:block;max-width:100%'
    return
  }

  // Multiple images: proportional layout using sum of aspect ratios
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

/* ───────── Event handlers ───────── */
function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'PageUp' && curSpread.value > 0) {
    e.preventDefault()
    e.stopImmediatePropagation()
    goTo(curSpread.value - 1)
    return
  }
  if (e.key === 'PageDown' && curSpread.value < totalSpreads.value - 1) {
    e.preventDefault()
    e.stopImmediatePropagation()
    goTo(curSpread.value + 1)
    return
  }
}

function onResize(): void {
  fitLb()
  layoutCurrentSpread()
}

/* ───────── Lifecycle ───────── */
onMounted(() => {
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('resize', onResize)
  nextTick(() => showSpread(0))
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <div class="lb-gallery-viewer">
    <div class="gal-track" :style="{ transform: `translateX(-${curSpread * 100}%)` }">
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
            :src="item.url"
            :poster="item.poster || ''"
            controls
            preload="none"
          />
          <img v-else :src="item.url" loading="eager" />
        </template>
      </div>
    </div>

    <div
      v-if="totalSpreads > 1"
      class="gal-prev-zone"
      @click.stop="goTo(curSpread - 1)"
    ></div>
    <div
      v-if="totalSpreads > 1"
      class="gal-next-zone"
      @click.stop="goTo(curSpread + 1)"
    ></div>

    <div v-if="totalSpreads > 1" class="gal-counter">
      {{ curSpread + 1 }} / {{ totalSpreads }}
    </div>
  </div>
</template>

<style scoped>
.lb-gallery-viewer {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.gal-track {
  display: flex;
  height: 100%;
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.gal-spread {
  flex: 0 0 100%;
  height: 100%;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

.gal-spread img,
.gal-spread video {
  max-height: 100%;
  max-width: calc(50% - 2px);
  object-fit: contain;
  flex: none;
  display: block;
}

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
</style>
