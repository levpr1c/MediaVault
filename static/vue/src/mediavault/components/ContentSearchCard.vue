<script setup lang="ts">
import { computed } from 'vue'
import type { CsResultWithSource } from '../hooks/useSearch'
import { FALLBACK_CAT_COLORS } from '../../shared/color'
import { proxiedCdnUrl } from '../../shared/cdnProxy'
import { isSfwMasked, revealFile } from '../../shared/sfw'
import { isSelected, toggleTag } from '../../shared/tagSelect'
import { tagChipWash } from '../../shared/tagChipStyle'
import { uiTheme } from '../../shared/themeSource'
import { selectAccentTags, type TagFrequencies } from '../views/search/accentTags'
import SfwVeil from '../../shared/sfw/SfwVeil.vue'

/* ───────── Props / Emits ─────────
 * Pure presentational card: renders one search result inside the masonry grid.
 * Display state (cat colors / source labels / gallery-type map / img-loaded)
 * flows down from the orchestrator; user intent flows up via emits.
 * `loaded` mirrors the monolith's loadedImages.has(String(item.id)) check;
 * the img load event is re-emitted so the orchestrator can track the Set.
 */
const props = defineProps<{
  item: CsResultWithSource
  /**
   * The page-flight phase from `ContentSearch.vue`:
   * `out` (shrink, then blur) → `reshape` (peak blur, items swap) → `in`
   * (grow, unblur). One ordered value instead of the three booleans this used to
   * carry, because the blur must start a beat AFTER the shrink and no combination
   * of independent booleans can say that.
   */
  phase?: 'idle' | 'out' | 'reshape' | 'in'
  animVariant?: string
  catColors: Record<string, string>
  sourceLabels: Record<string, string>
  loaded: boolean
  /** Local library tag frequencies; null/undefined → category-priority fallback. */
  frequencies?: TagFrequencies | null
}>()

const emit = defineEmits<{
  select: []
  'img-load': [id: string | number]
}>()

/* ── SFW: THE CARD REVEALS IN PLACE BEFORE IT OPENS ───────────────────────────
 * Search rows are remote posts, so there is no filesystem path to key the shared
 * reveal set on; the identity used is `source:id`, which is exactly what the
 * orchestrator already uses to dedupe a page and what the card's own `v-for`
 * keys on. It is an in-memory label — nothing parses it, and it can never
 * collide with a library path (those start with `/`).
 *
 * The card is a `<div @click>` with no nested control, so — like the tag
 * manager's `.tm-card` — the FIRST activation lifts the plate and the SECOND
 * opens the lightbox. The plate is the passive `SfwVeil`: `pointer-events: none`,
 * no second button, one activation path.
 */
const sfwKey = computed<string>(() => `${props.item._source}:${props.item.id}`)
const sfwMasked = computed<boolean>(() => isSfwMasked(sfwKey.value, 'tile'))

function onActivate(): void {
  if (sfwMasked.value) {
    revealFile(sfwKey.value, 'tile')
    return
  }
  emit('select')
}

// ── Card Helpers ────────────────────────────────────────────────

function getPreviewUrl(r: CsResultWithSource): string {
  let raw = ''
  if (r._source === 'nhentai') {
    raw = r.file_url || r.thumbnail || (r.mid ? 'https://t.nhentai.net/galleries/' + r.mid + '/thumb.jpg' : '')
  } else if (r._source === 'eh') {
    raw = r.thumbnail || r.preview_url || ''
  } else if (isVideoUrl(r.file_url || '')) {
    // For video posts, use preview_url/thumbnail (not the video file_url)
    raw = r.preview_url || r.thumbnail || r.sample_url || ''
  } else {
    // For image posts: preview_url → sample_url → thumbnail → file_url
    raw = r.preview_url || r.sample_url || r.thumbnail || r.file_url || ''
  }
  return proxiedCdnUrl(raw)
}

function getTruncatedTags(r: CsResultWithSource): string {
  const tagsStr = Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || '')
  return tagsStr.length > 80 ? tagsStr.slice(0, 80) + '...' : tagsStr || 'no tags'
}

