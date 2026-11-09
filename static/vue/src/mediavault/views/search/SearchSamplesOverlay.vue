<script setup lang="ts">
/**
 * SearchSamplesOverlay — the sample browser that the search chrome opens.
 *
 * ── WHY IT EXISTS ───────────────────────────────────────────────────────────
 * The admin modal's «Ссылка на оригинал или id поста» field is gone, and the
 * owner asked for the workflow to move into search instead (2026-11-07):
 * «в поиске можно нажать кнопочку показать sample, чтобы открылось меню, поверх
 * основного, где будут в ряд показываться фото, которые sample, вторую нажмёшь —
 * там будет фото без тегов, которые БЫЛИ просканированы и помечаны ТЕГИ НЕ
 * НАЙДЕНЫ.» So this is a reader, not an editor: it shows the two piles the
 * library already keeps and never writes anything.
 *
 * ── THE TWO PILES, AND WHY THE SEGMENT LIVES IN THE PANEL ───────────────────
 *   · `samples`  — `GET /api/samples` (ADMIN ONLY). The `sample_<hash>` previews
 *                  the scanner saved, each with the state the endpoint computed:
 *                  `ready` (a `files` row exists), `unindexed` (on disk, never
 *                  indexed) or `unresolvable` (a SHA-1 name, so there is no md5 to
 *                  look anything up with).
 *   · `no_match` — `GET /api/tagfetch/untagged?state=no_match` (any authenticated
 *                  user). Files that WERE scanned and whose scan came back with
 *                  nothing.
 *
 * The owner's gesture is "press the button, then press it again for the other
 * pile". That is delivered as a two-segment control INSIDE the panel, and the
 * chrome button is a plain open/close toggle with `aria-expanded`. Reason: one
 * control that cycles piles and can also never close is a trap — press it twice
 * and the only way out is the ✕ or Esc, which nothing announces. With the
 * segments the reader can see both counts at once, jump straight to either, and
 * the header still says which pile is on screen. The chrome button re-renders
 * with `aria-expanded`, so the toggle is announced too.
 *
 * ── LAYERING: THE SPA'S ONE DIALOG DIALECT ──────────────────────────────────
 * `Teleport to="body"` + `position: fixed; inset: 0` + `z-index: 10010`, exactly
 * what `ContentSearchJrDialog.vue` — the only other dialog in this SPA — already
 * does. 10010 is deliberately the SAME number rather than one more step on an
 * invented ladder: it sits above the shared lightbox (10001) because this panel
 * is opened from the search chrome OVER the results, and it leaves
 * `NotifyHost`'s 10002 toasts readable underneath its scrim. No third dialect.
 *
 * ── PERMISSION ─────────────────────────────────────────────────────────────
 * `/api/samples` is `require_permission('admin')`. A non-admin never sees the
 * samples segment and never fires the request, so the panel cannot answer itself
 * with a 403 — it opens directly on `no_match`, the pile everybody may read. The
 * read follows `utils/shellAuth`'s contract: `#app` carries `data-role` /
 * `data-permissions`, an ABSENT role means "allowed" (the backend is the real
 * gate), and a present role goes through the `shared/perms` mirror.
 *
 * ── SFW ────────────────────────────────────────────────────────────────────
 * A new media surface, so it takes the shared mask and none of its own:
 * `isSfwMasked(path, 'tile')` / `revealFile(path, 'tile')` from `@/shared/sfw`,
 * `data-sfw-mask` on the card box, and `SfwPlate` on the reveal control — the
 * same split `GalleryGrid.vue` uses (the plate is a real `<button>`, a sibling of
 * the picture rather than a click handler on it, so there is exactly one
 * activation path). The blur itself is declared here, scoped, and names its own
 * surface root (`.ss-strip`), because `mediavault/style.css` warns that a generic
 * `[data-sfw-mask] img` rule would re-check and out-specify the masks other
 * surfaces tuned for themselves.
 *
 * ── i18n WITHOUT A PLUGIN DEPENDENCY ───────────────────────────────────────
 * `i18n.global.t`, the pattern `views/gallery/ui/gallery-i18n.ts` established:
 * `useI18n()` throws `Need to install with app.use` in any suite that mounts
 * without the plugin, and this component is reachable from
 * `ContentSearch.test.ts`, which mounts bare.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { PhArrowClockwise, PhX } from '@phosphor-icons/vue'
import i18n from '@/i18n'
import { hasPerm } from '@/shared/perms'
import { isSfwMasked, revealFile } from '@/shared/sfw'
import SfwPlate from '@/shared/sfw/SfwPlate.vue'
import { readShellAuth } from '../../utils/shellAuth'

const emit = defineEmits<{ close: [] }>()

function t(key: string, named?: Record<string, unknown>): string {
  return named === undefined ? i18n.global.t(key) : i18n.global.t(key, named)
}

/* ───────── Data shapes — read off the live endpoints, not guessed ───────── */

