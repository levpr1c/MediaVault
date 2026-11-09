<script setup lang="ts">
/**
 * TagFetchView — THE PORTAL. One page, five intents.
 *
 * WHAT CHANGED AND WHY. The old landing was two cards, «Ручной» and «Авто» —
 * names of TOOLS, which is why the screen had nothing to say. This one asks «что
 * сделать с файлами?» and answers with five intents built from what already
 * exists: the content search (01), the IQDB lookup that never had a UI (02), the
 * untagged queue (03), the folder-scope auto-scan (04), and the queue of running
 * jobs (05) as a DOCK rather than a route — because work started by any mode has
 * to stay visible from every mode.
 *
 * A MODE IS A LENS, NOT A ROUTE. Picking an intent collapses the board into a
 * tab strip; «← Все способы» and Esc put it back. The only URL state is
 * `?mode=search|iqdb|auto|bulk`, so a deep link still opens the right lens
 * without five SPA paths in `_LIVE_CM_SPA_PATHS`.
 *
 * OWNERSHIP. This root creates the three long-lived pieces in its own setup, so
 * their lifetimes are the portal's, not a mode's:
 *   · `useUntagged()` — the queue singleton (list + counts + retry poll);
 *   · `initTagfetchJobs()` — the dock registry and the auto-scan runner, which
 *     needs `media_dir` from `/api/settings` and must outlive mode 04;
 *   · the dock height published as `--tfp-dock-h`.
 *
 * The `/tagfetch/manual` per-file screen is deliberately untouched and still
 * reachable: it is the one flow with no obvious home among the five (mockup
 * open question 2), and deleting it would delete capability, not just a screen.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import TagFetchLanding, { type PortalMode } from '../components/tagfetch/portal/TagFetchLanding.vue'
import TagFetchModeBar from '../components/tagfetch/portal/TagFetchModeBar.vue'
import TagFetchJobDock from '../components/tagfetch/portal/TagFetchJobDock.vue'
import TagFetchSearchMode from '../components/tagfetch/portal/TagFetchSearchMode.vue'
import TagFetchIqdbMode from '../components/tagfetch/portal/TagFetchIqdbMode.vue'
import TagFetchQueueMode from '../components/tagfetch/portal/TagFetchQueueMode.vue'
import TagFetchBulkMode from '../components/tagfetch/portal/TagFetchBulkMode.vue'
import { useUntagged } from '../composables/useUntagged'
import { initTagfetchJobs, useTagfetchJobs } from '../composables/useTagfetchJobs'
import { errorText } from '../utils'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const MODES: readonly PortalMode[] = ['search', 'iqdb', 'auto', 'bulk']

function modeFromQuery(raw: unknown): PortalMode | null {
  return typeof raw === 'string' && (MODES as readonly string[]).includes(raw)
    ? (raw as PortalMode)
    : null
}

const mode = ref<PortalMode | null>(modeFromQuery(route.query.mode))

// The queue singleton: created here so its poll binds to the portal's lifetime.
const { counts, folders, loading: queueLoading, error: queueError, load } = useUntagged()

const { jobs, running } = useTagfetchJobs()

// ── /api/settings → media_dir (only mode 04 needs it, the scan runner wants it) ─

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

// ── library size. `total` from the gallery endpoint is a COUNT, not a guess;
//    the untagged numbers keep coming from their own endpoint. ────────────────

const filesTotal = ref<number | null>(null)

async function loadFilesTotal(): Promise<void> {
  try {
    const resp = await fetch('/api/gallery?page=1&per_page=1')
    if (!resp.ok) return
    const data = (await resp.json()) as { total?: number }
    if (typeof data.total === 'number') filesTotal.value = data.total
  } catch {
    // The header simply omits the figure; it never prints an estimate.
  }
}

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

function setMode(next: PortalMode | null): void {
  mode.value = next
  const query = { ...route.query }
  if (next === null) delete query.mode
  else query.mode = next
  void router.replace({ query })
}

function onBack(): void {
  setMode(null)
}

function onEsc(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (mode.value === null) return
  // Esc inside a text field belongs to the field first.
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  setMode(null)
}

const scopeLine = computed(() => {
  switch (mode.value) {
    case 'search':
      return t('cm.tagfetch.portal.intents.search.desc')
    case 'iqdb':
      return t('cm.tagfetch.portal.intents.iqdb.desc')
    case 'auto':
      return t('cm.tagfetch.portal.scope.auto', {
        all: counts.value.all,
        never: counts.value.never_fetched,
        miss: counts.value.no_match,
      })
    case 'bulk':
      return t('cm.tagfetch.portal.intents.bulk.desc')
    default:
      return ''
  }
})

onMounted(async () => {
  window.addEventListener('keydown', onEsc)
  void load()
  void loadFilesTotal()
  await loadSettings()
  initTagfetchJobs({
    mediaDir,
    t: (key, params) => (params ? t(key, params) : t(key)),
  })
})

onUnmounted(() => {
  window.removeEventListener('keydown', onEsc)
})
</script>

<template>
  <div class="tfp" :style="pageStyle">
    <TagFetchLanding
      v-if="mode === null"
      :counts="counts"
      :folders="folders"
      :files-total="filesTotal"
      :queue-loading="queueLoading"
      :queue-error="queueError"
      :jobs="jobs"
      :running="running"
      @open="setMode"
      @show-dock="showDock"
    />

    <template v-else>
      <TagFetchModeBar :mode="mode" :scope="scopeLine" @back="onBack" @go="setMode" />

      <TagFetchSearchMode v-if="mode === 'search'" />
      <TagFetchIqdbMode v-else-if="mode === 'iqdb'" @open-auto="setMode('auto')" />
      <TagFetchQueueMode v-else-if="mode === 'auto'" />
      <TagFetchBulkMode
        v-else
        :media-dir="mediaDir"
        :settings-error="settingsError"
        :folders="folders"
      />
    </template>

    <TagFetchJobDock ref="dockRef" :jobs="jobs" :running="running" @height="onDockHeight" />
  </div>
</template>

<style scoped>
.tfp {
  padding: 20px 24px calc(var(--tfp-dock-h, 0px) + 26px);
  min-height: 100%;
}

@media (max-width: 760px) {
  .tfp {
    padding-left: 16px;
    padding-right: 16px;
  }
}
</style>
