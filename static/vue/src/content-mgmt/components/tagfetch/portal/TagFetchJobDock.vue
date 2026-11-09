<script setup lang="ts">
/**
 * TagFetchJobDock — 05 «Очередь задач», fixed at the bottom of the page.
 *
 * WHY A DOCK AND NOT A ROUTE: the queue is where work becomes visible, and it
 * has to be visible from every mode. It is the only surface in this portal that
 * is always mounted, which is also why the auto-scan stream is owned by the store
 * and not by mode 04 — a bar that disappears when you click a tab would be a
 * second, quieter version of the problem this screen exists to fix.
 *
 * THE LIST IS COMPOSED, NOT POLLED FROM ONE PLACE: `useTagfetchJobs` holds the
 * client-owned jobs (scan / iqdb / download) and composes the retry job from the
 * shared `useUntagged()` poll of `/api/tagfetch/retry/status`. See that composable's
 * header for why no new endpoint was needed.
 *
 * The × is honest about what it can do: a job with `cancellable: false` has no
 * backend cancel (retry and download), so the button drops the ENTRY and the
 * title says the work goes on. Pretending otherwise would teach the owner to
 * trust a control that does nothing.
 *
 * Height is published to the page as `--tfp-dock-h` (ResizeObserver, no viewport
 * sniffing), so the content never hides behind the dock when it grows to two jobs.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhCaretDown, PhCheck, PhWarningCircle, PhX } from '@phosphor-icons/vue'
import { cancelJob, clearFinished, dismissJob, type TagfetchJob } from '../../../composables/useTagfetchJobs'

const props = defineProps<{ jobs: TagfetchJob[]; running: number }>()

const emit = defineEmits<{ height: [px: number] }>()

const { t } = useI18n()

const open = ref(true)
const rootRef = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null

const queueWord = computed(() =>
  props.running === 1
    ? t('cm.tagfetch.portal.dock.runningOne', { n: props.running })
    : t('cm.tagfetch.portal.dock.runningMany', { n: props.running }),
)

const finished = computed(() => props.jobs.filter((job) => job.status !== 'running').length)

function publishHeight(): void {
  emit('height', rootRef.value?.offsetHeight ?? 0)
}

function toggle(): void {
  open.value = !open.value
  // Height depends on the body being in the DOM; measure on the next frame.
  window.requestAnimationFrame(publishHeight)
}

function onCancel(job: TagfetchJob): void {
  if (job.cancellable) cancelJob(job.id)
  else dismissJob(job.id)
}

function statusLabel(job: TagfetchJob): string {
  if (job.status === 'done') return t('cm.tagfetch.portal.dock.done')
  if (job.status === 'failed') return t('cm.tagfetch.portal.dock.failed')
  return job.percent === null ? '—' : `${job.percent}%`
}

defineExpose({ open: () => { open.value = true } })

onMounted(() => {
  publishHeight()
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    observer = new ResizeObserver(() => publishHeight())
    observer.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <section
    ref="rootRef"
    class="tfd"
    :class="{ 'tfd--shut': !open }"
    :aria-label="t('cm.tagfetch.portal.intents.queue.title')"
  >
    <div class="tfd-head">
      <span class="tfd-num">05</span>
      <h2 class="tfd-title">{{ t('cm.tagfetch.portal.intents.queue.title') }}</h2>
      <span v-if="running > 0" class="tfd-count">
        <i aria-hidden="true" />
        <span>{{ queueWord }}</span>
      </span>
      <span class="tfd-spacer" />
      <button
        v-if="finished > 0"
        type="button"
        class="tfd-clear"
        @click="clearFinished"
      >{{ t('cm.tagfetch.portal.dock.clear', { n: finished }) }}</button>
      <button
        type="button"
        class="tfd-toggle"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-label="open ? t('cm.tagfetch.portal.dock.collapse') : t('cm.tagfetch.portal.dock.expand')"
        @click="toggle"
      >
        <PhCaretDown :size="15" />
      </button>
    </div>

    <div v-if="open" class="tfd-body">
      <p v-if="jobs.length === 0" class="tfd-empty">{{ t('cm.tagfetch.portal.dock.empty') }}</p>
      <div v-else class="tfd-jobs">
        <article v-for="job in jobs" :key="job.id" class="tfd-job" :data-kind="job.kind">
          <div class="tfd-job-head">
            <span class="tfd-tag">{{ job.mode }}</span>
            <span class="tfd-job-title" :title="job.title">{{ job.title }}</span>
            <span class="tfd-metrics">
              <span v-if="job.total > 0"><b>{{ job.done }}</b> / {{ job.total }}</span>
              <span>{{ statusLabel(job) }}</span>
            </span>
            <button
              type="button"
              class="tfd-x"
              :class="{ 'tfd-x--dismiss': !job.cancellable }"
              :aria-label="job.cancellable
                ? t('cm.tagfetch.portal.dock.cancel')
                : t('cm.tagfetch.portal.dock.dismiss')"
              :title="job.cancellable
                ? t('cm.tagfetch.portal.dock.cancel')
                : t('cm.tagfetch.portal.dock.dismissHint')"
              @click="onCancel(job)"
            >
              <PhX :size="13" />
            </button>
          </div>

          <!-- A live bar sweeps; a finished one is a fact, not a percentage. A
               FAILED job shows an empty track — the 3 % floor belongs to a run
               that is still going, never to one that never got an answer. -->
          <div class="tfd-bar" :class="{ 'tfd-bar--live': job.status === 'running' }">
            <i
              :style="{
                width: job.status === 'done'
                  ? '100%'
                  : `${job.status === 'running' ? Math.max(job.percent ?? 4, 4) : 0}%`,
              }"
            />
          </div>

          <p class="tfd-log">
            <PhCheck v-if="job.status === 'done'" :size="12" />
            <PhWarningCircle v-else-if="job.status === 'failed'" :size="12" />
            <span>{{ job.log || t('cm.tagfetch.portal.dock.noLog') }}</span>
          </p>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tfd {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: var(--z-overlay);
  border-top: 1px solid var(--border-light);
  background: var(--surface);
  box-shadow: 0 -14px 34px var(--shadow);
}

.tfd-head {
  display: flex;
  align-items: center;
  gap: 11px;
  height: 42px;
  padding: 0 24px;
}

.tfd-num {
  padding: 1px 6px;
  border-radius: var(--radius-chip);
  background: var(--accent-glow);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  font-variant-numeric: tabular-nums;
}

.tfd-title {
  font-family: var(--font-heading);
  font-size: 12px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--text);
}

.tfd-count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, #f7b955 14%, transparent);
  color: #f7b955;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

[data-theme='light'] .tfd-count {
  color: #9a5b00;
}

.tfd-count i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  animation: tfd-pulse 1.8s ease-in-out infinite;
}

@keyframes tfd-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.28;
  }
}

.tfd-spacer {
  flex: 1;
}

.tfd-clear {
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 11.5px;
  padding: 4px 8px;
  cursor: pointer;
  transition: color var(--transition), background var(--transition);
}

.tfd-clear:hover {
  color: var(--text);
  background: var(--surface2);
}

.tfd-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), background var(--transition), transform var(--transition);
}

.tfd-toggle:hover {
  color: var(--text);
  background: var(--surface2);
}

.tfd--shut .tfd-toggle {
  transform: rotate(180deg);
}

.tfd-clear:focus-visible,
.tfd-toggle:focus-visible,
.tfd-x:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tfd-body {
  padding: 10px 24px 14px;
}

.tfd-empty {
  font-size: 12px;
  color: var(--text2);
}

/* One row of jobs; two jobs sit side by side and both stay whole. */
.tfd-jobs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
  gap: 0;
}