type SampleState = 'ready' | 'unindexed' | 'unresolvable'

interface SampleItem {
  id: string
  path: string
  name: string
  hash: string
  state: SampleState
  size: number
  width: number
  height: number
  mtime: number
  tags: string
}

interface UntaggedItem {
  path: string
  name: string
  type: string
  width: number
  height: number
  mtime: number
  tags: string
  state: string
  folder: string
}

interface SamplesPile {
  items: SampleItem[]
  total: number
  unindexed: number
  unresolvable: number
}

interface NoMatchPile {
  items: UntaggedItem[]
  /** `counts.no_match` — the size of the pile, not the size of one page. */
  count: number
  /** `counts.all` — every untagged file, so the readout can say "out of N". */
  all: number
}

type Segment = 'samples' | 'no_match'

/** The server's own cap (`samples.py:60` / `tagfetch_ops.UNTAGGED_PER_PAGE_CAP`). */
const PER_PAGE = 200

/* ───────── Permission ───────── */

/**
 * `true` for god/admin, `false` for everyone else — INCLUDING a shell with no role.
 *
 * The old version read "no role" as allowed. That was the fail-open half of
 * `utils/shellAuth`'s contract and it is now closed: `unknown` (no `data-role`) and
 * "not an admin" are different answers, and only the second is a role. Read per
 * evaluation, not once per module, so a shell re-render is never served a stale answer.
 */
const canSamples = computed<boolean>(() => {
  const shell = readShellAuth()
  return hasPerm(shell.role, shell.permissions, 'admin')
})

/* ───────── State ───────── */

const segment = ref<Segment>(canSamples.value ? 'samples' : 'no_match')

const samples = ref<SamplesPile | null>(null)
const samplesLoading = ref(false)
const samplesError = ref<string | null>(null)

const noMatch = ref<NoMatchPile | null>(null)
const noMatchLoading = ref(false)
const noMatchError = ref<string | null>(null)

const panelEl = ref<HTMLElement | null>(null)

/* ───────── Fetching ───────── */

async function loadSamples(): Promise<void> {
  if (samples.value !== null || samplesLoading.value) return
  samplesLoading.value = true
  samplesError.value = null
  try {
    const res = await fetch(`/api/samples?per_page=${PER_PAGE}`)
    if (!res.ok) {
      samplesError.value = res.status === 403 || res.status === 401 ? 'forbidden' : 'failed'
      return
    }
    const data = (await res.json()) as {
      samples?: SampleItem[]
      total?: number
      unindexed?: number
      unresolvable?: number
    }
    const items = Array.isArray(data.samples) ? data.samples : []
    samples.value = {
      items,
      total: typeof data.total === 'number' ? data.total : items.length,
      unindexed: typeof data.unindexed === 'number' ? data.unindexed : 0,
      unresolvable: typeof data.unresolvable === 'number' ? data.unresolvable : 0,
    }
  } catch {
    samplesError.value = 'failed'
  } finally {
    samplesLoading.value = false
  }
}

