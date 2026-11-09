<script setup lang="ts">
/**
 * One post card. The whole card is the link — there is exactly one action.
 *
 * ── WHAT THE CARD IS ALLOWED TO SAY ─────────────────────────────────────────
 * Only the nine contract fields. No rating, no dimensions, no "already in your
 * library" flag: the endpoint does not return them, and a card that guesses is a
 * card that will be wrong. What it does say is what a reader needs to decide
 * whether to click: the preview, where it came from, its score, its date, its
 * tags, and — loudly — whether it is AI-generated.
 *
 * ── WHY `is_ai` IS NOT A HOVER-ONLY CHIP ────────────────────────────────────
 * The owner's requirement is "visibly marked", and a mark that appears on hover
 * is not visible: most readers scan a grid without hovering, and a keyboard user
 * may never trigger it. So the AI mark is a permanent badge on the plate plus a
 * hatched edge on the media box. It is on the `<img>`'s own corner, not in the
 * text block, so it cannot be scrolled out of view.
 *
 * ── WHY THE PREVIEW IS PROXIED AND THE LINK IS NOT ──────────────────────────
 * `cdn.donmai.us` is IP-blocked for browsers, so preview URLs on those hosts go
 * through `proxiedCdnUrl()` (`shared/cdnProxy.ts` — the repo's existing rule).
 * `url` is the POST, opened directly in a new tab: proxying it would turn "open
 * on the source" into "open our copy", which is a different promise.
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowUp, PhImageBroken, PhSparkle } from '@phosphor-icons/vue'

import { proxiedCdnUrl } from '../../../../shared/cdnProxy'
import { isSfwMasked, revealFile } from '../../../../shared/sfw'
import SfwVeil from '../../../../shared/sfw/SfwVeil.vue'
import { formatDate, formatScore } from '../format'
import type { NewPost } from '../types'

const props = defineProps<{ post: NewPost }>()

const { t } = useI18n()

/**
 * ── SFW: THE CARD IS ITS OWN REVEAL, AND THE LINK WAITS ──────────────────────
 * A `NewPost` has no filesystem path — it is a post on somebody else's site — so
 * the reveal key is the pair the grid already keys its `v-for` on
 * (`source:id`). It is a client-side label for an in-memory set; nothing parses
 * it, and it can never collide with a library path because those start with `/`.
 *
 * Activation here IS the link: the whole card is an `<a target="_blank">`. While
 * the mask is up, a click is intercepted (`preventDefault`) and only lifts the
 * plate — otherwise the first click would navigate away from the very card the
 * reader was trying to uncover, and the mode would leak the preview into a new
 * tab. The second click opens the post exactly as it always did. Same rule as
 * the tag manager's cards (`FilesTab.vue`) and the scan results
 * (`AutoResultsGrid.vue`); the plate is the passive `SfwVeil`, so there is no
 * button inside a link.
 */
const sfwKey = computed<string>(() => `${props.post.source}:${props.post.id}`)
const sfwMasked = computed<boolean>(() => isSfwMasked(sfwKey.value, 'tile'))

function onActivate(event: MouseEvent): void {
  if (!sfwMasked.value) return
  event.preventDefault()
  revealFile(sfwKey.value, 'tile')
}

/** Preview hosts can 403; a broken-image glyph is a state, a broken `<img>` is noise. */
const previewFailed = ref(false)

/**
 * `post.url` arrives in a remote booru's JSON, and Vue does not sanitise
 * `href`: a `javascript:` (or `data:`) value would execute on THIS origin
 * when the card is clicked. Only absolute http(s) URLs reach the anchor;
 * anything else is rendered inert. The card's preview already has its own
 * proxy guard (`proxiedCdnUrl`), this is the link side of the same rule.
 */
function safeHttpUrl(url: string | undefined | null): string {
  const raw = (url ?? '').trim()
  return /^https?:\/\//i.test(raw) ? raw : '#'
}

const postHref = computed<string>(() => safeHttpUrl(props.post.url))

const preview = computed<string>(() => proxiedCdnUrl(props.post.preview_url))
const score = computed<string>(() => formatScore(props.post.score))
const date = computed<string>(() => formatDate(props.post.created_at))

/** Three chips and a `+n`. More than four tag words is a paragraph, not a label. */
const VISIBLE_TAGS = 3
const shownTags = computed<string[]>(() => (props.post.tags ?? []).slice(0, VISIBLE_TAGS))
const hiddenTags = computed<number>(() => Math.max(0, (props.post.tags ?? []).length - VISIBLE_TAGS))
const allTags = computed<string>(() => (props.post.tags ?? []).join(', '))

const openLabel = computed<string>(() => t('mv.new.openOn', { source: props.post.source }))
</script>

