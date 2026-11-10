<script setup lang="ts">
/**
 * One thumb in a feed's preview strip.
 *
 * ── WHY THIS IS NOT `PostCard` ──────────────────────────────────────────────
 * `PostCard` is the full-feed card: score, tags, an AI edge, a source link — a
 * reading surface. A strip is a GLANCE: five to eight boxes, one line of facts each,
 * no foot band. Reusing the card at 110px would either hide most of it or make the
 * strip three rows of shrunken cards. The full-feed sheet keeps `PostCard`, so the
 * two sizes are the same post seen at two distances rather than two products.
 *
 * ── WHAT A THUMB IS ALLOWED TO SAY ─────────────────────────────────────────
 * Source, date (only when the source published one), and «уже у тебя». Nothing
 * else: no score (the contract has none), no tag chips (the strip is not a place to
 * read tags, and the sheet already offers them), no AI badge (nobody classified
 * these posts — a badge here would be a claim about somebody's art).
 *
 * ── SFW: THE RATING IS `null`, AND THAT IS THE HONEST VALUE ────────────────
 * A feed post is somebody else's file: it has no `content_rating`, because the
 * classifier only ever saw LOCAL files. `isSfwMasked(key, 'tile', null)` therefore
 * fails CLOSED and plates it while the mode is on — which is what the SFW switch
 * promises on a surface full of unclassified media. The blur itself is this
 * component's own rule (`filter`, not `display`, so nothing re-flows) because the
 * mask sheet in `mediavault/style.css` is scoped to the old `.nw-card` surfaces.
 * TAGS ARE NEVER BLURRED — this thumb shows none, and the mode's rule is that the
 * mask is drawn on the pixels of a picture and on nothing else.
 *
 * ── WHY THE PREVIEW IS PROXIED ─────────────────────────────────────────────
 * `cdn.donmai.us` is IP-blocked for browsers, so those hosts go through
 * `proxiedCdnUrl()` (`shared/cdnProxy.ts` — the repo's existing rule).
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCheck, PhImageBroken } from '@phosphor-icons/vue'

import { proxiedCdnUrl } from '../../../../shared/cdnProxy'
import { isSfwMasked, revealFile } from '../../../../shared/sfw'
import SfwVeil from '../../../../shared/sfw/SfwVeil.vue'
import { formatDate } from '../format'
import type { FeedPost } from '../types'

const props = defineProps<{
  post: FeedPost
  /** Load the image eagerly. Only the first strip above the fold is worth it. */
  eager?: boolean
}>()

const emit = defineEmits<{ open: [] }>()

const { t } = useI18n()

/** The reveal key: the same pair the wall and the lightbox key a post on. */
const sfwKey = computed<string>(() => `${props.post.source}:${String(props.post.id)}`)
const sfwMasked = computed<boolean>(() => isSfwMasked(sfwKey.value, 'tile', null))

/**
 * A masked thumb is its own reveal: the first click lifts the plate and does NOT
 * open the viewer (the reader was trying to uncover the picture, not to leave the
 * page). The second click behaves exactly as it always would.
 */
function onActivate(event: MouseEvent): void {
  if (sfwMasked.value) {
    event.preventDefault()
    revealFile(sfwKey.value, 'tile')
    return
  }
  emit('open')
}

const previewFailed = ref(false)
const preview = computed<string>(() => proxiedCdnUrl(props.post.thumb))
const date = computed<string>(() => (props.post.date_known ? formatDate(props.post.post_date) : ''))

/** The alt text is the artist's tag list when there is one, else the source. */
const alt = computed<string>(() =>
  props.post.tags.length > 0 ? props.post.tags.slice(0, 4).join(', ') : `${props.post.source} #${props.post.id}`,
)
</script>

