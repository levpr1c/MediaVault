<script setup lang="ts">
import { ref, computed, watch, inject } from 'vue'
import { MEDIA_URL_FN_KEY } from '../composables/useMediaUrl'

const props = defineProps<{
  pageUrls: string[]
  pageTypes?: string[]
  pagePosters?: string[]
  title?: string
}>()

const emit = defineEmits<{
  'page-up': []
  'page-down': []
  'toggle-zoom': []
  'toggle-help': []
  'update:current-spread': [value: number]
  'media-loaded': []
  'media-error': []
}>()

const mediaUrlFn = inject(MEDIA_URL_FN_KEY) || ((p: string) => p)

const CHUNK = 10
const totalPages = computed(() => props.pageUrls.length)
const totalSpreads = computed(() => Math.ceil(totalPages.value / 2))
const currentSpread = ref(0)
const loadedUpTo = ref(0)
const loading = ref(false)

// Б1: loadedSet — развороты, чей preload уже завершился (onload/onerror/таймаут).
// Навигация к готовому развороту мгновенная и без шиммера.
const loadedSet = new Set<number>()
// Б1: защита от дублей — не более одного in-flight preload на разворот.
const inFlight = new Set<number>()
const noop = (): void => {}

interface SpreadPage {
  url: string
  type: string | undefined
  poster: string | undefined
}

interface Spread {
  pages: SpreadPage[]
}

const spreads = ref<Spread[]>([])

// ─── Волна B: media-loaded/media-error эмиты + spreadMedia счётчик ───
// Видео-страницы (preload="none") считаются загруженными сразу на mount —
// постер/контролы видимы, реальная загрузка идёт по требованию. Картинки
// досчитываются по @load/@error. flush:'post' — счётчик инициализируется
// ПОСЛЕ рендера, но ДО браузерных load-событий (тесты триггерят их руками).
const spreadMedia = ref<{ total: number; settled: number; errored: number } | null>(null)
let mediaEmittedForSpread = false
let lastSpreadSig = ''

function maybeEmitMediaSettled(): void {
  const c = spreadMedia.value
  if (!c || mediaEmittedForSpread || c.settled < c.total) return
  mediaEmittedForSpread = true
  if (c.errored > 0) emit('media-error')
  else emit('media-loaded')
}

function onPageMediaLoad(): void {
  const c = spreadMedia.value
  if (!c || c.settled >= c.total) return
  c.settled++
  maybeEmitMediaSettled()
}

function onPageMediaError(): void {
  const c = spreadMedia.value
  if (!c || c.settled >= c.total) return
  c.settled++
  c.errored++
  maybeEmitMediaSettled()
}

// Пересчёт счётчика при смене разворота/списка. lastSpreadSig дедуплицирует
// повторные срабатывания на ТОМ ЖЕ развороте (loadSpreads догружает следующие
// спреды, не меняя текущий) — иначе сброс mediaEmittedForSpread дал бы
// двойной media-loaded, а пересчёт settled обнулил бы уже загруженные img.
watch([currentSpread, spreads], () => {
  const spread = spreads.value[currentSpread.value]
  if (!spread) {
    spreadMedia.value = null
    lastSpreadSig = ''
    return
  }
  const sig = `${currentSpread.value}|${spread.pages.map(p => p.url).join('~')}`
  if (sig === lastSpreadSig) return
  lastSpreadSig = sig
  let settled = 0
  for (const page of spread.pages) {
    if (page.type === 'video') settled++
  }
  spreadMedia.value = { total: spread.pages.length, settled, errored: 0 }
  mediaEmittedForSpread = false
  maybeEmitMediaSettled()
}, { flush: 'post' })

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

// CRITICAL: watch pageUrls for async updates (JoyReactor), NOT onMounted
watch(() => props.pageUrls, () => {
  currentSpread.value = 0
  loadedUpTo.value = 0
  spreads.value = []
  loadSpreads()
}, { immediate: true })

// Б1: после смены текущего разворота — фоновая подгрузка следующего
// (fire-and-forget: навигация никогда не ждёт сеть)
watch(() => currentSpread.value, () => {
  preloadSpread(currentSpread.value + 1).catch(noop)
}, { immediate: true })

function goToSpread(idx: number): void {
  if (totalSpreads.value <= 0) return
  if (idx < 0) idx = 0
  if (idx >= totalSpreads.value) idx = totalSpreads.value - 1
  if (idx === currentSpread.value) return
  currentSpread.value = idx
  emit('update:current-spread', currentSpread.value)
  if (loadedUpTo.value < totalPages.value && currentSpread.value >= Math.floor(loadedUpTo.value / 2) - 2) {
    loadSpreads()
  }
}

// Б1: preloadSpread ждёт onload/onerror ВСЕХ страниц целевого разворота
// (10s race-protected таймаут, Promise.allSettled), но никогда не блокирует
// навигацию — вызывается fire-and-forget из watch/prev/nextSpread.
async function preloadSpread(idx: number): Promise<void> {
  const spread = spreads.value[idx]
  if (!spread || loadedSet.has(idx) || inFlight.has(idx)) return
  inFlight.add(idx)
  const load = (src: string) => new Promise<HTMLImageElement | null>(res => {
    const img = new Image()
    const t = setTimeout(() => res(null), 10000)
    img.onload = () => { clearTimeout(t); res(img) }
    img.onerror = () => { clearTimeout(t); res(null) }
    img.src = src
  })
  try {
    await Promise.allSettled(
      spread.pages
        .filter(page => page.type !== 'video')
        .map(page => load(mediaUrlFn(page.url)))
    )
  } finally {
    inFlight.delete(idx)
    loadedSet.add(idx)
    // текущий разворот готов → снимаем шиммер
    if (currentSpread.value === idx) loading.value = false
  }
}