async function loadNoMatch(): Promise<void> {
  if (noMatch.value !== null || noMatchLoading.value) return
  noMatchLoading.value = true
  noMatchError.value = null
  try {
    const res = await fetch(`/api/tagfetch/untagged?state=no_match&per_page=${PER_PAGE}`)
    if (!res.ok) {
      noMatchError.value = res.status === 403 || res.status === 401 ? 'forbidden' : 'failed'
      return
    }
    const data = (await res.json()) as {
      items?: UntaggedItem[]
      counts?: { all?: number; no_match?: number }
    }
    const items = Array.isArray(data.items) ? data.items : []
    noMatch.value = {
      items,
      count: typeof data.counts?.no_match === 'number' ? data.counts.no_match : items.length,
      all: typeof data.counts?.all === 'number' ? data.counts.all : items.length,
    }
  } catch {
    noMatchError.value = 'failed'
  } finally {
    noMatchLoading.value = false
  }
}

/** Load the pile on screen; the other one waits until its segment is picked. */
function loadActive(): void {
  if (segment.value === 'samples') {
    if (canSamples.value) void loadSamples()
    return
  }
  void loadNoMatch()
}

watch(segment, () => loadActive())

function retry(): void {
  if (segment.value === 'samples') {
    samples.value = null
    samplesError.value = null
  } else {
    noMatch.value = null
    noMatchError.value = null
  }
  loadActive()
}

/* ───────── Derived readouts ───────── */

const shown = computed<SampleItem[] | UntaggedItem[]>(() => {
  if (segment.value === 'samples') return samples.value?.items ?? []
  return noMatch.value?.items ?? []
})

const loading = computed<boolean>(() =>
  segment.value === 'samples' ? samplesLoading.value : noMatchLoading.value,
)

const failure = computed<string | null>(() =>
  segment.value === 'samples' ? samplesError.value : noMatchError.value,
)

const isEmpty = computed<boolean>(() => !loading.value && failure.value === null && shown.value.length === 0)

/** The counts line: which pile you are looking at, and how big it really is. */
const meta = computed<string>(() => {
  if (segment.value === 'samples') {
    const pile = samples.value
    if (pile === null) return ''
    if (pile.total > pile.items.length) {
      return t('mv.samples.metaCapped', { shown: pile.items.length, count: pile.total })
    }
    return t('mv.samples.metaSamples', {
      count: pile.total,
      unindexed: pile.unindexed,
      unresolvable: pile.unresolvable,
    })
  }
  const pile = noMatch.value
  if (pile === null) return ''
  return t('mv.samples.metaNoMatch', { count: pile.count, all: pile.all })
})

const samplesCount = computed<number>(() => samples.value?.total ?? 0)
const noMatchCount = computed<number>(() => noMatch.value?.count ?? 0)

const stateKeys: Record<string, string> = {
  ready: 'mv.samples.stateReady',
  unindexed: 'mv.samples.stateUnindexed',
  unresolvable: 'mv.samples.stateUnresolvable',
  no_match: 'mv.samples.stateNoMatch',
  never_fetched: 'mv.samples.stateNeverFetched',
}

function stateLabel(state: string): string {
  return t(stateKeys[state] ?? 'mv.samples.stateNoMatch')
}

