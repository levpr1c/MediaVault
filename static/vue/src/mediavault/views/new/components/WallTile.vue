<script setup lang="ts">
/**
 * One post on the mixed wall.
 *
 * ── WHAT A TILE SHOWS, AND WHAT IT REFUSES TO SHOW ─────────────────────────
 * The picture, the source it came from (a merged wall is unreadable without it),
 * the post's date or «дата неизвестна», «уже у тебя» when it is in the library,
 * and — under the photograph — its tags. Nothing else: no score (the wall contract
 * has none), no AI badge (nobody classified somebody else's post), no dimensions
 * (the payload does not carry them).
 *
 * ── WHY THE PICTURE IS THE DOOR AND EVERY OTHER CONTROL IS A SIBLING ───────
 * The tile's media box is a real `<button>` (open the viewer). The download button
 * and the tag chips are therefore SIBLINGS of it, never children: a `<button>`
 * inside a `<button>` is invalid HTML and the inner control loses its own tab
 * stop. This is the gallery's own rule (`GalleryTile.vue`), kept for the same
 * reason rather than re-invented.
 *
 * ── THE CHIP IS THE GALLERY'S CHIP ────────────────────────────────────────
 * The paint comes from ONE call to `tagChipWash(hex, selected, 0.12, theme)` — the
 * same helper, the same alpha and therefore the same colour the gallery's sidebar
 * and caption chips use. The BOX (`padding: 2px 6px`, `font-size: 12px`,
 * `border-radius: 4px`) is copied from `.gv-chip`, because those numbers are what
 * the packer's caption band reserves and a second geometry would be a second band.
 *
 * ── THE STRIP IS MEASURED, NOT GUESSED ────────────────────────────────────
 * `data-chip-strip` is the element the wall's layout reads to reserve this tile's
 * caption height. It must stay one element (not one per row) and it must stay in
 * the DOM in every state, including when it is empty.
 *
 * ── SFW: THE RATING IS `null`, AND THAT IS THE HONEST VALUE ────────────────
 * A wall post is somebody else's file: the classifier only ever saw LOCAL files,
 * so `isSfwMasked(key, 'tile', null)` fails closed and blurs it while the mode is
 * on. The first click lifts the plate and does NOT open the viewer — the reader was
 * uncovering the picture, not leaving the page. `filter`, never `display`: a box
 * that disappears re-flows the wall under the pointer.
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhDownload, PhImageBroken } from '@phosphor-icons/vue'

import { proxiedCdnUrl } from '../../../../shared/cdnProxy'
import { isSfwMasked, revealFile } from '../../../../shared/sfw'
import { tagChipWash } from '../../../../shared/tagChipStyle'
import { uiTheme } from '../../../../shared/themeSource'
import { formatDate } from '../format'
import { postKey, type TileChips } from '../wall-logic'
import type { DownloadPhase } from '../use-wall-download'
import type { WallPost } from '../types'
import type { Placement } from '@/mediavault/views/gallery/core/layout/masonry'

const props = defineProps<{
  post: WallPost
  placement: Placement
  /** The band the packer reserved for the chips — the same number the tile paints. */
  captionHeight: number
  chips: TileChips
  selectedTags: readonly string[]
  owned: boolean
  phase: DownloadPhase
  /** The server's own sentence for a failed download, shown as a tooltip. */
  detail: string
  /**
   * The account may start a SERVER download (backend `require_server_download`).
   * `false` means the action is not offered at all — see `WallView.vue`.
   */
  downloadAllowed: boolean
  /** The first screenful loads eagerly; everything else stays lazy. */
  eager: boolean
}>()

const emit = defineEmits<{
  open: []
  tag: [tag: string]
  download: []
  ratio: [size: { width: number; height: number }]
}>()

const { t } = useI18n()

const key = computed<string>(() => postKey(props.post))
const masked = computed<boolean>(() => isSfwMasked(key.value, 'tile', null))
const preview = computed<string>(() => proxiedCdnUrl(props.post.thumb))
const failed = ref(false)

