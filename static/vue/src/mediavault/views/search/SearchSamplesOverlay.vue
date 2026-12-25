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
 * The panel is inline so the two piles read like a quiet library drawer beside
 * the search controls, in the same Obsidian surface vocabulary as the rest of
 * the page — no scrim, no stacking-context ladder, no focus trap.
 *
 * ── LAYERING: IN FLOW, NOT A MODAL ───────────────────────────────────────────
 * This reader is a collapsible section of the Search page, not a dialog. It is
 * mounted INSIDE `.cs-container` right under the source bar, pushes the results
 * down instead of covering them, and carries `role="region"` + `aria-label`
 * rather than `aria-modal`. The Samples button keeps `aria-expanded` /
 * `aria-controls`, so the open/close gesture stays announced. `Escape` closes
 * the panel unless the reader is typing in a field (autocomplete has first
 * refusal on Escape).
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
import { PhArrowClockwise, PhXCircle } from '@phosphor-icons/vue'
import i18n from '@/i18n'
import { hasPerm } from '@/shared/perms'
import { isSfwMasked, revealFile } from '@/shared/sfw'
import SfwPlate from '@/shared/sfw/SfwPlate.vue'
import { readShellAuth } from '../../utils/shellAuth'

const emit = defineEmits<{ close: [] }>()

function t(key: string, named?: Record<string, unknown>): string {
  return named === undefined ? i18n.global.t(key) : i18n.global.t(key, named)
}

/**
 * New keys can land in the locale JSON slightly after the component (the
 * orchestrator owns those files). `te` picks the translated string as soon as
 * it exists; the fallback keeps the UI readable until then.
 */
