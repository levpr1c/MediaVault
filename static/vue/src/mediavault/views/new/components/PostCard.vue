<script setup lang="ts">
/**
 * One post card. The plate opens the shared lightbox; the tag chips search a tag.
 *
 * ── WHY THE CARD IS NOT A LINK ANY MORE ─────────────────────────────────────
 * The owner asked for "открытие в лайтбоксе", so a click opens `window.Lb`. A card
 * that navigated away instead would make the lightbox unreachable, and a card that
 * did both would have one click with two outcomes. The post's own page is still
 * one click away — a dedicated anchor in the card's foot — because "open on the
 * source" is a real thing a reader wants and it must not be lost in the change.
 *
 * ── WHY THE TAGS ARE BUTTONS AND NOT SPANS ──────────────────────────────────
 * "По нажатию по тегам надо делать поиск" is only true if the chips are
 * reachable: a span with a click handler is invisible to Tab and to a screen
 * reader. They are real `<button>`s, and they sit OUTSIDE the plate's button
 * because a button inside a button is invalid HTML and the inner one wins the
 * click.
 *
 * ── WHAT THE CARD IS ALLOWED TO SAY ─────────────────────────────────────────
 * Only the fields the contract returns. No rating, no "already in your library"
 * flag: the endpoint does not return them, and a card that guesses is a card that
 * will be wrong. It says what a reader needs to decide whether to open: the
 * preview, where it came from, its score, its date, its tags, and — loudly —
 * whether it is AI-generated.
 *
 * ── WHY `is_ai` IS NOT A HOVER-ONLY CHIP ────────────────────────────────────
 * The owner's requirement is "visibly marked", and a mark that appears on hover
 * is not visible: most readers scan a grid without hovering, and a keyboard user
 * may never trigger it. So the AI mark is a permanent badge on the plate plus a
 * hatched edge on the media box.
 *
 * ── WHY THE PREVIEW IS PROXIED AND THE LINK IS NOT ──────────────────────────
 * `cdn.donmai.us` is IP-blocked for browsers, so preview URLs on those hosts go
 * through `proxiedCdnUrl()` (`shared/cdnProxy.ts` — the repo's existing rule).
 */

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowUp, PhArrowSquareOut, PhCheck, PhImageBroken, PhSparkle } from '@phosphor-icons/vue'

import { proxiedCdnUrl } from '../../../../shared/cdnProxy'
import { isSfwMasked, revealFile } from '../../../../shared/sfw'
import SfwVeil from '../../../../shared/sfw/SfwVeil.vue'
import { formatDate, formatScore } from '../format'
import type { NewPost } from '../types'

const props = defineProps<{
  post: NewPost
  /**
   * This post is already on disk. The feed page marks such a post instead of hiding
   * it (owner: «скачанное не исчезает, помечается "уже у тебя"»), and the mark is a
   * chip in the meta band plus a rule on the plate's left edge — the same pair the
   * feed strip draws, so the two sizes read as one vocabulary.
   */
  alreadyLocal?: boolean
  /**
   * Render the score. A feed post has none — the feed contract carries no votes — and
   * `formatScore(0)` would print `↑ 0`, which is a claim that the community scored it
   * zero. The card keeps the field (the wall still uses it) and hides the chip on the
   * one surface that has no score to show.
   */
  showScore?: boolean
}>()

const emit = defineEmits<{ open: []; 'pick-tag': [tag: string] }>()

const { t } = useI18n()

/**
 * ── SFW: THE CARD IS ITS OWN REVEAL, AND THE LIGHTBOX WAITS ──────────────────
 * A `NewPost` has no filesystem path — it is a post on somebody else's site — so
 * the reveal key is the pair the wall already keys its `v-for` on (`source:id`).
 * It is a client-side label for an in-memory set; nothing parses it, and it can
 * never collide with a library path because those start with `/`.
 *
 * While the mask is up, a click is intercepted (`preventDefault`) and only lifts
 * the plate — otherwise the first click would open the very media the reader was
 * trying to uncover. The second click opens it exactly as it always would. Same
 * rule as the tag manager's cards (`FilesTab.vue`) and the scan results
 * (`AutoResultsGrid.vue`); the plate is the passive `SfwVeil`, so there is no
 * button inside a button.
 */
