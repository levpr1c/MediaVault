<template>
  <!-- Bento tile: ФИКСИРОВАННАЯ высота (--bento-row) + единственный превью-слой
    с object-fit: cover + meta-колонка. Размытого blur-фона нет: фото-зона
    залита кропом по центру, поэтому letterbox-полос не бывает by design.
    Btags row carries the full item tag list; the tile owns no pill. -->
  <article
    class="gv2-bento-card"
    data-testid="gv2-bento-card"
    :data-path="item.path"
    :tabindex="0"
    role="listitem"
    :aria-label="item.name"
    @click="onOpen"
    @mouseenter="onHoverIn"
    @mouseleave="onHoverOut"
  >
    <span class="gv2-bento-ph" data-testid="gv2-bento-ph">
      <img
        v-if="!broken"
        class="gv2-bento-main"
        data-testid="gv2-bento-main"
        :src="thumbUrl"
        :alt="item.name"
        loading="lazy"
        @error="onImgError"
      />
      <span v-else class="gv2-placeholder" data-testid="gv2-placeholder">
        <PhImageBroken :size="28" aria-hidden="true" />
        <span class="gv2-placeholder-name">{{ item.name }}</span>
      </span>
      <span v-if="isVideo" class="gv2-bento-badge-video" data-testid="gv2-bento-badge-video">
        <PhPlay :size="10" weight="fill" aria-hidden="true" />
        {{ ext.toUpperCase() }}
      </span>
      <span v-else-if="isGif" class="gv2-bento-badge-gif" data-testid="gv2-bento-badge-gif">
        GIF
      </span>
      <a
        v-if="deviceOn"
        :href="fullUrl"
        download
        tabindex="-1"
        class="gv2-dl"
        data-testid="gv2-download"
        :aria-label="t('mv.gallery.tileDownload')"
        @click.stop
      >
        <PhDownloadSimple :size="14" aria-hidden="true" />
      </a>
      <span
        v-if="photoFull"
        class="gv-photo-preview"
        data-testid="gv2-photo-preview"
      >
        <img
          ref="fullImg"
          :src="fullUrl"
          alt=""
          aria-hidden="true"
          @load="onFullLoad"
          @error="onFullError"
        />
      </span>
    </span>
    <div class="gv2-bento-meta">
      <div class="gv2-bento-mrow">
        <span class="gv2-bento-fname" data-testid="gv2-bento-fname">{{ item.name }}</span>
      </div>
      <div
        v-if="displayTags.length > 0"
        class="gv2-bento-btags"
        data-testid="gv2-bento-btags"
      >
        <span
          v-for="t in displayTags"
          :key="t.tag"
          class="gv2-bento-chip"
          :data-cat="t.cat"
          :style="galleryTagChipStyle(t.tag)"
        >{{ t.tag }}</span>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhDownloadSimple, PhImageBroken, PhPlay } from '@phosphor-icons/vue'
import type { GalleryItem } from '../../stores/useGallery'
import { deviceDownloadEnabled, readShellAuth, useDownloadGates } from '../../utils/shellAuth'
import {
  galleryTagChipStyle,
  orderedGalleryTags,
} from '../../components/gallery/useLightboxBridge'
import { isMetaTag } from '../../components/gallery/galleryTags'

/* Bento tile: ФИКСИРОВАННАЯ высота + один превью-слой с cover + meta-колонка.
 * Размытый bg-fill удалён: при фиксированной высоте плитки единственный
 * способ залить фото-зону без полос — кроп по центру, а он и есть cover.
 * Btags row carries the full item tag list; the tile owns no pill. Hover
 * photo (D-HOVER-PHOTO, legacy gallery.js:540-544 image-branch parity):
 * a photo hover layers the full /api/media image over the zone, leave
 * drops the layer. Video hovers stay with the W4-1 bridge overlay. */

const props = defineProps<{
  item: GalleryItem
}>()

const emit = defineEmits<{
  open: [item: GalleryItem]
}>()

const { t } = useI18n()