function tOr(key: string, fallback: string): string {
  return i18n.global.te(key) ? i18n.global.t(key) : fallback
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
const stripEl = ref<HTMLElement | null>(null)

/**
 * Mouse wheel over the horizontal strip scrolls it SIDEWAYS.
 *
 * A vertical wheel (the common desktop mouse) is translated into `scrollLeft`;
 * a horizontal trackpad delta (`deltaX`) is honoured as-is. `preventDefault()`
 * runs ONLY when the strip actually moved in that direction — at either end
 * the gesture falls through to the page so vertical scrolling still works.
 * Vue registers element listeners non-passively, so preventDefault is legal
 * here; the handler itself is passive-safe because it never assumes support.
 */
function onStripWheel(e: WheelEvent): void {
  const el = stripEl.value
  if (!el || isLoadingStrip.value) return
  const absX = Math.abs(e.deltaX)
  const absY = Math.abs(e.deltaY)
  const raw = absY >= absX ? e.deltaY : e.deltaX
  if (!raw) return
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (el.clientWidth || 320) : 1
  const delta = raw * unit
  const max = el.scrollWidth - el.clientWidth
  if (max <= 0) return
  const before = el.scrollLeft
  const next = Math.max(0, Math.min(max, before + delta))
  if (next === before) return
  e.preventDefault()
  el.scrollLeft = next
}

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
const isLoadingStrip = computed<boolean>(() => loading.value)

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

const stateTitleKeys: Record<string, string> = {
  ready: 'mv.samples.stateReadyTitle',
  unindexed: 'mv.samples.stateUnindexedTitle',
  unresolvable: 'mv.samples.stateUnresolvableTitle',
  no_match: 'mv.samples.stateNoMatchTitle',
  never_fetched: 'mv.samples.stateNeverFetchedTitle',
}

function stateTitle(state: string): string {
  const key = stateTitleKeys[state]
  return key ? tOr(key, stateLabel(state)) : stateLabel(state)
}

/** Open the clicked sample in the app's one Lightbox, paging across this pile. */
function openItem(index: number, item: SampleItem | UntaggedItem): void {
  const items = shown.value.map((entry) => ({
    path: entry.path,
    name: entry.name,
    tags: 'tags' in entry ? entry.tags : '',
    width: entry.width,
    height: entry.height,
  }))
  const at = Math.max(0, Math.min(index, items.length - 1))
  if (at !== index) return
  void item
  window.Lb?.open(at, items, { prefix: 'ss', tagPanel: false, arrowNav: true })
}

function thumbUrl(path: string): string {
  return `/api/thumbnail?path=${encodeURIComponent(path)}`
}

/* ───────── Natural-aspect strip thumbnails ─────────
 * Both piles show the photo at its own aspect: fixed strip height (176px),
 * width derived from item.width / item.height (clamped 120–320px), and the img
 * attributes carry the same ratio before the file loads. No square crop and no
 * `contain` letterbox bars. Unknown dimensions fall back to the image's
 * intrinsic aspect via CSS (`width: auto`). The photo is centred in its card and
 * the small state badge sits next to the filename instead of under it. */
const STRIP_HEIGHT = 176
const THUMB_MIN_WIDTH = 120
const THUMB_MAX_WIDTH = 320

function itemDimensions(item: SampleItem | UntaggedItem): { w: number; h: number } | null {
  const w = Number(item.width)
  const h = Number(item.height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return { w, h }
}

function thumbWidth(item: SampleItem | UntaggedItem): number | undefined {
  const dims = itemDimensions(item)
  if (!dims) return undefined
  const raw = Math.round(STRIP_HEIGHT * (dims.w / dims.h))
  return Math.min(THUMB_MAX_WIDTH, Math.max(THUMB_MIN_WIDTH, raw))
}

function itemAspectStyle(item: SampleItem | UntaggedItem): Record<string, string> | undefined {
  const width = thumbWidth(item)
  const dims = itemDimensions(item)
  if (width === undefined || !dims) return undefined
  return {
    '--ss-aspect': `${dims.w} / ${dims.h}`,
    '--ss-thumb-width': `${width}px`,
  }
}

function itemAspectClass(item: SampleItem | UntaggedItem): string {
  return itemDimensions(item) ? 'ss-thumb ss-thumb--sized' : 'ss-thumb'
}

function naturalWidth(item: SampleItem | UntaggedItem): number | undefined {
  return itemDimensions(item)?.w
}

function naturalHeight(item: SampleItem | UntaggedItem): number | undefined {
  return itemDimensions(item)?.h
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

/* ───────── Inline panel behaviour: Esc closes, focus stays put ───────── */

function close(): void {
  emit('close')
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  // The search field owns Escape for its autocomplete dropdown; the page-jump
  // input may use it too. Do not close the reader out from under a typing gesture.
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return
  }
  e.stopPropagation()
  close()
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  // Focus deliberately stays on the Samples trigger: this is an in-flow
  // disclosure, not a modal, so stealing focus would jump the scroll position.
  loadActive()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <section
    id="cs-samples-panel"
    ref="panelEl"
    class="ss-panel"
    role="region"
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
          <span>{{ tOr('mv.samples.segSimple', 'Simple') }}</span>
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
        <PhXCircle :size="20" weight="regular" aria-hidden="true" focusable="false" />
      </button>
    </header>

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
      ref="stripEl"
      class="ss-strip"
      role="list"
      :aria-label="segment === 'samples' ? t('mv.samples.segSamples') : tOr('mv.samples.segSimple', 'Simple')"
      data-testid="samples-strip"
      @wheel="onStripWheel"
    >
      <li
        v-for="(item, index) in shown"
        :key="item.path"
        class="ss-item"
        :data-path="item.path"
        :data-sfw-mask="masked(item.path) ? 'true' : 'false'"
        :data-state="itemState(item)"
        :style="itemAspectStyle(item)"
      >
        <div :class="itemAspectClass(item)">
          <button
            type="button"
            class="ss-open"
            data-testid="samples-open-item"
            :aria-label="item.name"
            :title="item.name"
            @click="openItem(index, item)"
          >
            <img
              :src="thumbUrl(item.path)"
              :width="naturalWidth(item)"
              :height="naturalHeight(item)"
              :alt="''"
              loading="lazy"
              decoding="async"
              @error="hideBroken"
            />
          </button>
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
        <div class="ss-caption">
          <p class="ss-name" :title="item.name">{{ item.name }}</p>
          <span class="ss-state-chip" :title="stateTitle(itemState(item))">
            {{ stateLabel(itemState(item)) }}
          </span>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
/* ── The inline panel: one quiet surface in the search flow. No scrim, no
      fixed layer, no z-index ladder: opening Samples pushes the results down
      rather than covering them. ── */
.ss-panel {
  width: 100%;
  display: flex;
  flex-direction: column;
  margin: 0 0 12px;
  padding: 16px;
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-md, 12px);
  background: var(--ob-well, var(--surface, #1e1e1e));
  box-shadow: 0 2px 10px var(--ob-shadow, rgba(0, 0, 0, 0.35));
  outline: none;
  animation: ss-fade 140ms ease-out both;
}

.ss-panel:focus-visible {
  box-shadow:
    0 0 0 2px var(--ob-focus, var(--v2c-primary, #6366f1)),
    0 2px 10px var(--ob-shadow, rgba(0, 0, 0, 0.35));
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
  font-family: var(--font-display, 'Unbounded', 'Medeo Sans', sans-serif);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--ob-ink, var(--text, #e0e0e0));
}

.ss-meta {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--ob-muted, var(--text2, #999));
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
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-md, 12px);
  background: var(--ob-ground, var(--surface2, #2a2a2a));
}

.ss-seg {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--ob-muted, var(--text2, #999));
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 140ms ease-out,
    color 140ms ease-out;
}

.ss-seg:hover {
  color: var(--ob-ink, var(--text, #e0e0e0));
}

.ss-seg--on {
  background: var(--ob-accent, var(--v2c-primary, #6366f1));
  color: var(--ob-accent-ink, #fff);
}

.ss-seg--on:hover {
  color: var(--ob-accent-ink, #fff);
}

.ss-seg:focus-visible {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: 2px;
}

.ss-seg-count {
  min-width: 20px;
  padding: 0 6px;
  border-radius: var(--radius-chip, 4px);
  background: var(--ob-well, var(--surface3, #383838));
  color: var(--ob-ink, var(--text, #e0e0e0));
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.ss-seg--on .ss-seg-count {
  background: color-mix(in srgb, var(--ob-accent-ink, #fff) 12%, transparent);
  color: var(--ob-accent-ink, #fff);
}

.ss-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--ob-muted, var(--text2, #999));
  cursor: pointer;
  transition:
    color 140ms ease-out,
    background-color 140ms ease-out;
}

.ss-close:hover {
  color: var(--ob-ink-bright, var(--text, #e0e0e0));
  background: var(--ob-raise, var(--surface2, #2a2a2a));
}

.ss-close:focus-visible {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: 2px;
}

/* ── The row ──
   One horizontal strip. `overflow-x: auto` and NOT flex-wrap: the owner asked
   for «в ряд», and a wrapped strip silently becomes the grid this is meant not
   to be. The scrollbar sits on the strip, so the header never moves. ── */
.ss-strip {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  margin: 16px 0 0;
  padding: 0 0 8px;
  list-style: none;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  /* NO scroll-snap: a trackpad sends many small horizontal deltas and proximity
     snapping kept pulling the strip back to the previous item, which made
     two-finger scrolling feel dead. Free scrolling matches wheel/finger. */
  scroll-snap-type: none;
  touch-action: pan-x;
  scrollbar-width: thin;
}

.ss-strip--loading {
  overflow: hidden;
}

.ss-item {
  position: relative;
  flex: 0 0 auto;
  width: auto;
  max-width: 540px;
  margin: 0;
  padding: 12px;
  display: flex;
  flex-direction: row-reverse;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-md, 12px);
  background: var(--ob-well, var(--surface, #1e1e1e));
}

/* Natural aspect on both piles: fixed 176px strip height, width from the
   item's own ratio (inline `--ss-thumb-width`, clamped 120–320px). Unknown
   dimensions fall back to width:auto + the image's intrinsic ratio. */
.ss-thumb {
  position: relative;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 176px;
  width: var(--ss-thumb-width, auto);
  min-width: 120px;
  max-width: 320px;
  overflow: hidden;
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-sm, 8px);
  background: var(--ob-ground, var(--surface2, #2a2a2a));
}

.ss-thumb img {
  display: block;
  height: 176px;
  width: auto;
  max-width: 320px;
  object-fit: cover;
  object-position: center;
  transition: filter 180ms ease-out;
}

/* Known dimensions: the box already has the exact aspect, so fill it edge to
   edge (no bars, no square crop; a sub-pixel rounding crop at most). */
.ss-thumb--sized img {
  width: 100%;
  height: 100%;
}

.ss-open {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
  color: inherit;
}

.ss-open:focus-visible {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: -2px;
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
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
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

.ss-caption {
  /* Horizontal card: text column on the LEFT — filename first, badge under it. */
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 140px;
  min-width: 0;
  max-width: 220px;
  margin-top: 0;
}

.ss-name {
  /* Owner: file names must be clear/crisp, in the app's own body face (Medeo
     Sans) — not a dim 11px ellipsis. Two wrapped lines, high-contrast ink. */
  width: 100%;
  margin: 0;
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: 0.01em;
  color: var(--ob-ink-bright, var(--text, #f2f4f6));
  overflow-wrap: anywhere;
  display: -webkit-box;
  /* Long sample names wrap up to 4 lines instead of truncating at 2, so the
     text column can stay narrow and the card saves horizontal room. */
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* The state badge sits beside the filename (owner: «поставь этот badge рядом
   с текстом») rather than as a third line under it. */
.ss-state-chip {
  flex: 0 0 auto;
  display: inline-block;
  align-self: flex-start;
  margin: 0;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--ob-raise, var(--surface2, #2a2a2a));
  color: var(--ob-ink, var(--text2, #b8bdc6));
  font-family: var(--font, 'Medeo Sans', sans-serif);
  font-size: 11px;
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
  color: var(--ob-ink, var(--text, #e0e0e0));
}

.ss-state-sub {
  margin: 0;
  max-width: 62ch;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ob-muted, var(--text2, #999));
}

.ss-retry {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 1px solid var(--ob-rule, var(--border, #333));
  border-radius: var(--radius-sm, 8px);
  background: transparent;
  color: var(--ob-ink, var(--text, #e0e0e0));
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 140ms ease-out;
}

.ss-retry:hover {
  border-color: var(--ob-focus, var(--v2c-primary, #6366f1));
}

.ss-retry:focus-visible {
  outline: 2px solid var(--ob-focus, var(--v2c-primary, #6366f1));
  outline-offset: 2px;
}

/* ── Loading bones: flat boxes. No shimmer, so there is nothing to gate and
      nothing arriving late behind the real previews. ── */
.ss-item--bone {
  width: 176px;
  padding: 0;
  border: 0;
  background: transparent;
}

.ss-item--bone .ss-thumb {
  width: 176px;
  background: var(--ob-raise, var(--surface2, #2a2a2a));
}

.ss-bone-line {
  height: 8px;
  margin: 8px 0 0;
  border-radius: var(--radius-chip, 4px);
  background: var(--ob-raise, var(--surface2, #2a2a2a));
}

.ss-bone-line--short {
  width: 56%;
  margin-top: 4px;
}

@keyframes ss-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* ── The one gate. The panel still appears and the mask still snaps on; it just
      arrives without the fade and the frost ramp. ── */
@media (prefers-reduced-motion: reduce) {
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