const date = computed<string>(() => (props.post.date_known ? formatDate(props.post.post_date) : ''))
const isoDate = computed<string>(() => {
  const seconds = props.post.post_date
  if (!props.post.date_known || seconds === null) return ''
  const parsed = new Date(seconds * 1000)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : ''
})

/** A post's own tags, for a reader who cannot see the picture. */
const alt = computed<string>(() =>
  props.post.tags.length > 0 ? props.post.tags.slice(0, 4).join(', ') : `${props.post.source} #${props.post.id}`,
)

/**
 * The tile's box: the packer's media box plus the reserved caption band.
 *
 * Both numbers come from the packer (the second through `extraHeights`), so the
 * space the next tile in this column starts at is the space this one actually
 * occupies. No `aspect-ratio` here — the height is arithmetic from the ratio, and
 * a second opinion in CSS is how a wall drifts.
 */
const boxStyle = computed<Record<string, string>>(() => ({
  transform: `translate3d(${props.placement.x}px, ${props.placement.y}px, 0)`,
  width: `${props.placement.width}px`,
  height: `${props.placement.height + props.captionHeight}px`,
}))

const mediaStyle = computed<Record<string, string>>(() => ({ height: `${props.placement.height}px` }))

/** The paint of one chip — the gallery's helper, one call per chip. */
function chipStyle(tag: string): Record<string, string> {
  const chip = props.chips.chips.find((entry) => entry.tag === tag)
  const wash = tagChipWash(chip?.colour ?? '#888888', props.selectedTags.includes(tag), 0.12, uiTheme.value)
  return { color: wash.color, background: wash.background }
}

/** Scraper HTML survives in tag names; the few entities that appear are decoded. */
function label(tag: string): string {
  return tag.replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
}

const downloadLabel = computed<string>(() => {
  if (props.phase === 'running') return t('mv.wall.downloading')
  if (props.phase === 'missing') return t('mv.wall.downloadMissing')
  if (props.phase === 'error') return t('mv.wall.downloadRetry')
  return t('mv.wall.download')
})

const downloadBlocked = computed<boolean>(() => props.phase === 'running' || props.phase === 'missing')

function onActivate(): void {
  if (masked.value) {
    revealFile(key.value, 'tile')
    return
  }
  emit('open')
}

/**
 * The image decoded with real pixels: hand its aspect to the packer.
 *
 * A zero on either axis is not a measurement (a broken decode, a placeholder) —
 * the packer's square fallback stays, which is exactly what the gallery does for
 * a `0/0` row.
 */
function onLoad(event: Event): void {
  const image = event.target as HTMLImageElement | null
  if (image === null) return
  const { naturalWidth, naturalHeight } = image
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight)) return
  if (naturalWidth <= 0 || naturalHeight <= 0) return
  emit('ratio', { width: naturalWidth, height: naturalHeight })
}
</script>