const sfwKey = computed<string>(() => `${props.post.source}:${props.post.id}`)
const sfwMasked = computed<boolean>(() => isSfwMasked(sfwKey.value, 'tile'))

function onActivate(event: MouseEvent): void {
  if (sfwMasked.value) {
    event.preventDefault()
    revealFile(sfwKey.value, 'tile')
    return
  }
  emit('open')
}

/** Preview hosts can 403; a broken-image glyph is a state, a broken `<img>` is noise. */
const previewFailed = ref(false)

/**
 * `post.url` arrives in a remote booru's JSON, and Vue does not sanitise
 * `href`: a `javascript:` (or `data:`) value would execute on THIS origin when
 * the link is clicked. Only absolute http(s) URLs reach the anchor; anything
 * else is rendered inert.
 */
function safeHttpUrl(url: string | undefined | null): string {
  const raw = (url ?? '').trim()
  return /^https?:\/\//i.test(raw) ? raw : '#'
}

const postHref = computed<string>(() => safeHttpUrl(props.post.url))

const preview = computed<string>(() => proxiedCdnUrl(props.post.preview_url))
const score = computed<string>(() => (props.showScore === false ? '' : formatScore(props.post.score)))
const date = computed<string>(() => formatDate(props.post.created_at))

/** Two chips and a `+n`: the foot is one 42px band, not a paragraph. */
const VISIBLE_TAGS = 2
const shownTags = computed<string[]>(() => (props.post.tags ?? []).slice(0, VISIBLE_TAGS))
const hiddenTags = computed<number>(() => Math.max(0, (props.post.tags ?? []).length - VISIBLE_TAGS))
const allTags = computed<string>(() => (props.post.tags ?? []).join(', '))

const openLabel = computed<string>(() => t('mv.new.openOn', { source: props.post.source }))
const sourceLabel = computed<string>(() => t('mv.new.openSourceTab', { source: props.post.source }))
</script>

<template>
  <article
    class="nw-card"
    data-testid="nw-card"
    :data-source="post.source"
    :data-ai="post.is_ai ? 'true' : undefined"
    :data-local="alreadyLocal ? 'true' : undefined"
    :data-sfw-mask="sfwMasked ? 'true' : 'false'"
  >
    <button
      class="nw-card-hit"
      type="button"
      data-testid="nw-card-open"
      :title="openLabel"
      :aria-label="post.is_ai ? `${openLabel} — ${t('mv.new.aiBadgeAria')}` : openLabel"
      @click="onActivate"
    >
      <span class="nw-card-media" :data-ai="post.is_ai ? 'true' : undefined">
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
        <span v-else class="nw-card-broken" data-testid="nw-card-broken">
          <PhImageBroken :size="22" aria-hidden="true" />
          <span class="nw-card-broken-text">{{ t('mv.new.previewFailed') }}</span>
        </span>

        <!-- The plate. `.nw-card-media` is the positioned box and the veil never
             takes the pointer: the button underneath owns the reveal. -->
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
        <span class="nw-card-meta">
          <span v-if="alreadyLocal" class="nw-card-local" data-testid="nw-card-local">
            <PhCheck :size="9" weight="bold" aria-hidden="true" />
            {{ t('mv.new.feeds.alreadyLocal') }}
          </span>
          <span v-if="score !== ''" class="nw-card-score" data-testid="nw-card-score">
            <PhArrowUp :size="10" weight="bold" aria-hidden="true" />
            {{ score }}
          </span>
          <time v-if="date !== ''" class="nw-card-date">{{ date }}</time>
        </span>
      </span>
    </button>

    <!-- Outside the plate's button on purpose: nested buttons are invalid, and the
         inner one would swallow the click. -->
    <div class="nw-card-foot">
      <button
        v-for="tag in shownTags"
        :key="tag"
        class="nw-card-tag"
        type="button"
        data-testid="nw-card-tag"
        :aria-label="t('mv.new.searchTag', { tag })"
        @click="emit('pick-tag', tag)"
      >{{ tag }}</button>
      <span v-if="hiddenTags > 0" class="nw-card-tag nw-card-tag--more" data-testid="nw-card-more">
        {{ t('mv.new.tagMore', { n: hiddenTags }) }}
      </span>
      <span v-if="shownTags.length === 0" class="nw-card-tag nw-card-tag--more">
        {{ t('mv.new.noTags') }}
      </span>
      <a
        class="nw-card-src"
        data-testid="nw-card-source-link"
        :href="postHref"
        target="_blank"
        rel="noopener noreferrer"
        :aria-label="sourceLabel"
        :title="sourceLabel"
      >
        <PhArrowSquareOut :size="12" weight="bold" aria-hidden="true" />
      </a>
    </div>
  </article>