function thumbUrl(path: string): string {
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

/* ───────── SFW ───────── */

function masked(path: string): boolean {
  return isSfwMasked(path, 'tile')
}

function reveal(path: string): void {
  revealFile(path, 'tile')
}

/** A preview that 404s leaves the card's own surface, not a broken-image glyph. */
function hideBroken(e: Event): void {
  ;(e.target as HTMLImageElement).style.visibility = 'hidden'
}

function itemState(item: SampleItem | UntaggedItem): string {
  return 'state' in item ? item.state : ''
}

/* ───────── Dialog behaviour: Esc anywhere, focus in, close out ───────── */

function close(): void {
  emit('close')
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    close()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  panelEl.value?.focus()
  loadActive()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <div class="ss-overlay" @click.self="close">
      <section
        ref="panelEl"
        class="ss-panel"
        role="dialog"
        aria-modal="true"
        :aria-label="t('mv.samples.title')"
        tabindex="-1"
        data-testid="samples-panel"
      >
        <header class="ss-head">
          <div class="ss-head-text">
            <h2 class="ss-title">{{ t('mv.samples.title') }}</h2>
            <p class="ss-meta" data-testid="samples-meta">
              <span v-if="meta">{{ meta }}</span>
              <span v-else class="ss-meta-idle">{{ t('mv.samples.loading') }}</span>
            </p>
          </div>

          <!--
            The two piles. Absent entirely for a non-admin: there is nothing to
            switch between when only one pile may be read.
          -->
          <div v-if="canSamples" class="ss-segments" role="group" :aria-label="t('mv.samples.title')">
            <button
              type="button"
              class="ss-seg"
              :class="{ 'ss-seg--on': segment === 'samples' }"
              :aria-pressed="segment === 'samples'"
              data-testid="samples-seg-samples"
              @click="segment = 'samples'"
            >
              <span>{{ t('mv.samples.segSamples') }}</span>
              <span v-if="samples !== null" class="ss-seg-count">{{ samplesCount }}</span>
            </button>
            <button
              type="button"
              class="ss-seg"
              :class="{ 'ss-seg--on': segment === 'no_match' }"
              :aria-pressed="segment === 'no_match'"
              data-testid="samples-seg-no-match"
              @click="segment = 'no_match'"
            >
              <span>{{ t('mv.samples.segNoMatch') }}</span>
              <span v-if="noMatch !== null" class="ss-seg-count">{{ noMatchCount }}</span>
            </button>
          </div>

          <button
            type="button"
            class="ss-close"
            :aria-label="t('mv.samples.close')"
            data-testid="samples-close"
            @click="close"
          >
            <PhX :size="16" weight="bold" />
          </button>
        </header>

        <p v-if="segment === 'samples'" class="ss-hint">{{ t('mv.samples.hintSamples') }}</p>
        <p v-else class="ss-hint">{{ t('mv.samples.hintNoMatch') }}</p>

        <!-- Loading: static bones, not a shimmer. Nothing moves, so nothing to gate. -->
        <div v-if="loading" class="ss-strip ss-strip--loading" aria-busy="true">
          <div v-for="n in 6" :key="n" class="ss-item ss-item--bone">
            <div class="ss-thumb"></div>
            <div class="ss-bone-line"></div>
            <div class="ss-bone-line ss-bone-line--short"></div>
          </div>
        </div>

        <!-- Failure: one line, one retry, no raw status code on screen. -->
        <div v-else-if="failure" class="ss-state" data-testid="samples-error">
          <p class="ss-state-title">
            {{ failure === 'forbidden' ? t('mv.samples.forbidden') : t('mv.samples.error') }}
          </p>
          <button v-if="failure !== 'forbidden'" type="button" class="ss-retry" @click="retry">
            <PhArrowClockwise :size="14" weight="bold" />
            <span>{{ t('mv.samples.retry') }}</span>
          </button>
        </div>

        <!-- Empty: the two piles have two different "nothing", and neither is blank. -->
        <div v-else-if="isEmpty" class="ss-state" data-testid="samples-empty">
          <template v-if="segment === 'samples'">
            <p class="ss-state-title">{{ t('mv.samples.emptySamples') }}</p>
            <p class="ss-state-sub">{{ t('mv.samples.emptySamplesHint') }}</p>
          </template>
          <template v-else>
            <p class="ss-state-title">{{ t('mv.samples.emptyNoMatch') }}</p>
            <p class="ss-state-sub">{{ t('mv.samples.emptyNoMatchHint') }}</p>
          </template>
        </div>

        <!-- The row. One strip, scrolls sideways, never a second grid. -->
        <ul
          v-else
          class="ss-strip"
          role="list"
          :aria-label="segment === 'samples' ? t('mv.samples.segSamples') : t('mv.samples.segNoMatch')"
          data-testid="samples-strip"
        >
          <li
            v-for="item in shown"
            :key="item.path"
            class="ss-item"
            :data-path="item.path"
            :data-sfw-mask="masked(item.path) ? 'true' : 'false'"
            :data-state="itemState(item)"
          >
            <div class="ss-thumb" :class="{ 'ss-thumb--fit': segment === 'samples' }">
              <img
                :src="thumbUrl(item.path)"
                :alt="''"
                loading="lazy"
                decoding="async"
                @error="hideBroken"
              />
              <!--
                The reveal is a REAL button over the picture, and it only exists
                while the picture is masked — no dead control once it is lifted.
                `SfwPlate` is the passive variant: the button around it owns the
                accessible name, so the plate adds no second focus stop.
              -->
              <button
                v-if="masked(item.path)"
                type="button"
                class="ss-reveal"
                data-testid="samples-reveal"
                @click="reveal(item.path)"
              >
                <SfwPlate :interactive="false" />
              </button>
            </div>
            <p class="ss-name" :title="item.name">{{ item.name }}</p>
            <p class="ss-state-chip">{{ stateLabel(itemState(item)) }}</p>
          </li>
        </ul>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* ── The scrim: narrows everything behind it, takes no motion of its own
      beyond one fade that is gated at the foot of this file. ── */
.ss-overlay {
  position: fixed;
  inset: 0;
  z-index: 10010;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(0, 0, 0, 0.62);
  animation: ss-fade 140ms ease-out both;
}

/* ── The panel: a bottom drawer, because the content is a row of photographs
      and a row wants width. 16px = `--radius-lg`, the ladder's large surface. ── */
.ss-panel {
  width: 100%;
  max-height: min(72vh, 560px);
  display: flex;
  flex-direction: column;
  padding: 16px 24px 24px;
  /* The panel scrolls, never the page behind it: a wrapped header on a narrow
     screen must not push the close button off the drawer. */
  overflow-y: auto;
  border-top: 1px solid var(--border, #333);
  border-radius: var(--radius-lg, 16px) var(--radius-lg, 16px) 0 0;
  background: var(--surface, #1e1e1e);
  box-shadow: 0 -8px 32px rgba(0, 0, 0, 0.5);
  outline: none;
  animation: ss-rise 180ms cubic-bezier(0.16, 1, 0.3, 1) both;
}

.ss-panel:focus-visible {
  box-shadow:
    0 0 0 2px var(--v2c-primary, #6366f1),
    0 -8px 32px rgba(0, 0, 0, 0.5);
}

/* ── Header: title + readout on the left, segments and close on the right. ── */
.ss-head {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}

.ss-head-text {
  flex: 1 1 220px;
  min-width: 0;
}

.ss-title {
  margin: 0;
  font-family: var(--font-display, sans-serif);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text, #e0e0e0);
}

.ss-meta {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text2, #999);
  font-variant-numeric: tabular-nums;
}

.ss-meta-idle {
  opacity: 0.7;
}

/* ── Segments: the two piles. 4px gap is the ladder's first step. ── */
.ss-segments {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--border, #333);
  border-radius: var(--radius-md, 12px);
  background: var(--surface2, #2a2a2a);
}

.ss-seg {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--text2, #999);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 140ms ease-out,
    color 140ms ease-out;
}

.ss-seg:hover {
  color: var(--text, #e0e0e0);
}

.ss-seg--on {
  background: var(--v2c-primary, #6366f1);
  color: #fff;
}

.ss-seg--on:hover {
  color: #fff;
}

.ss-seg:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

.ss-seg-count {
  min-width: 20px;
  padding: 0 6px;
  border-radius: var(--radius-chip, 4px);
  background: var(--surface3, #383838);
  color: var(--text, #e0e0e0);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.ss-seg--on .ss-seg-count {
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
}

.ss-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--border, #333);
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--text2, #999);
  cursor: pointer;
  transition:
    color 140ms ease-out,
    border-color 140ms ease-out;
}

.ss-close:hover {
  color: var(--text, #e0e0e0);
  border-color: var(--border-light, #555);
}

.ss-close:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

.ss-hint {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text2, #999);
}

/* ── The row ──
   One horizontal strip. `overflow-x: auto` and NOT flex-wrap: the owner asked
   for «в ряд», and a wrapped strip silently becomes the grid this is meant not
   to be. The scrollbar sits on the strip, so the header never moves. ── */
.ss-strip {
  display: flex;
  gap: 12px;
  margin: 16px 0 0;
  padding: 0 0 8px;
  list-style: none;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scroll-snap-type: x proximity;
}

.ss-strip--loading {
  overflow: hidden;
}

.ss-item {
  position: relative;
  flex: 0 0 auto;
  width: 132px;
  margin: 0;
  scroll-snap-align: start;
}

.ss-thumb {
  position: relative;
  width: 132px;
  height: 132px;
  overflow: hidden;
  border: 1px solid var(--border, #333);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface2, #2a2a2a);
}

.ss-thumb img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  transition: filter 180ms ease-out;
}

/* A `sample_*` file IS a low-resolution preview: cropping it would hide the very
   thing the reader is inspecting, so this one segment letterboxes instead of
   covering. The library pile is a normal grid surface and keeps `cover`. */
.ss-thumb--fit img {
  object-fit: contain;
}

.ss-reveal {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ss-reveal:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: -2px;
}

/* ── The shared mask, this surface's own leg of it.
      Root-named (`.ss-strip`) for the reason `mediavault/style.css` gives: a bare
      `[data-sfw-mask] img` rule would silently re-check and out-specify the blur
      depths other surfaces tuned for themselves. The plate is `SfwPlate`; this is
      only the photograph's blur. ── */
html[data-sfw='true'] .ss-strip .ss-item[data-sfw-mask='true'] .ss-thumb img {
  filter: blur(22px) saturate(0.75);
}

.ss-name {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.3;
  color: var(--text, #e0e0e0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ss-state-chip {
  display: inline-block;
  margin: 4px 0 0;
  padding: 1px 6px;
  border-radius: var(--radius-chip, 4px);
  background: var(--surface2, #2a2a2a);
  color: var(--text2, #999);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
}

/* ── Non-content states ── */
.ss-state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 32px 0 8px;
}

.ss-state-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text, #e0e0e0);
}

.ss-state-sub {
  margin: 0;
  max-width: 62ch;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2, #999);
}

.ss-retry {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 1px solid var(--border, #333);
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--text, #e0e0e0);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 140ms ease-out;
}

.ss-retry:hover {
  border-color: var(--v2c-primary, #6366f1);
}

.ss-retry:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ── Loading bones: flat boxes. No shimmer, so there is nothing to gate and
      nothing arriving late behind the real previews. ── */
.ss-item--bone .ss-thumb {
  background: var(--surface2, #2a2a2a);
}

.ss-bone-line {
  height: 8px;
  margin: 8px 0 0;
  border-radius: var(--radius-chip, 4px);
  background: var(--surface2, #2a2a2a);
}

.ss-bone-line--short {
  width: 56%;
  margin-top: 4px;
}

@keyframes ss-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ss-rise {
  from {
    opacity: 0;
    transform: translateY(16px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ── The one gate. The drawer still appears and the mask still snaps on; it just
      arrives without the fade, the rise and the frost ramp. ── */
@media (prefers-reduced-motion: reduce) {
  .ss-overlay,
  .ss-panel {
    animation: none;
  }

  .ss-thumb img {
    transition: none;
  }

  .ss-seg,
  .ss-close,
  .ss-retry {
    transition: none;
  }
}

/* ── Narrow screens: the panel keeps the row, the header stacks. ── */
@media (max-width: 640px) {
  .ss-panel {
    padding: 12px 12px 16px;
  }

  .ss-segments {
    order: 3;
    width: 100%;
  }

  .ss-seg {
    flex: 1 1 0;
    justify-content: center;
  }
}
</style>
