<script setup lang="ts">
/**
 * TagFetchView — one page, four tools.
 *
 * WHAT THIS IS NOW. The previous revision opened on a five-card board titled
 * «Что сделать с файлами?» — a question the reader did not ask, answered with
 * paragraphs about how the modes work. The board is gone: the page opens on the
 * tab strip and the default mode, and each mode says only what it does.
 *
 * A MODE IS A LENS, NOT A ROUTE. The only URL state is `?mode=`, so a deep link
 * still opens the right tool without adding five SPA paths to
 * `_LIVE_CM_SPA_PATHS`. Unknown values fall back to the default.
 *
 * OWNERSHIP. This root creates the two long-lived pieces in its own setup, so
 * their lifetimes are the page's, not a mode's:
 *   · `useUntagged()` — the untagged queue (list + counts + retry poll);
 *   · `initTagfetchJobs()` — the dock registry and the auto-scan runner, which
 *     needs `media_dir` from `/api/settings` and must outlive the folder mode;
 *   · the dock height published as `--tfp-dock-h`.
 *
 * THE NUMBERS ARE A SNAPSHOT OF A SCOPED SET, AND THE PAGE NOW SAYS BOTH. A full
 * library scan (`tasks/scan_full.py`) rebuilds the database folder by folder, so
 * mid-scan the counts describe only the folders it has reached;
 * `useLibraryScan()` polls `/api/admin/scan-progress` for that state and the strip
 * prints one line about it. The set also has a COMICS SCOPE: 1688 of the live
 * 3054 rows are comic pages the queue hides by default, so the strip labels that
 * scope and can widen it (`useUntagged().includeComics`, the flag the request
 * actually sent). When the scan falls idle both figures are re-read — a promise
 * that «числа вырастут» has to be kept, not just made.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import TagFetchModeBar from '../components/tagfetch/portal/TagFetchModeBar.vue'
import TagFetchJobDock from '../components/tagfetch/portal/TagFetchJobDock.vue'
import TagFetchSearchMode from '../components/tagfetch/portal/TagFetchSearchMode.vue'
import TagFetchIqdbMode from '../components/tagfetch/portal/TagFetchIqdbMode.vue'
import TagFetchQueueMode from '../components/tagfetch/portal/TagFetchQueueMode.vue'
import TagFetchBulkMode from '../components/tagfetch/portal/TagFetchBulkMode.vue'
import TagFetchLibraryStrip from '../components/tagfetch/portal/TagFetchLibraryStrip.vue'
import { DEFAULT_MODE, PORTAL_MODES } from '../components/tagfetch/portal/modes'
import type { PortalMode } from '../components/tagfetch/portal/modes'
import { useUntagged } from '../composables/useUntagged'
import { useLibraryScan } from '../composables/useLibraryScan'
import { initTagfetchJobs, useTagfetchJobs } from '../composables/useTagfetchJobs'
import { errorText } from '../utils'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

function modeFromQuery(raw: unknown): PortalMode | null {
  return typeof raw === 'string' && (PORTAL_MODES as readonly string[]).includes(raw)
    ? (raw as PortalMode)
    : null
}

const mode = ref<PortalMode>(modeFromQuery(route.query.mode) ?? DEFAULT_MODE)

// The queue singleton: created here so its poll binds to the page's lifetime.
const { counts, loading: queueLoading, error: queueError, includeComics, load, setIncludeComics } =
  useUntagged()

const { jobs, running } = useTagfetchJobs()

// ── /api/settings → media_dir (only the folder mode needs it, the runner wants it)

const mediaDir = ref('')
const settingsError = ref('')

async function loadSettings(): Promise<void> {
  try {
    const resp = await fetch('/api/settings')
    if (!resp.ok) throw new Error(String(resp.status))
    const data = (await resp.json()) as { media_dir?: string }
    mediaDir.value = data.media_dir ?? ''
  } catch (err) {
    settingsError.value = errorText(err)
  }
}

// ── library size: `/api/gallery` answers `total` as a COUNT, not a guess. ─────

const filesTotal = ref<number | null>(null)

async function loadFilesTotal(): Promise<void> {
  try {
    const resp = await fetch('/api/gallery?page=1&per_page=1')
    if (!resp.ok) return
    const data = (await resp.json()) as { total?: number }
    if (typeof data.total === 'number') filesTotal.value = data.total
  } catch {
    // The strip simply omits the figure; it never prints an estimate.
  }
}

// ── is the library being rebuilt? → one line next to the counts ─────────────

const { scan } = useLibraryScan()

// A finished scan changed the database, so the snapshot it left behind has to
// be re-read: the strip's «числа вырастут» would be a lie otherwise.
watch(
  () => scan.value.active,
  (active, wasActive) => {
    if (wasActive && !active) {
      void load()
      void loadFilesTotal()
    }
  },
)

// ── dock height → page padding ──────────────────────────────────────────────

const dockHeight = ref(0)
const dockRef = ref<InstanceType<typeof TagFetchJobDock> | null>(null)

const pageStyle = computed(() => ({ '--tfp-dock-h': `${dockHeight.value}px` }))

function showDock(): void {
  dockRef.value?.open()
}

function onDockHeight(px: number): void {
  dockHeight.value = px
}

// ── mode switching (query-synced, no new route) ─────────────────────────────

function setMode(next: PortalMode): void {
  mode.value = next
  void router.replace({ query: { ...route.query, mode: next } })
}

onMounted(async () => {
  void load()
  void loadFilesTotal()
  await loadSettings()
  initTagfetchJobs({
    mediaDir,
    t: (key, params) => (params ? t(key, params) : t(key)),
  })
})
</script>

<template>
  <div class="tfp" :style="pageStyle">
    <header class="tfp-head">
      <h1 class="tfp-title">{{ t('cm.tagfetch.portal.title') }}</h1>
      <TagFetchModeBar :mode="mode" @go="setMode" />
      <button type="button" class="tfp-queue" @click="showDock">
        {{ t('cm.tagfetch.portal.dock.title') }}
        <b v-if="running > 0">{{ running }}</b>
      </button>
    </header>

    <TagFetchLibraryStrip
      :counts="counts"
      :files-total="filesTotal"
      :error="queueError"
      :scan="scan"
      :include-comics="includeComics"
      @toggle-scope="setIncludeComics(!includeComics)"
    />

    <!-- `v-show` on the untagged mode would keep its poll alive in every other
         mode; the queue singleton lives above, so a remount reads the same
         objects and loses nothing. -->
    <TagFetchBulkMode
      v-if="mode === 'bulk'"
      :media-dir="mediaDir"
      :settings-error="settingsError"
    />
    <TagFetchQueueMode v-else-if="mode === 'auto'" />
    <TagFetchIqdbMode v-else-if="mode === 'iqdb'" />
    <TagFetchSearchMode v-else />

    <TagFetchJobDock ref="dockRef" :jobs="jobs" :running="running" @height="onDockHeight" />
  </div>
</template>

<style scoped>
.tfp {
  padding: 20px 24px calc(var(--tfp-dock-h, 0px) + 26px);
  min-height: 100%;
}

.tfp-head {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding-bottom: 10px;
}

.tfp-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 22px;
  font-weight: 750;
  letter-spacing: -0.02em;
  color: var(--text);
}

.tfp-queue {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.tfp-queue:hover {
  color: var(--text);
  border-color: var(--border-light);
}

.tfp-queue b {
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}

.tfp-queue:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 760px) {
  .tfp {
    padding-left: 16px;
    padding-right: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tfp-queue {
    transition: none !important;
  }
}
</style>