<template>
  <article
    class="nww-tile"
    role="listitem"
    :style="boxStyle"
    :data-key="key"
    data-testid="nww-tile"
    :data-source="post.source"
    :data-owned="owned ? 'true' : undefined"
  >
    <div class="nww-media" :style="mediaStyle">
      <button
        class="nww-hit"
        type="button"
        data-testid="nww-open"
        :aria-label="t('mv.wall.openPost', { source: post.source })"
        @click="onActivate"
      >
        <img
          v-if="preview !== '' && !failed"
          class="nww-img"
          :data-sfw-mask="masked ? 'true' : 'false'"
          :src="preview"
          :alt="alt"
          :loading="eager ? 'eager' : 'lazy'"
          decoding="async"
          referrerpolicy="no-referrer"
          @load="onLoad"
          @error="failed = true"
        />
        <span v-else class="nww-broken" data-testid="nww-broken">
          <PhImageBroken :size="18" aria-hidden="true" />
          <span class="nww-broken-text">{{ t('mv.wall.previewFailed') }}</span>
        </span>

        <span class="nww-badges">
        <span class="nww-source" data-testid="nww-source">{{ post.source }}</span>
        <time v-if="date !== ''" class="nww-date" :datetime="isoDate" data-testid="nww-date" data-known="true">
          {{ date }}
        </time>
        <!-- Unknown is a state, not an empty box: a wall merged from sources
             without dates must say so on every tile it affects. -->
        <span v-else class="nww-date nww-date--unknown" data-testid="nww-date" data-known="false">
          {{ t('mv.wall.dateUnknown') }}
        </span>
        </span>
      </button>

      <!-- Ownership is a MARK, not a button: the file is already here. -->
      <span v-if="owned" class="nww-owned" data-testid="nww-owned">
      <PhCheck :size="10" weight="bold" aria-hidden="true" />
        {{ t('mv.wall.alreadyYours') }}
      </span>

      <!--
        The download is a SIBLING of the picture button (never a child) and it sits
        over the picture's bottom edge. It is NOT drawn when the account lacks the
        server-download permission: the backend would 403, so offering the press
        would only produce a failure. While the endpoint is absent its own label
        says so and the control is disabled — a live-looking button that does nothing
        is the defect the brief names.
      -->
      <button
        v-else-if="downloadAllowed"
        class="nww-dl"
        type="button"
        data-testid="nww-download"
        :data-state="phase"
        :disabled="downloadBlocked"
        :title="detail !== '' ? detail : undefined"
        @click.stop="emit('download')"
      >
        <PhDownload :size="12" weight="bold" aria-hidden="true" />
        <span class="nww-dl-label">{{ downloadLabel }}</span>
      </button>
    </div>

    <div class="nww-caption">
      <div class="nww-chips" data-chip-strip>
        <button
          v-for="chip in chips.chips"
          :key="chip.tag"
          class="nww-chip"
          type="button"
          :data-tag="chip.tag"
          :data-family="chip.family"
          :title="chip.tag"
          :aria-pressed="selectedTags.includes(chip.tag)"
          :style="chipStyle(chip.tag)"
          @click.stop="emit('tag', chip.tag)"
        >{{ label(chip.tag) }}</button>
        <span v-if="chips.more > 0" class="nww-chip nww-chip--more" data-testid="nww-chip-more">
          {{ t('mv.wall.moreTags', { n: chips.more }) }}
        </span>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* Positioned by the packer, painted here. No `margin`: the gutter is the packer's
   (`WALL_GAP`), and a margin on top of it would be a second gutter. */
.nww-tile {
  position: absolute;
  left: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  transition:
    transform 0.18s ease,
    width 0.18s ease,
    height 0.18s ease;
}

/* ---------- the picture ---------- */
/* The MEDIA box, and the only containing block for the badges and the download:
   the caption band hangs BELOW it, so `bottom: 5px` on a badge measures from the
   photograph's edge rather than from the end of the tags. */
.nww-media {
  position: relative;
  flex: 0 0 auto;
  width: 100%;
}

.nww-hit {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface2);
  cursor: pointer;
  transition:
    border-color var(--transition),
    box-shadow var(--transition);
}

.nww-hit:hover {
  border-color: var(--border-light);
  box-shadow: var(--tile-shadow-hover);
}

.nww-hit:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nww-img {
  display: block;
  width: 100%;
  height: 100%;
  /* The served preview may be cropped (21:9) or a padded thumbnail, so the box is
     the geometry and `cover` is mandatory — the project's own rule. */
  object-fit: cover;
  object-position: top;
  transition: transform 0.35s ease;
}

.nww-hit:hover .nww-img {
  transform: scale(1.03);
}

.nww-broken {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  color: var(--text2);
}