/* W5-7 device corner icon (V2Card twin: top-left, z4, preset-gated, tabindex -1). */
const gates = useDownloadGates()
const shellRole = readShellAuth().role
const deviceOn = computed<boolean>(() => deviceDownloadEnabled(shellRole, gates.value.devicePreset))

/* META-теги (`photo`, `animated`, `video`…) в чипы не идут: в живом корпусе
   2728 из 2832 строк не имеют содержательных тегов, то есть чип `photo`
   висел бы под именем почти у каждой карточки. То же, что делает
   contentTags() для плитки V3Tile; здесь фильтруем результат
   orderedGalleryTags, а НЕ подменяем функцию — подмена потеряла бы
   группировку по категориям и порядок вывода. */
const displayTags = computed(() =>
  orderedGalleryTags(props.item.tags ?? '').filter((t) => !isMetaTag(t.tag)),
)

/* W1-6 (D-B08): один /api/thumbnail <img> для КАЖДОГО типа, видео включительно.
 * Раньше превью дублировалось (bg + main на одном URL) — второй слой жил
 * ради blur-заливки полос contain, которой больше нет. /api/media остаётся
 * зарезервирован под hover-слой ниже + W4-1 hover <video>. */
const thumbUrl = computed<string>(
  () => '/api/thumbnail?path=' + encodeURIComponent(props.item.path),
)

/* Full-size source for the hover layer (legacy MediaVaultAPI.mediaUrl). */
const fullUrl = computed<string>(
  () => '/api/media?path=' + encodeURIComponent(props.item.path),
)

/* Broken thumb -> placeholder (FlowTile.vue:95-99 idiom, video included):
 * error on the single img flips it to the placeholder below. */
const broken = ref(false)
function onImgError(): void {
  broken.value = true
}

/* W2-3: badges mirror the v1 decision tree verbatim (FlowTile.vue:64-78):
 * ext first, item.type as fallback. */
const ext = computed<string>(() =>
  (props.item.name || '').split('.').pop()?.toLowerCase() ?? '',
)

const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'avi', 'mkv']

const isVideo = computed<boolean>(
  () =>
    VIDEO_EXTS.includes(ext.value) ||
    (props.item.type || '').toLowerCase().includes('video'),
)
const isGif = computed<boolean>(
  () => ext.value === 'gif' || (props.item.type || '').toLowerCase() === 'gif',
)

function onOpen(): void {
  emit('open', props.item)
}

/* Hover photo layer (D-HOVER-PHOTO + W5-hover-instant): card-local,
 * declarative (v-if), torn down on leave and on unmount by construction.
 * The thumbs stay mounted underneath until the full image fires load, so
 * slow networks never show a blank frame and the zone never shifts. Video
 * never layers here; GIF follows the legacy image branch like any other
 * photo. A full-load error keeps the thumb and flags the card, so later
 * hovers never retry a dead fetch. The reveal is a plain opacity flip on
 * the load event — zero animation (no rAF fade, no CSS transition), so the
 * Motion sweep stays green. */
const fullImg = ref<HTMLImageElement | null>(null)
const photoFull = ref(false)
const photoFailed = ref(false)

function onFullLoad(): void {
  if (!photoFull.value || photoFailed.value) return
  const img = fullImg.value
  if (img) img.style.opacity = '1'
}

function onFullError(): void {
  photoFailed.value = true
  photoFull.value = false
}

function onHoverIn(): void {
  if (isVideo.value || broken.value || photoFailed.value || photoFull.value) return
  photoFull.value = true
}

function onHoverOut(): void {
  photoFull.value = false
}

onBeforeUnmount(() => {
  photoFull.value = false
})
</script>

