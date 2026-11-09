<script setup lang="ts">
/**
 * TagFetchLanding — «Что сделать с файлами?»: five numbered intents plus the
 * library readout. This is the screen that replaces the old two-card landing
 * («Ручной» / «Авто»), which named TOOLS and therefore had nothing to say.
 *
 * The cards are `<button>`s, not links: a mode is a lens over one page, and the
 * board collapses into a tab strip in place (see TagFetchView). The one card
 * that is not a mode — 05 «Очередь задач» — asks the dock to show itself, since
 * the queue is a place, not a route.
 *
 * The numbers on the cards are REAL (`counts` from the same endpoint the queue
 * uses). Where the mockup printed a promise this build cannot keep — model
 * proposals, an ETA — the card says so instead (see «предложения модели»).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowRight,
  PhFolder,
  PhImage,
  PhMagicWand,
  PhMagnifyingGlass,
  PhQueue,
  PhWarningCircle,
} from '@phosphor-icons/vue'
import TagFetchLibraryStrip from './TagFetchLibraryStrip.vue'
import type { TagfetchJob } from '../../../composables/useTagfetchJobs'
import type { UntaggedCounts, UntaggedFolderTotal } from '../../../composables/useUntagged'

export type PortalMode = 'search' | 'iqdb' | 'auto' | 'bulk'

const props = defineProps<{
  counts: UntaggedCounts
  folders: UntaggedFolderTotal[]
  filesTotal: number | null
  queueLoading: boolean
  queueError: string
  jobs: TagfetchJob[]
  running: number
}>()

const emit = defineEmits<{
  open: [mode: PortalMode]
  'show-dock': []
}>()

const { t } = useI18n()

const queueTotal = computed(() => props.counts.never_fetched + props.counts.no_match)

/** Two live bars at most: the card is a preview, the dock is the whole list. */
const runningJobs = computed(() =>
  props.jobs.filter((job) => job.status === 'running').slice(0, 2),
)

function percent(job: TagfetchJob): number {
  return job.percent ?? 4
}
</script>

<template>
  <div class="tl">
    <header class="tl-lede">
      <p class="tl-eyebrow">{{ t('cm.tagfetch.portal.eyebrow') }}</p>
      <h1 class="tl-h1">
        {{ t('cm.tagfetch.portal.titleBefore') }}
        <em>{{ t('cm.tagfetch.portal.titleEm') }}</em>{{ t('cm.tagfetch.portal.titleAfter') }}
      </h1>
      <p class="tl-sub">{{ t('cm.tagfetch.portal.sub') }}</p>
    </header>

    <div class="tl-board">
      <button type="button" class="tl-card tl-card--01" @click="emit('open', 'search')">
        <span class="tl-num">01</span>
        <span class="tl-icon"><PhMagnifyingGlass :size="22" /></span>
        <span class="tl-title">{{ t('cm.tagfetch.portal.intents.search.title') }}</span>
        <span class="tl-desc">{{ t('cm.tagfetch.portal.intents.search.desc') }}</span>
        <span class="tl-chips" aria-hidden="true">
          <span class="tl-demo">1girl</span>
          <span class="tl-demo">solo</span>
          <span class="tl-demo">long_hair</span>
          <span class="tl-demo tl-demo--dim">+2</span>
        </span>
        <span class="tl-foot">
          <span class="tl-mini">{{ t('cm.tagfetch.portal.intents.search.footSites') }}</span>
          <span class="tl-mini">{{ t('cm.tagfetch.portal.intents.search.footScope') }}</span>
        </span>
      </button>

      <button type="button" class="tl-card tl-card--03" @click="emit('open', 'auto')">
        <span class="tl-num">03</span>
        <span class="tl-icon"><PhMagicWand :size="22" /></span>
        <span class="tl-title">{{ t('cm.tagfetch.portal.intents.auto.title') }}</span>
        <span class="tl-desc">{{ t('cm.tagfetch.portal.intents.auto.desc') }}</span>
        <span class="tl-foot">
          <span class="tl-mini tl-mini--go">{{ queueTotal }} {{ t('cm.tagfetch.portal.intents.auto.footQueue') }}</span>
          <span class="tl-mini tl-mini--warn">{{ t('cm.tagfetch.portal.intents.auto.footNoModel') }}</span>
        </span>
      </button>

      <button type="button" class="tl-card tl-card--02" @click="emit('open', 'iqdb')">
        <span class="tl-num">02</span>
        <span class="tl-icon"><PhImage :size="22" /></span>
        <span class="tl-title">{{ t('cm.tagfetch.portal.intents.iqdb.title') }}</span>
        <span class="tl-desc">{{ t('cm.tagfetch.portal.intents.iqdb.desc') }}</span>
        <span class="tl-foot">
          <span class="tl-mini">{{ t('cm.tagfetch.portal.intents.iqdb.footWait') }}</span>
        </span>
      </button>

      <button type="button" class="tl-card tl-card--04" @click="emit('open', 'bulk')">
        <span class="tl-num">04</span>
        <span class="tl-icon"><PhFolder :size="22" /></span>
        <span class="tl-title">{{ t('cm.tagfetch.portal.intents.bulk.title') }}</span>
        <span class="tl-desc">{{ t('cm.tagfetch.portal.intents.bulk.desc') }}</span>
        <span class="tl-foot">
          <span class="tl-mini">{{ t('cm.tagfetch.portal.intents.bulk.foot') }}</span>
        </span>
      </button>

      <button type="button" class="tl-card tl-card--05" @click="emit('show-dock')">
        <span class="tl-num">05</span>
        <span class="tl-icon tl-icon--quiet"><PhQueue :size="22" /></span>
        <span class="tl-title">{{ t('cm.tagfetch.portal.intents.queue.title') }}</span>
        <span class="tl-desc">{{ t('cm.tagfetch.portal.intents.queue.desc') }}</span>

        <span v-if="runningJobs.length > 0" class="tl-bars">
          <span v-for="job in runningJobs" :key="job.id" class="tl-bar-item">
            <span class="tl-bar-label">
              <span class="tl-bar-name">{{ job.title }}</span>
              <span class="tl-bar-pct">{{ job.percent === null ? '—' : `${job.percent}%` }}</span>
            </span>
            <span class="tl-bar"><i :style="{ width: `${percent(job)}%` }" /></span>
          </span>
        </span>
        <span v-else class="tl-empty">
          <PhWarningCircle :size="14" />
          <span>{{ t('cm.tagfetch.portal.intents.queue.idle') }}</span>
        </span>
      </button>
    </div>

    <TagFetchLibraryStrip
      :counts="counts"
      :folders="folders"
      :files-total="filesTotal"
      :loading="queueLoading"
      :error="queueError"
    />

    <p class="tl-footnote">
      <PhArrowRight :size="13" />
      <span>{{ t('cm.tagfetch.portal.footnote') }}</span>
    </p>
  </div>