// Б1: навигация мгновенная — goToSpread сразу, preload НЕ блокирует.
// Шиммер (loading) — только фолбэк, пока целевой разворот ещё не готов.
async function prevSpread(): Promise<void> {
  const target = currentSpread.value - 1
  if (target < 0) return
  if (!loadedSet.has(target)) {
    loading.value = true
    preloadSpread(target).catch(noop)
  } else {
    loading.value = false
  }
  goToSpread(target)
}

async function nextSpread(): Promise<void> {
  const target = currentSpread.value + 1
  if (target >= totalSpreads.value) return
  if (!loadedSet.has(target)) {
    loading.value = true
    preloadSpread(target).catch(noop)
  } else {
    loading.value = false
  }
  goToSpread(target)
}

function toggleZoom(): void {
  emit('toggle-zoom')
}

defineExpose({ prevSpread, nextSpread, spreadMedia })

const counterLabel = computed(() => {
  if (totalPages.value === 0) return ''
  const pageStart = currentSpread.value * 2 + 1
  const pageEnd = Math.min(pageStart + 1, totalPages.value)
  return pageStart === pageEnd
    ? `${pageStart} / ${totalPages.value}`
    : `${pageStart}-${pageEnd} / ${totalPages.value}`
})

const currentSpreadData = computed(() => {
  if (spreads.value.length === 0 || currentSpread.value < 0) return null
  return spreads.value[currentSpread.value] ?? null
})

function prev(): void {
  prevSpread()
}

function next(): void {
  nextSpread()
}

</script>

<template>
  <div class="lb-manga-viewer">
    <div class="manga-area">
      <div v-if="spreads.length" class="manga-spread" :class="{ 'manga-loading': loading }" :key="currentSpread">
        <template v-for="(page, j) in spreads[currentSpread]?.pages ?? []" :key="j">
          <video
            v-if="page.type === 'video'"
            :src="mediaUrlFn(page.url)"
            :poster="page.poster ? mediaUrlFn(page.poster) : ''"
            controls
            preload="none"
            class="manga-page"
            @loadeddata="onPageMediaLoad"
            @error="onPageMediaError"
          ></video>
          <img
            v-else
            :src="mediaUrlFn(page.url)"
            loading="lazy"
            alt=""
            class="manga-page"
            @load="onPageMediaLoad"
            @error="onPageMediaError"
          />
        </template>
      </div>
    </div>
    <button
      class="manga-nav manga-prev"
      @click.stop="prev"
      aria-label="Previous spread"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M15 18l-6-6 6-6"/></svg>
    </button>
    <button
      class="manga-nav manga-next"
      @click.stop="next"
      aria-label="Next spread"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M9 18l6-6-6-6"/></svg>
    </button>
    <span v-if="totalPages > 0" class="manga-counter">{{ counterLabel }}</span>
    <button
      v-if="totalPages > 0"
      class="manga-zoom-btn"
      title="Fullscreen spread"
      @click.stop="toggleZoom"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <circle cx="11" cy="11" r="8"/>
        <path d="M21 21l-4.35-4.35"/>
        <path d="M8 11h6"/>
      </svg>
    </button>
    <button
      class="manga-help-btn"
      title="Keyboard shortcuts"
      @click.stop="$emit('toggle-help')"
    >?</button>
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

.manga-area {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Волна C: плавное появление/гашение glow при входе/выходе из manga-loading */
  transition: background .4s ease, box-shadow .4s ease;
}

.manga-spread {
  width: 100%;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 3px;
  animation: lbSpreadFade 250ms ease;
}

/* Б1: subtle shimmer overlay while the target spread's photos load */
.manga-loading {
  position: relative;
}

.manga-loading::after {
  content: '';
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, .35);
  animation: lbMangaShimmer 800ms ease-in-out infinite alternate;
  pointer-events: none;
}

@keyframes lbMangaShimmer {
  from { opacity: .2; }
  to { opacity: .6; }
}

/* Волна C: акцентное свечение области манги, пока целевой разворот грузится
   (дополняет тёмный shimmer — не ломает его) */
.manga-area:has(.manga-loading) {
  background: var(--accent-glow);
  box-shadow: inset 0 0 80px var(--accent-glow);
}

@keyframes lbSpreadFade {
  from { opacity: 0; }
  to { opacity: 1; }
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

/* ─── Zoom button ─── */
.manga-zoom-btn {
  position: absolute;
  bottom: 12px;
  right: 12px;
  z-index: 10;
  background: rgba(0, 0, 0, .5);
  border: 1px solid rgba(255, 255, 255, .15);
  color: rgba(255, 255, 255, .85);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  transition: background .15s, border-color .15s;
}

.manga-zoom-btn:hover {
  background: rgba(255, 255, 255, .15);
  border-color: rgba(255, 255, 255, .3);
  color: #fff;
}

.manga-help-btn {
  position: absolute;
  bottom: 12px;
  right: 52px;
  z-index: 10;
  background: rgba(0, 0, 0, .5);
  border: 1px solid rgba(255, 255, 255, .15);
  color: rgba(255, 255, 255, .85);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  font-size: 16px;
  font-weight: 700;
  transition: background .15s, border-color .15s;
}

.manga-help-btn:hover {
  background: rgba(255, 255, 255, .15);
  border-color: rgba(255, 255, 255, .3);
  color: #fff;
}
</style>