/* ── Colored tag chips ────────────────────────────────────────── */

/**
 * The card shows up to FIVE compact tag chips chosen across every category
 * (`accentTags.ts`): identity buckets (artist → copyright → character) lead,
 * then the rarity-ranked accents against the local library. Meta and universal
 * filler (`1girl`, `solo`, …) are skipped. No category headers, no `+N`
 * counter — a chip click still selects the tag.
 */
const accentTags = computed(() => selectAccentTags(props.item.tags_by_category, props.frequencies))

/** hex (#rrggbb / #rgb) → rgba string, рецепт LightboxPanel.vue:50-55 + поддержка 3-значного hex */

/**
 * Клик по чипу — это ВЫБОР, а не открытие поста (2026-11-09, правило владельца:
 * «нажал на тег — … плюс тег выделяется … Можно выбрать несколько»). Карточка —
 * `<div @click>`, поэтому `.stop` обязателен: без него выбор тега открывал бы
 * лайтбокс, и второй тег выбрать было бы уже негде.
 */
function onChipClick(tag: string): void {
  toggleTag(tag)
}

/** Paint of one chip in its CURRENT state — rest is muted, selected is the colour. */
function chipPaint(cat: string, tag: string): Record<string, string> | undefined {
  if (cat === 'uncategorized') return undefined
  const color = props.catColors[cat] || FALLBACK_CAT_COLORS[cat] || '#888'
  // The theme is passed because this paint is INLINE: `[data-theme="light"]` in
  // the stylesheet cannot reach it, and a card's own ground is `--surface` —
  // white in the light theme. Omitted, the helper measured the ink against the
  // dark ground and every chip landed ~2.8:1 on white.
  return { ...tagChipWash(color, isSelected(tag), 0.08, uiTheme.value) } as unknown as Record<string, string>
}

function getSourceLabel(r: CsResultWithSource): string {
  return props.sourceLabels[r._source] || r._source
}

function isVideoUrl(url: string): boolean {
  if (!url) return false
  return /\.(mp4|webm|mov|avi|mkv)(\?|$)/i.test(url)
}

function hasVideo(r: CsResultWithSource): boolean {
  if (r.file_previews && r.file_previews.some(fp => fp.type === 'video')) return true
  return isVideoUrl(r.file_url || '')
}

function getAiDegree(r: CsResultWithSource): 'generated' | 'assisted' | 'both' | null {
  const cats = r.tags_by_category || {}
  const allTags: string[] = []
  for (const cat of Object.values(cats)) {
    if (Array.isArray(cat)) allTags.push(...cat.map((t: string) => t.toLowerCase().replace(/[- ]/g, '_')))
  }
  const hasGenerated = allTags.some(t => ['ai_generated', 'deepfake'].includes(t))
  const hasAssisted = allTags.some(t => ['ai_assisted', 'ai_art'].includes(t))
  if (hasGenerated && hasAssisted) return 'both'
  if (hasGenerated) return 'generated'
  if (hasAssisted) return 'assisted'
  return null
}

function getFileCount(r: CsResultWithSource): number {
  return r.file_count || (r.file_previews ? r.file_previews.length : 1)
}

/** Badge degree, computed once per render. */
const aiDegree = computed(() => getAiDegree(props.item))

/** Short visible degree + full title/aria so the colour is not the only carrier. */
const AI_DEGREE_LABEL: Record<'generated' | 'assisted' | 'both', string> = {
  generated: 'AI gen',
  assisted: 'AI assist',
  both: 'AI both',
}

const AI_DEGREE_TITLE: Record<'generated' | 'assisted' | 'both', string> = {
  generated: 'AI-generated',
  assisted: 'AI-assisted',
  both: 'AI-generated and AI-assisted',
}
</script>