</template>

<style scoped>
/* The slot is an absolutely positioned box whose height IS the plate's height, so
   the tag band hangs below it (`top: 100%`) — the same contract the packer reserves
   through `extraHeights` (wall.ts). Nothing here measures anything. */
.nw-card {
  position: relative;
  height: 100%;
  min-width: 0;
}

.nw-card-hit {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: inherit;
  cursor: pointer;
}

.nw-card-hit:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 3px;
  border-radius: var(--radius-md);
}

.nw-card-media {
  position: relative;
  display: block;
  overflow: hidden;
  width: 100%;
  height: 100%;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition:
    box-shadow var(--transition),
    border-color var(--transition);
}

.nw-card-hit:hover .nw-card-media {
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
  /* Mandatory, not stylistic: the packer sized this box from the PAYLOAD ratio,
     and the source may serve a differently cropped preview. */
  object-fit: cover;
  transition: transform 0.35s ease;
}

.nw-card-hit:hover .nw-card-img {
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

.nw-card-broken-text {
  max-width: 100%;
  overflow-wrap: anywhere;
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

/* «Уже у тебя» — the same green the strip uses, on the same dark scrim. It comes
   BEFORE the score so the fact that answers "is this new?" is read first. */
.nw-card-local {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-right: auto;
  font-weight: 600;
  color: var(--brand);
}

/* The plate's left edge, the same rule the strip's thumb carries: a downloaded post
   is marked at both sizes, and the mark survives a white preview. */
.nw-card[data-local='true'] .nw-card-media {
  border-left: 2px solid var(--brand);
}

.nw-card-date {
  opacity: 0.85;
}

/* ---------- tags ----------
   Hangs under the plate in the band the packer reserved. One row, clipped rather
   than wrapped: a wrapped second row would collide with the next card. */
.nw-card-foot {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 42px;
  padding: 4px 2px 0;
  overflow: hidden;
}

.nw-card-tag {
  min-width: 0;
  max-width: 50%;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--radius-chip);
  background: var(--surface2);
  color: var(--text2);
  font-family: inherit;
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.nw-card-tag:hover {
  background: var(--surface3);
  color: var(--text);
}

.nw-card-tag:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 1px;
}

.nw-card-tag--more {
  flex-shrink: 0;
  background: transparent;
  border: 1px solid var(--border);
  cursor: default;
}

.nw-card-src {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-left: auto;
  padding: 3px;
  border-radius: var(--radius-chip);
  color: var(--text2);
  transition: color var(--transition), background var(--transition);
}

.nw-card-src:hover {
  color: var(--text);
  background: var(--surface2);
}

.nw-card-src:focus-visible {
  outline: 2px solid var(--v2c-primary);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .nw-card-media,
  .nw-card-img,
  .nw-card-tag,
  .nw-card-src {
    transition: none;
  }

  .nw-card-hit:hover .nw-card-img {
    transform: none;
  }
}
</style>