<template>
  <button
    class="nwf-thumb"
    type="button"
    data-testid="nwf-thumb"
    :data-source="post.source"
    :data-local="post.already_local ? 'true' : undefined"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
    :aria-label="t('mv.new.openOn', { source: post.source })"
    @click="onActivate"
  >
    <img
      v-if="preview !== '' && !previewFailed"
      class="nwf-thumb-img"
      :src="preview"
      :alt="alt"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      referrerpolicy="no-referrer"
      @error="previewFailed = true"
    />
    <span v-else class="nwf-thumb-broken" data-testid="nwf-thumb-broken">
      <PhImageBroken :size="18" aria-hidden="true" />
    </span>

    <SfwVeil v-if="sfwMasked" />

    <!--
      THREE FACTS IN A 134px BOX, and each one gets the corner it can be read in:
      the SOURCE alone at the top-left (a merged strip is unreadable without it), and
      the bottom band carries «уже у тебя» on the left with the post's date on the
      right. Both are facts about the same post's timeline, and they share the band
      because the top row must not be split between two chips — at this width a shared
      top row abbreviates the site name to three letters, which is worse than useless.
    -->
    <span class="nwf-thumb-source">{{ post.source }}</span>

    <span v-if="post.already_local || date !== ''" class="nwf-thumb-meta">
      <span v-if="post.already_local" class="nwf-thumb-local" data-testid="nwf-thumb-local">
        <PhCheck :size="9" weight="bold" aria-hidden="true" />
        <span class="nwf-thumb-local-text">{{ t('mv.new.feeds.alreadyLocal') }}</span>
      </span>
      <time v-if="date !== ''" class="nwf-thumb-date" data-testid="nwf-thumb-date">{{ date }}</time>
    </span>
  </button>
</template>

<style scoped>
/* Fixed proportions, fluid width: the strip lays the boxes out, this fills one. A
   thumb is never sized by its image — the preview may come back cropped 21:9 from
   the server, so `object-fit: cover` is mandatory and the box is the geometry. */
.nwf-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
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

.nwf-thumb:hover {
  border-color: var(--accent);
  box-shadow: var(--tile-shadow-hover);
}

.nwf-thumb:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.nwf-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.35s ease;
}

.nwf-thumb:hover .nwf-thumb-img {
  transform: scale(1.04);
}

/* ── the SFW plate's blur ──
   The mask sheet in `mediavault/style.css` names `.nw-card`/`.cs-card`/`.cc-card` and
   deliberately does not cover this tile, so the rule is stated here, scoped to this
   component's own class. `filter` and never `display`: a box that disappears re-flows
   the strip under the pointer. The 22px depth is the sheet's photograph depth, and
   `saturate` keeps the plate from reading as a colour block. */
html[data-sfw='true'] .nwf-thumb[data-sfw-mask='true'] .nwf-thumb-img {
  filter: blur(22px) saturate(0.75);
}

.nwf-thumb-broken {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text2);
}

/* ---------- badges ----------
   Dark plates with light ink, like the card's own badges: these sit on a
   photograph, so the theme has no opinion about what is behind them, and the alpha
   is high enough that white ink clears 4.5:1 over a white preview. */
.nwf-thumb-source {
  position: absolute;
  top: 5px;
  left: 5px;
  max-width: calc(100% - 10px);
  padding: 2px 5px;
  border-radius: var(--radius-chip);
  background: rgba(12, 12, 16, 0.74);
  color: #f2f2f5;
  font-family: var(--font-display);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The bottom band: ownership on the left, date on the right. `space-between` and a
   zero `min-width` on the ownership chip is what keeps the two apart — the chip is the
   piece that may be abbreviated when a thumb is at its narrowest (84px). */
.nwf-thumb-meta {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 12px 5px 5px;
  background: linear-gradient(to top, rgba(6, 6, 10, 0.85), rgba(6, 6, 10, 0));
  font-size: 9px;
  line-height: 1.3;
  color: #f2f2f5;
}

.nwf-thumb-local {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  font-weight: 600;
  color: var(--brand);
}

.nwf-thumb-local-text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nwf-thumb-date {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

/* An already-owned post is still NEW ART OF THIS ARTIST, so it is not dimmed to
   the point of unreadability — one accent rule on the left edge is enough to
   separate it from a post the reader has never seen. */
.nwf-thumb[data-local='true'] {
  border-left: 2px solid var(--brand);
}

@media (prefers-reduced-motion: reduce) {
  .nwf-thumb,
  .nwf-thumb-img {
    transition: none;
  }

  .nwf-thumb:hover .nwf-thumb-img {
    transform: none;
  }
}
</style>