</template>

<style scoped>
.tl {
  padding: 0 0 4px;
}

/* ── Lede ─────────────────────────────────────────────────────────────────── */
.tl-lede {
  padding: 40px 0 26px;
  max-width: 940px;
}

.tl-eyebrow {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 16px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
}

.tl-eyebrow::after {
  content: '';
  flex: 1;
  max-width: 220px;
  height: 1px;
  background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 32%, transparent), transparent);
}

.tl-h1 {
  font-family: var(--font-heading);
  font-size: clamp(30px, 3.1vw, 44px);
  line-height: 1.03;
  letter-spacing: -0.03em;
  font-weight: 800;
  text-wrap: balance;
  color: var(--text);
}

.tl-h1 em {
  font-style: normal;
  color: var(--accent);
}

.tl-sub {
  margin-top: 16px;
  max-width: 66ch;
  font-size: 14px;
  line-height: 1.6;
  color: var(--text2);
  text-wrap: pretty;
}

/* ── Board: 12 columns, 6/6 over 4/4/4 ────────────────────────────────────── */
.tl-board {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 16px;
}

.tl-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0;
  min-width: 0;
  padding: 22px 22px 20px;
  text-align: left;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font-family: inherit;
  transition: border-color var(--transition), transform var(--transition), background var(--transition);
}

.tl-card:hover {
  border-color: var(--border-light);
  background: color-mix(in srgb, var(--surface) 88%, var(--surface3));
  transform: translateY(-2px);
}

.tl-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tl-card--01,
.tl-card--03 {
  grid-column: span 6;
  min-height: 236px;
}

.tl-card--02,
.tl-card--04,
.tl-card--05 {
  grid-column: span 4;
  min-height: 174px;
}

/* The one amber edge on the board: 03 is the entry whose whole premise is
   "these files have nothing, and there is work to do". */
.tl-card--03 {
  border-color: color-mix(in srgb, var(--accent) 32%, transparent);
}

.tl-card--03::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--accent);
}

.tl-num {
  position: absolute;
  top: 18px;
  right: 20px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tl-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  margin-bottom: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--accent);
}

.tl-icon--quiet {
  color: var(--text2);
}

.tl-title {
  display: block;
  font-size: 19px;
  line-height: 1.2;
  letter-spacing: -0.02em;
  font-weight: 700;
}

.tl-card--03 .tl-title {
  font-size: 20px;
}

.tl-desc {
  display: block;
  margin-top: 8px;
  max-width: 46ch;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--text2);
  text-wrap: pretty;
}

.tl-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 14px;
}

.tl-demo {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--bg);
  color: var(--text2);
  font-size: 11.5px;
}

.tl-demo--dim {
  border-style: dashed;
  color: #8f8f8f;
}

.tl-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: auto;
  padding-top: 18px;
}

.tl-mini {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.tl-mini--warn {
  background: color-mix(in srgb, #f7b955 14%, transparent);
  color: #f7b955;
}

.tl-mini--go {
  background: var(--accent-glow);
  color: var(--accent);
}

[data-theme='light'] .tl-mini--warn {
  color: #9a5b00;
}

/* ── Card 05: live bars, or the truth that nothing runs ──────────────────── */
.tl-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  margin-top: 14px;
}

.tl-bar-item {
  display: block;
}

.tl-bar-label {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tl-bar-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl-bar {
  display: block;
  height: 3px;
  margin-top: 5px;
  border-radius: var(--radius-pill);
  background: var(--surface3);
  overflow: hidden;
}

.tl-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--transition-slow);
}

.tl-empty {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  font-size: 11.5px;
  color: var(--text2);
}

.tl-footnote {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 22px;
  max-width: 92ch;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text2);
}

.tl-footnote svg {
  flex: none;
  margin-top: 2px;
}

@media (max-width: 1200px) {
  .tl-card--01,
  .tl-card--03 {
    grid-column: span 12;
    min-height: 0;
  }

  .tl-card--02,
  .tl-card--04,
  .tl-card--05 {
    grid-column: span 4;
  }
}

@media (max-width: 760px) {
  .tl-card--02,
  .tl-card--04,
  .tl-card--05 {
    grid-column: span 12;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tl-card,
  .tl-bar i {
    transition: none !important;
  }

  .tl-card:hover {
    transform: none;
  }
}
</style>
