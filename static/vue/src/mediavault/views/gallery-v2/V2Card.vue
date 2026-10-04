<template>
  <article
    class="gv2-card"
    data-testid="gv2-card"
    :data-path="item.path"
    tabindex="0"
    @click="onOpen"
    @mouseenter="onHoverIn"
    @mouseleave="onHoverOut"
  >
    <div ref="phRef" class="gv2-ph">
      <img
        v-if="!broken"
        :src="thumbUrl"
        :alt="item.name"
        loading="lazy"
        decoding="async"
        @error="onImgError"
      />
      <div v-else class="gv2-placeholder" data-testid="gv2-placeholder">
        <PhImageBroken :size="28" aria-hidden="true" />
        <span class="gv2-placeholder-name">{{ item.name }}</span>
      </div>
      <span v-if="isVideo" class="gv2-badge-video" data-testid="gv2-badge-video">
        <PhPlay :size="10" weight="fill" aria-hidden="true" />
        {{ ext.toUpperCase() }}
      </span>
      <span v-else-if="isGif" class="gv2-badge-gif" data-testid="gv2-badge-gif">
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
      <div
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
      </div>
    </div>
    <div class="gv2-meta">
      <span class="gv2-fname" data-testid="gv2-fname">{{ item.name }}</span>
    </div>
    <div
      v-if="displayTags.length > 0"
      class="gv2-btags"
      data-testid="gv2-btags"
    >
      <span
        v-for="t in displayTags"
        :key="t.tag"
        class="gv2-tag gv2-btag"
        :data-cat="t.cat"
        :style="galleryTagChipStyle(t.tag)"
      >{{ t.tag }}</span>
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

/* V2Card — gallery-v2 masonry tile. The btags row carries the full item
 * tag list; the card owns no pill. Hover photo (D-HOVER-PHOTO, legacy
 * gallery.js:540-544 image-branch parity): a photo hover layers the full
 * /api/media image over the thumb, leave drops the layer. Video hovers
 * stay with the W4-1 bridge overlay, so this card creates no photo layer
 * for video items. The layer mounts only on hover (no fetch on mount). */

const props = defineProps<{
  item: GalleryItem
  index: number
}>()

const emit = defineEmits<{
  open: [item: GalleryItem]
}>()

const { t } = useI18n()

/* W5-7 device corner icon: visible iff preset ON for the shell role
 * (top-LEFT: badges own both right corners; z4 sits above badges z2,
 * below the hover video layer z5). tabindex -1 keeps the frozen
 * keyboard model untouched (card Enter still opens, never downloads). */
const gates = useDownloadGates()
const shellRole = readShellAuth().role
const deviceOn = computed<boolean>(() => deviceDownloadEnabled(shellRole, gates.value.devicePreset))

const displayTags = computed(() => orderedGalleryTags(props.item.tags ?? ''))

/* W1-6 (D-B08): verbatim v1 builder (FlowTile.vue:80-82) — the <img> thumb
 * uses /api/thumbnail for EVERY type incl. video. /api/media stays reserved
 * for the hover photo layer below + the W4-1 hover <video> + the bridge. */
const thumbUrl = computed<string>(
  () => '/api/thumbnail?path=' + encodeURIComponent(props.item.path),
)

/* Full-size source for the hover layer (legacy MediaVaultAPI.mediaUrl). */
const fullUrl = computed<string>(
  () => '/api/media?path=' + encodeURIComponent(props.item.path),
)

/* Broken thumb -> placeholder, layout kept by the min-height box
 * (FlowTile.vue:95-99 idiom, mandatory for video too). */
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
 * The thumb stays mounted underneath until the full image fires load, so
 * slow networks never show a blank frame and the box never shifts. Video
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
.gv2-card {
  /* W1-6 (D-B09): single radius token, defined once on .gv2
   * (GalleryV2View.vue). */
  border-radius: var(--gv2-card-radius, 10px);
  overflow: hidden;
  background: var(--v2c-surface);
  border: 1px solid var(--glass-border);
  cursor: pointer;
}
.gv2-ph {
  position: relative;
  display: block;
  width: 100%;
  border-radius: var(--gv2-card-radius, 10px) var(--gv2-card-radius, 10px) 0 0;
  overflow: hidden;
  background: #0a0a14;
}
/* W2-3 badges (v1 FlowTile positions: video top-right, GIF bottom-right). */
.gv2-badge-video {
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
.gv2-badge-gif {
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
/* W5-7 device corner icon: minimal always-visible icon-button (NOT an
 * overlay — no panel, no Open, no focus layer). Top-left: both right
 * corners belong to badges. Static only (no transition/animation). */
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
.gv2-ph img {
  display: block;
  width: 100%;
  height: auto;
}
.gv2-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 120px;
  color: var(--v2c-on-surface-variant);
  background: var(--v2c-surface-container-high);
}
.gv2-placeholder-name {
  font-size: 11px;
  max-width: 90%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gv2-meta {
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.gv2-fname {
  font-size: 12px;
  color: var(--v2c-on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
/* Hover photo layer (D-HOVER-PHOTO, legacy gallery.js:540-544 image branch):
 * full /api/media image over the thumb, clicks pass through to the card.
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
.gv2-btags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 12px 12px;
}
.gv2-tag {
  font-size: 11px;
  padding: 3px 10px;
  border-radius: 9999px;
  background: var(--v2c-surface-container-high);
  color: var(--v2c-on-surface-variant);
}
</style>