<style scoped>
.gv2-bento-card {
  margin: 0;
  display: flex;
  flex-direction: column;
  /* ФИКСИРОВАННАЯ высота плитки (решение пользователя): высота = шаг
   * плотности из BENTO_DENSITY, тот же var, что и высота ряда грида, —
   * поэтому трек `minmax(var(--bento-row), auto)` в V2BentoGrid.vue всегда
   * сходится с плиткой и ряд не прыгает. Фолбэк 230px = пара M.
   * Раньше высоты не было ни у плитки, ни у фото-зоны: contain держал
   * превью по своей высоте, и плитки в ряду были разной высоты — это и
   * было «плитка рвётся». box-sizing: border-box приходит глобально из
   * mediavault/style.css, поэтому 1px рамка входит в высоту. */
  height: var(--bento-row, 230px);
  /* W1-6 (D-B09): single radius token, defined once on .gv2
   * (GalleryV2View.vue). */
  border-radius: var(--gv2-card-radius, 10px);
  overflow: hidden;
  background: var(--v2c-surface);
  border: 1px solid var(--glass-border);
  cursor: pointer;
}
.gv2-bento-card:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--v2c-primary-container);
}
/* Photo zone: NO frame border, no blur, no backdrop-эффектов (DESIGN.md §6 —
 * тест-владелец FlowGrid.test.ts:72/:284 гоняет их отсутствие по сырому
 * исходнику, поэтому слово «backdrop» в этом файле вообще не пишется).
 * Заливку края в край обеспечивает object-fit: cover единственного
 * .gv2-bento-main, а overflow: clip держит кроп внутри и оставляет зону
 * нескроллируемой (никакой hidden-ловушки для фокуса). Зона не владеет
 * своим углом — скругление даёт клип корня карточки. */
.gv2-bento-ph {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  min-height: 0;
  overflow: clip;
  background: #0a0a14;
}
/* W2-3 badges (v1 FlowTile positions: video top-right, GIF bottom-right). */
.gv2-bento-badge-video {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}
.gv2-bento-badge-gif {
  position: absolute;
  z-index: 2;
  bottom: 6px;
  right: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}
/* W5-7 device corner icon (V2Card twin: top-left, z4, preset-gated). Static only. */
.gv2-dl {
  position: absolute;
  z-index: 4;
  top: 6px;
  left: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}
.gv2-dl:hover {
  background: var(--v2c-primary);
}
/* Единственный превью-слой: cover ОБЯЗАТЕЛЕН, contain здесь был дефектом.
 * /api/thumbnail цент-кропит всё, что вне AR [9/21, 21/9]
 * (config.py:148 + thumbnail.py:78-87), поэтому соотношение ОТДАВАЕМОГО
 * превью не равно соотношению оригинала: 16 строк корпуса живут вне этого
 * окна. С contain такие плитки не заполняли фото-зону и тянули её высоту;
 * с cover зона всегда залита, а кроп по центру предсказуем. */
.gv2-bento-main {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.gv2-placeholder {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  /* Пол 120px из v2-эпохи contain убран: он мог пережить высоту фото-зоны
   * в плотном ряду. Зона центрирует содержимое сама. */
  min-height: 0;
  padding: 8px;
  color: var(--v2c-on-surface-variant);
}
.gv2-placeholder-name {
  font-size: 11px;
  max-width: 90%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Meta column: mrow (fname) stacked over the btags preview.
 * flex: none — колонка НИКОГДА не растягивается и не сжимается, всю
 * оставшуюся высоту забирает фото-зона. Это делает разбиение плитки
 * детерминированным при фиксированной высоте; клип корня карточки
 * (`overflow: hidden`) страхует случай, когда мета-колонка выше плитки. */
.gv2-bento-meta {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 10px 12px;
  background: var(--v2c-surface-container-high);
}
.gv2-bento-mrow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gv2-bento-fname {
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
/* Hover photo layer (D-HOVER-PHOTO, legacy gallery.js:540-544 image branch):
 * full /api/media image over the zone, clicks pass through to the card.
 * Motion-free by construction (no transition/animation on this selector). */
.gv-photo-preview {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background: #000;
}
.gv-photo-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  opacity: 0;
}
.gv2-bento-btags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.gv2-bento-chip {
  font-size: 11px;
  padding: 3px 10px;
  border-radius: 9999px;
  background: var(--v2c-surface-container-high);
  color: var(--v2c-on-surface-variant);
}
</style>