<template>
  <a
    class="nw-card"
    data-testid="nw-card"
    :data-source="post.source"
    :data-ai="post.is_ai ? 'true' : undefined"
    :href="postHref"
    target="_blank"
    rel="noopener noreferrer"
    :title="openLabel"
    :aria-label="post.is_ai ? `${openLabel} — ${t('mv.new.aiBadgeAria')}` : openLabel"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
    @click="onActivate"
  >
    <div class="nw-card-media" :data-ai="post.is_ai ? 'true' : undefined">
      <img
        v-if="preview !== '' && !previewFailed"
        class="nw-card-img"
        :src="preview"
        :alt="post.tags?.length ? allTags : openLabel"
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        @error="previewFailed = true"
      />
      <div v-else class="nw-card-broken" data-testid="nw-card-broken">
        <PhImageBroken :size="22" aria-hidden="true" />
        <span>{{ t('mv.new.previewFailed') }}</span>
      </div>

      <!-- The plate. `.nw-card-media` is the positioned box (`position: relative`
           above), and the veil never takes the pointer: the link underneath owns
           the reveal. -->
      <SfwVeil v-if="sfwMasked" />

      <span class="nw-badge nw-badge--source" data-testid="nw-card-source">{{ post.source }}</span>

      <!-- Permanent, never hover-revealed: the owner's "visibly marked" is a
           statement about scanning, not about hovering. -->
      <span v-if="post.is_ai" class="nw-badge nw-badge--ai" data-testid="nw-card-ai">
        <PhSparkle :size="10" weight="fill" aria-hidden="true" />
        {{ t('mv.new.aiBadge') }}
      </span>

      <!-- Score and date ride a scrim at the foot of the plate, so they stay
           readable over a white preview as well as a black one. -->
      <div class="nw-card-meta">
        <span v-if="score !== ''" class="nw-card-score" data-testid="nw-card-score">
          <PhArrowUp :size="10" weight="bold" aria-hidden="true" />
          {{ score }}
        </span>
        <time v-if="date !== ''" class="nw-card-date" :datetime="post.created_at">{{ date }}</time>
      </div>
    </div>

    <div class="nw-card-foot">
      <span v-for="tag in shownTags" :key="tag" class="nw-card-tag">{{ tag }}</span>
      <span v-if="hiddenTags > 0" class="nw-card-tag nw-card-tag--more" data-testid="nw-card-more">
        {{ t('mv.new.tagMore', { n: hiddenTags }) }}
      </span>
      <span v-if="shownTags.length === 0" class="nw-card-tag nw-card-tag--more">
        {{ t('mv.new.noTags') }}
      </span>
    </div>
  </a>
</template>

<style scoped>
.nw-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  text-decoration: none;
  color: inherit;
  border-radius: var(--radius-md);
  transition: transform var(--transition);
}

/* One hover moment, on the plate: the card lifts a hair and takes the tile
   shadow the gallery uses, so the grid reads as one family. */
.nw-card:hover {
  transform: translateY(-2px);
}

.nw-card:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 3px;
}

.nw-card-media {
  position: relative;
  overflow: hidden;
  /* Portrait by default: the live library is 80% portrait, and a preview plate
     that matches the corpus crops less of what the reader is judging. */
  aspect-ratio: 4 / 5;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition:
    box-shadow var(--transition),
    border-color var(--transition);
}

.nw-card:hover .nw-card-media {
  box-shadow: var(--tile-shadow-hover);
  border-color: var(--border-light);
}

/* The AI edge: a 2px hatched band on the left of the plate. It survives any
   preview colour because it sits on the border box, not on the image. */
.nw-card-media[data-ai='true'] {
  border-left: 2px solid var(--warning);
}

.nw-card-img {
  display: block;
  width: 100%;
  height: 100%;
  /* Mandatory, not stylistic: the source may serve a different aspect than the
     card, and `contain` would letterbox into the surface colour. */
  object-fit: cover;
  transition: transform 0.35s ease;
}

.nw-card:hover .nw-card-img {
  transform: scale(1.03);
}

.nw-card-broken {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 100%;
  padding: 12px;
  text-align: center;
  font-size: 11px;
  color: var(--text2);
}

/* ---------- badges ----------
   A dark plate with light ink, deliberately NOT a token pair: these sit on a
   photograph, so the theme has no opinion about what is behind them. The alpha
   is high enough that white ink clears 4.5:1 over a white preview. */
.nw-badge {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: var(--radius-chip);
  font-family: var(--font-display);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  line-height: 1;
}

.nw-badge--source {
  top: 7px;
  left: 7px;
  background: rgba(12, 12, 16, 0.74);
  color: #f2f2f5;
}

.nw-badge--ai {
  top: 7px;
  right: 7px;
  background: var(--warning);
  color: #201a00;
  box-shadow: 0 0 0 1px rgba(12, 12, 16, 0.35);
}

/* ---------- score + date ---------- */
.nw-card-meta {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 8px 6px;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: #f2f2f5;
  background: linear-gradient(to top, rgba(6, 6, 10, 0.82), rgba(6, 6, 10, 0));
}

.nw-card-score {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-weight: 600;
}

.nw-card-date {
  opacity: 0.85;
}

/* ---------- tags ---------- */
.nw-card-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  padding: 0 2px;
}

.nw-card-tag {
  max-width: 100%;
  padding: 2px 6px;
  border-radius: var(--radius-chip);
  background: var(--surface2);
  color: var(--text2);
  font-size: 10px;
  line-height: 1.5;
  white-space: normal;
  overflow-wrap: anywhere;
}

.nw-card-tag--more {
  background: transparent;
  border: 1px solid var(--border);
}

@media (prefers-reduced-motion: reduce) {
  .nw-card,
  .nw-card-media,
  .nw-card-img {
    transition: none;
  }

  .nw-card:hover,
  .nw-card:hover .nw-card-img {
    transform: none;
  }
}
</style>