<template>
  <div
    class="cs-card"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
    @click="onActivate"
  >
    <div
      class="cs-card-thumb"
      :data-phase="phase ?? 'idle'"
      :class="{ 'anim-right': animVariant === 'right' }"
    >
      <div
        v-if="getPreviewUrl(item)"
        :class="['cs-card-skeleton', { loaded }]"
      ></div>
      <img
        v-if="getPreviewUrl(item)"
        :src="getPreviewUrl(item)"
        :class="{ loaded }"
        alt=""
        loading="lazy"
        @load="emit('img-load', item.id)"
        @error="(e: Event) => { (e.target as HTMLImageElement).style.display = 'none' }"
      />
      <span v-if="getFileCount(item) > 1" class="cs-fc-badge">
        {{ getFileCount(item) }} files
      </span>
      <span
        v-if="aiDegree"
        :class="['cs-ai-badge', 'cs-ai-badge--' + aiDegree]"
        :title="AI_DEGREE_TITLE[aiDegree]"
        :aria-label="AI_DEGREE_TITLE[aiDegree]"
      >
        {{ AI_DEGREE_LABEL[aiDegree] }}
      </span>
      <span v-if="hasVideo(item)" class="cs-vid-badge">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
          <polygon points="5,3 19,12 5,21" />
        </svg>
      </span>
      <!-- The plate. `.cs-card-thumb` is the positioned box; the veil never takes
           the pointer, the card's own click owns the reveal. -->
      <SfwVeil v-if="sfwMasked" />
    </div>
    <div class="cs-card-body">
      <div class="cs-card-content">
        <div class="cs-card-name">
          <!-- `#id` is the address every REMOTE source uses. The local-library
               branch that preferred a file name left with the library source
               (2026-11-29): this page no longer searches the library at all. -->
          {{ '#' + item.id }}
          ·
          {{ getSourceLabel(item) }}
        </div>
        <div v-if="accentTags.length" class="cs-card-tags">
          <button
            v-for="t in accentTags"
            :key="t.category + ':' + t.tag"
            type="button"
            class="cs-tag-chip"
            :data-tag="t.tag"
            :data-category="t.category"
            :title="t.tag"
            :aria-pressed="isSelected(t.tag)"
            :style="chipPaint(t.category, t.tag)"
            @click.stop="onChipClick(t.tag)"
          >{{ t.tag }}</button>
        </div>
        <div v-else class="cs-card-tags">
          <span class="cs-tag-chip">{{ getTruncatedTags(item) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ── Card ── */
.cs-card {
  break-inside: avoid;
  margin-bottom: 12px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface, #1a1a1a);
  border: 1px solid var(--border, #333);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.3s ease, opacity 0.3s ease;
}

.cs-card:hover {
  border-color: var(--primary, #6366f1);
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.08);
}

.cs-card-thumb {
  position: relative;
  width: 100%;
  min-height: 120px;
  background: var(--surface2, #222);
}

.cs-card-thumb img {
  width: 100%;
  height: auto;
  display: block;
}

.cs-card-skeleton {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    90deg,
    rgba(255, 107, 107, 0.4),
    rgba(255, 217, 61, 0.4),
    rgba(107, 203, 119, 0.4),
    rgba(77, 150, 255, 0.4),
    rgba(155, 89, 182, 0.4),
    rgba(255, 107, 107, 0.4)
  );
  background-size: 200% 100%;
  animation: cs-rainbow-shimmer 2s linear infinite;
  border-radius: 4px;
  z-index: 1;
}

.cs-card-skeleton.loaded {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.3s;
}

@keyframes cs-rainbow-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.cs-fc-badge {
  position: absolute;
  z-index: 2;
  bottom: 6px;
  right: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}

.cs-vid-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}

.cs-ai-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  left: 6px;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.3px;
  white-space: nowrap;
}
/* Degree colour is a deliberate content signal (not decoration): red = generated,
   blue = assisted, purple = both. Kept readable on the scrim over any photo. */
.cs-ai-badge--generated {
  background: rgba(220, 38, 38, 0.92);
  border-color: rgba(248, 113, 113, 0.9);
}
.cs-ai-badge--assisted {
  background: rgba(37, 99, 235, 0.92);
  border-color: rgba(96, 165, 250, 0.9);
}
.cs-ai-badge--both {
  background: rgba(126, 34, 206, 0.92);
  border-color: rgba(192, 132, 252, 0.9);
}

.cs-card-body {
  padding: 8px 10px;
}

.cs-card-content {
  min-height: 40px;
}

.cs-card-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text, #e0e0e0);
  margin-bottom: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cs-card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.cs-tag-chip {
  font-size: 10px;
  /* `font-family: inherit` because this chip is a `<button>` (2026-11-09): a form
     control never inherits the UA family, and this card does not sit inside
     `.gv-view`'s control rule. */
  font-family: inherit;
  font-weight: inherit;
  line-height: 1.5;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface2, #2a2a2a);
  color: var(--text2, #aaa);
  cursor: pointer;
  /* transparent border — цветные чипы больше не получают инлайн-border (как в
     лайтбоксе: rgba фон 0.08 + WebkitTextStroke 0.5px); border сохранён для
     стабильной высоты чипов между цветными и нейтральными */
  border: 1px solid transparent;
}

/* Selected: ring + weight, so the state has a non-colour carrier. */
.cs-tag-chip[aria-pressed='true'] {
  border-color: currentColor;
  font-weight: 700;
}

.cs-tag-chip:focus-visible {
  outline: 2px solid var(--primary, #6366f1);
  outline-offset: 1px;
}

.cs-card-thumb img {
  opacity: 0;
  transform: scale(0.82);
  filter: blur(14px);
  transition:
    transform 0.5s 0.3s cubic-bezier(0.34, 1.56, 0.64, 1),
    opacity 0.5s 0.3s ease,
    filter 0.5s 0.3s ease;
}

.cs-card-thumb img.loaded {
  opacity: 1;
  transform: scale(1);
  filter: blur(0);
}

/*
  ── PHASE 1: THE PHOTO SHRINKS, THEN BLURS ──
  This card has owned its own flight from the beginning; it is now the ONLY user
  of these numbers, so they live here and nowhere else (the wall keeps its own in
  `views/gallery/core/transition/grid-transition-config.ts`). The scale and the
  dim start at once, the BLUR starts 130ms later, so the picture is visibly
  smaller before it goes soft. Only the photo moves in this phase — the frame,
  the plate and the radius below it stay exactly where they are.
*/
.cs-card-thumb[data-phase='out'] img {
  transform: scale(0.82);
  opacity: 0.55;
  filter: blur(12px);
  transition:
    transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 200ms cubic-bezier(0.4, 0, 1, 1),
    filter 170ms cubic-bezier(0.4, 0, 1, 1) 130ms;
}

/*
  ── PEAK BLUR, HELD ──
  The items swap and the cards slide while this state is on. `transition: none`
  is the whole point: if the out rule simply stopped matching, the photo would
  snap back to full size and sharpness in the very frame it was replaced, which
  is the «фотки меняются сразу, а потом анимация» defect this page has carried
  for months.
*/
.cs-card-thumb[data-phase='reshape'] img {
  transform: scale(0.82);
  opacity: 0.55;
  filter: blur(12px);
  transition: none;
}

/* ── PHASE 3: GROW BACK AND UNBLUR ── */
.cs-card-thumb[data-phase='in'] img {
  transform: scale(1);
  opacity: 1;
  filter: blur(0);
  transition:
    transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 320ms cubic-bezier(0.22, 1, 0.36, 1),
    filter 320ms cubic-bezier(0.22, 1, 0.36, 1);
}

/*
  ONE gate for the whole flight. Reduced motion keeps the ORDER (shrink, swap,
  grow) but drops the morph and the blur: two 100ms opacity legs.
*/
@media (prefers-reduced-motion: reduce) {
  .cs-card-thumb img,
  .cs-card-thumb[data-phase='out'] img,
  .cs-card-thumb[data-phase='reshape'] img {
    transform: none;
    filter: none;
    opacity: 0;
    transition: opacity 100ms linear;
  }

  .cs-card-thumb[data-phase='in'] img {
    transform: none;
    filter: none;
    opacity: 1;
    transition: opacity 100ms linear;
  }
}
</style>