.nww-broken-text {
  font-size: 9px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

/* ---------- badges on the picture ----------
   Dark plates with light ink: these sit on a photograph, so the theme has no
   opinion about what is behind them. High enough alpha that white ink clears
   4.5:1 over a white preview. */
.nww-badges {
  position: absolute;
  inset: 0 0 auto 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
  padding: 5px;
  pointer-events: none;
}

.nww-source,
.nww-date,
.nww-owned,
.nww-dl {
  border-radius: var(--radius-chip);
  background: rgba(12, 12, 16, 0.74);
  color: #f2f2f5;
  font-family: var(--font-display);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.08em;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nww-source {
  max-width: 55%;
  padding: 2px 5px;
  text-transform: uppercase;
}

.nww-date {
  flex-shrink: 0;
  padding: 2px 5px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

/* «дата неизвестна» is not an error, so it is not red: it is dimmer than a date
   and it is never abbreviated away. */
.nww-date--unknown {
  opacity: 0.78;
  font-style: italic;
}

.nww-owned {
  position: absolute;
  left: 5px;
  bottom: 5px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: calc(100% - 10px);
  padding: 2px 6px;
  background: rgba(12, 12, 16, 0.82);
  color: var(--brand);
  text-transform: none;
  letter-spacing: 0.02em;
  font-size: 9px;
}

.nww-dl {
  position: absolute;
  right: 5px;
  bottom: 5px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100% - 10px);
  padding: 3px 7px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  text-transform: none;
  letter-spacing: 0.02em;
  font-family: var(--font-display);
  font-size: 9px;
  cursor: pointer;
  transition:
    background var(--transition),
    border-color var(--transition),
    color var(--transition);
}

.nww-dl:hover:not(:disabled) {
  border-color: var(--accent);
  color: #ffffff;
}

.nww-dl:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nww-dl[data-state='running'] {
  color: var(--accent);
}

/* The absent endpoint is stated, not hidden: the control stays visible with its
   own sentence and refuses the press. */
.nww-dl[data-state='missing'] {
  cursor: default;
  opacity: 0.85;
}

.nww-dl[data-state='error'] {
  border-color: var(--danger);
  color: #ffd7d4;
}

.nww-dl-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- the caption band ---------- */
/* The band the packer reserved. `overflow: hidden` is a HARD GUARD, not tidying:
   the height is measured, but a strip that reflows without telling anyone (a late
   webfont) must be clipped at this tile's own bottom edge instead of painting over
   the caption of the tile below. The observer then re-reserves the truth. */
.nww-caption {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  padding: 2px 4px 0;
}

.nww-chips {
  display: block;
  overflow: hidden;
  min-width: 0;
  line-height: 18px;
}

/* THE GALLERY'S CHIP BOX, verbatim: `padding: 2px 6px`, `font-size: 12px`,
   `border-radius: 4px`, and the `border: none` repair a `<button>` needs. The paint
   is inline (`chipStyle`). Source: `.gv-chip` in `GalleryTile.vue`, which is itself
   `corners.css:60-71` — the live `.tag-chip`. */
.nww-chip {
  display: inline-block;
  max-width: 100%;
  margin: 1px 4px 1px 1px;
  padding: 2px 6px;
  border: none;
  border-radius: 4px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 12px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: top;
  cursor: pointer;
  -webkit-text-stroke: 0;
  transition: filter var(--transition);
}

.nww-chip:hover {
  filter: brightness(1.25);
}

.nww-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.nww-chip--more {
  color: var(--text2);
  background: var(--surface2);
  cursor: default;
}

/* ---------- SFW blur ----------
   Scoped to this component's own class: the mask sheet in `mediavault/style.css`
   names other card classes and deliberately does not cover this wall. */
html[data-sfw='true'] .nww-img[data-sfw-mask='true'] {
  filter: blur(22px) saturate(0.75);
}

@media (prefers-reduced-motion: reduce) {
  .nww-tile,
  .nww-hit,
  .nww-img,
  .nww-chip,
  .nww-dl {
    transition: none;
  }

  .nww-hit:hover .nww-img {
    transform: none;
  }
}
</style>