/* `min-width: 0` + `overflow: hidden` on the ITEM, and a shrinkable metrics
   cell: without them a long job title or a `flex: none` readout pushes the
   track's min-content past the viewport and one job takes a whole row. */
.tfd-job {
  min-width: 0;
  overflow: hidden;
  padding-right: 20px;
}

.tfd-job + .tfd-job {
  padding-left: 20px;
  border-left: 1px solid var(--border);
}

.tfd-job-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 8px;
}

.tfd-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  font-variant-numeric: tabular-nums;
}

.tfd-job-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.tfd-metrics {
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  gap: 8px;
  margin-left: auto;
  font-size: 11px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.tfd-metrics span + span::before {
  content: '·';
  margin-right: 8px;
  color: var(--border-light);
}

.tfd-metrics b {
  color: var(--text);
  font-weight: 600;
}

.tfd-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), background var(--transition);
}

.tfd-x:hover {
  color: var(--danger);
  background: var(--surface2);
}

.tfd-x--dismiss:hover {
  color: var(--text);
}

.tfd-bar {
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--surface3);
  overflow: hidden;
}

.tfd-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--transition-slow);
}

/* A live bar, not a progress readout: one amber sweep while it runs. */
.tfd-bar--live i {
  background: linear-gradient(90deg, var(--accent), #fbbf24, var(--accent));
  background-size: 220% 100%;
  animation: tfd-sweep 2.6s linear infinite;
}

@keyframes tfd-sweep {
  from {
    background-position: 0 0;
  }

  to {
    background-position: -220% 0;
  }
}

.tfd-log {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 10.5px;
  color: var(--text2);
}

.tfd-log svg {
  flex: none;
  color: var(--accent);
}

.tfd-log span {
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 760px) {
  .tfd-head,
  .tfd-body {
    padding-left: 16px;
    padding-right: 16px;
  }

  .tfd-jobs {
    grid-template-columns: minmax(0, 1fr);
  }

  .tfd-job {
    padding-right: 0;
  }

  .tfd-job + .tfd-job {
    margin-top: 10px;
    padding-top: 10px;
    padding-left: 0;
    border-left: 0;
    border-top: 1px solid var(--border);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tfd-count i,
  .tfd-bar--live i {
    animation: none !important;
  }

  .tfd-bar i,
  .tfd-toggle,
  .tfd-clear,
  .tfd-x {
    transition: none !important;
  }
}
</style>
