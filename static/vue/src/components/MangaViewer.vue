<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'

const props = defineProps<{
  pageUrls: string[]
  pageTypes?: string[]
  pagePosters?: string[]
  title?: string
  initialSpread?: number
}>()

const emit = defineEmits<{
  zoom: [pages: string[], curSpread: number, totalSpreads: number]
}>()

const CHUNK = 10
const totalPages = computed(() => props.pageUrls.length)
const totalSpreads = computed(() => Math.ceil(totalPages.value / 2))
const currentSpread = ref(props.initialSpread ?? 0)
const loadedUpTo = ref(0)

interface SpreadPage {
  url: string
  type: string | undefined
  poster: string | undefined
}

interface Spread {
  pages: SpreadPage[]
}

const spreads = ref<Spread[]>([])

function loadSpreads(): void {
  if (loadedUpTo.value >= totalPages.value) return
  const start = loadedUpTo.value
  const count = Math.min(CHUNK, totalPages.value - loadedUpTo.value)
  const newSpreads: Spread[] = []
  for (let i = 0; i < count; i += 2) {
    const spreadPages: SpreadPage[] = []
    const idx1 = start + i
    if (idx1 < totalPages.value) {
      spreadPages.push({
        url: props.pageUrls[idx1],
        type: props.pageTypes?.[idx1],
        poster: props.pagePosters?.[idx1],
      })
    }
    const idx2 = start + i + 1
    if (idx2 < totalPages.value) {
      spreadPages.push({
        url: props.pageUrls[idx2],
        type: props.pageTypes?.[idx2],
        poster: props.pagePosters?.[idx2],
      })
    }
    newSpreads.push({ pages: spreadPages })
  }
  spreads.value.push(...newSpreads)
  loadedUpTo.value = start + count
}

function goToSpread(idx: number): void {
  if (totalSpreads.value <= 0) return
  if (idx < 0) idx = 0
  if (idx >= totalSpreads.value) idx = totalSpreads.value - 1
  if (idx === currentSpread.value) return
  currentSpread.value = idx
  if (loadedUpTo.value < totalPages.value && currentSpread.value >= Math.floor(loadedUpTo.value / 2) - 2) {
    loadSpreads()
  }
}

const counterLabel = computed(() => {
  if (totalPages.value === 0) return ''
  const pageStart = currentSpread.value * 2 + 1
  const pageEnd = Math.min(pageStart + 1, totalPages.value)
  return pageStart === pageEnd
    ? `${pageStart} / ${totalPages.value}`
    : `${pageStart}-${pageEnd} / ${totalPages.value}`
})

function kbHandler(e: KeyboardEvent): void {
  if (e.key === 'PageUp') {
    e.preventDefault()
    goToSpread(currentSpread.value - 1)
  }
  if (e.key === 'PageDown') {
    e.preventDefault()
    goToSpread(currentSpread.value + 1)
  }
}

onMounted(() => {
  loadSpreads()
  // Auto-load more if initial spread is near the loaded boundary
  if (loadedUpTo.value < totalPages.value && currentSpread.value >= Math.floor(loadedUpTo.value / 2) - 2) {
    loadSpreads()
  }
  document.addEventListener('keydown', kbHandler)
})

onUnmounted(() => {
  document.removeEventListener('keydown', kbHandler)
})

function prev(): void {
  goToSpread(currentSpread.value - 1)
}

function next(): void {
  goToSpread(currentSpread.value + 1)
}

function onZoom(): void {
  emit('zoom', props.pageUrls, currentSpread.value, totalSpreads.value)
}
</script>

<template>
  <div class="lb-manga-viewer">
    <div
      class="manga-track"
      :style="{ transform: `translateX(-${currentSpread * 100}%)` }"
    >
      <div
        v-for="(spread, i) in spreads"
        :key="i"
        class="manga-spread"
      >
        <template v-for="(page, j) in spread.pages" :key="j">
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
            loading="lazy"
            alt=""
            class="manga-page"
          />
        </template>
      </div>
    </div>
    <button
      class="manga-nav manga-prev"
      @click="prev"
      aria-label="Previous spread"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M15 18l-6-6 6-6"/></svg>
    </button>
    <button
      class="manga-nav manga-next"
      @click="next"
      aria-label="Next spread"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M9 18l6-6-6-6"/></svg>
    </button>
    <button
      class="manga-nav manga-zoom"
      @click="onZoom"
      aria-label="Zoom"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/></svg>
    </button>
    <span v-if="totalPages > 0" class="manga-counter">{{ counterLabel }}</span>
  </div>
</template>

<style scoped>
.lb-manga-viewer {
  width: 100%;
  height: 100%;
  position: relative;
  display: flex;
  overflow: hidden;
}

.manga-track {
  display: flex;
  height: 100%;
  gap: 3px;
  transition: transform .25s cubic-bezier(.4, 0, .2, 1);
}

.manga-spread {
  flex: 0 0 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 3px;
}

.manga-page {
  min-width: 0;
  height: 100%;
  width: auto;
  max-width: calc(50% - 2px);
  object-fit: contain;
  border-radius: 2px;
}

.manga-nav {
  position: absolute;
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
  left: 8px;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  border-radius: 50%;
}

.manga-next {
  top: 50%;
  right: 8px;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  border-radius: 50%;
}

.manga-zoom {
  bottom: 12px;
  left: 50%;
  transform: translateX(calc(-50% + 60px));
  width: 36px;
  height: 36px;
  border-radius: 50%;
}

.manga-counter {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  background: rgba(0, 0, 0, .7);
  color: #fff;
  padding: 4px 14px;
  border-radius: 12px;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
}
</style>
