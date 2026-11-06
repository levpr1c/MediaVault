<script setup lang="ts">
/**
 * SamplesModal — замена локальных превью `sample_<HASH>.<ext>` оригиналами с сайта.
 *
 * `HASH` в имени файла — кэш-токен источника для ОРИГИНАЛА (md5 для rule34), поэтому
 * локальный файл хэшировать бессмысленно: у превью другой размер. Сопоставление идёт
 * через API сайта (`tags=md5:<HASH>`), а не по локальным байтам.
 *
 * Левая половина строки — файл на диске с его метаданными из БД, правая — оригинал
 * с сайта (подгружается лениво, по кнопке: N удалённых вызовов на один список — это
 * гарантированный таймаут). Ничего не заменяется без явной кнопки в строке.
 *
 * Список показывает ВСЁ, что лежит на диске, а не только то, что можно заменить:
 * 32-hex md5 (`ready`), то же имя с браузерным суффиксом `(1)` (`ready`), 32-hex без
 * строки в БД (`unindexed`) и 40-hex SHA-1 (`unresolvable`). Раньше первые фильтры
 * оставляли 3 строки из 27 и фича выглядела сломанной.
 *
 * Отказ поиска тоже называется своим именем: `network_error` — это прокси/сеть, а не
 * «поста нет», и у строки есть кнопка «ещё раз».
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhArrowsClockwise, PhX } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import ModalShell from '../../shared/modal/ModalShell.vue'
import { isSfwMasked, revealFile } from '../../shared/sfw'
import SfwPlate from '../../shared/sfw/SfwPlate.vue'

const { t } = useI18n()
const { notify } = useNotify()

/** `ready` — можно искать и заменить; остальные два состояния объясняются в строке. */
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

interface OriginalItem {
  url: string
  site?: string
  post_id?: string | null
  preview_url?: string | null
  tags: string[]
  tag_info?: Record<string, string>
  file_size?: number | null
  width?: number | null
  height?: number | null
}

interface LookupState {
  status: 'idle' | 'loading' | 'ok' | 'missing' | 'error'
  original?: OriginalItem
  /** Machine reason from the API (`not_on_site`, `network_error`, …) when there is none. */
  reason?: string
  /** The raw value typed into the manual field, re-sent with the replacement. */
  manual?: string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function readError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

/** Human sentence per refusal reason — a proxy timeout must not read as a miss. */
function reasonText(reason?: string): string {
  switch (reason) {
    case 'no_credentials':
      return t('admin.database.samplesReasonNoCredentials')
    case 'network_error':
      return t('admin.database.samplesReasonNetwork')
    case 'bad_payload':
      return t('admin.database.samplesReasonPayload')
    case 'not_on_site':
      return t('admin.database.samplesNotFound')
    case 'invalid_value':
      return t('admin.database.samplesReasonInvalid')
    case 'blocked_url':
      return t('admin.database.samplesReasonBlockedUrl')
    case 'sample_file_missing':
      return t('admin.database.samplesReasonFileMissing')
    case 'sample_not_found':
      return t('admin.database.samplesReasonRowGone')
    default:
      // Never print a raw snake_case code at the admin: every known one has copy above.
      return t('common.error')
  }
}

const open = ref(false)
const loading = ref(false)
const items = ref<SampleItem[]>([])
const total = ref(0)
const unindexed = ref(0)
const unresolvable = ref(0)
const missing = ref(0)
const lookups = reactive<Record<string, LookupState>>({})
const replacing = reactive<Record<string, boolean>>({})
/** Per-row text of the manual fallback field, kept out of `LookupState` on purpose. */
const manualInput = reactive<Record<string, string>>({})

const hasItems = computed(() => items.value.length > 0)
/** Global counts (not page-local): the summary must not change while paging. */
const readyCount = computed(() => Math.max(0, total.value - unindexed.value - unresolvable.value))
const truncated = computed(() => total.value > items.value.length)

function thumbUrl(item: SampleItem): string {
  return `/api/thumbnail?path=${encodeURIComponent(item.path)}`
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function formatDims(width?: number | null, height?: number | null): string {
  if (!width || !height) return '—'
  return `${width} × ${height}`
}

function tagList(tags: string | string[]): string[] {
  const raw = Array.isArray(tags) ? tags : tags.split(',')
  return raw.map((tag) => tag.trim()).filter((tag) => tag.length > 0)
}

function lookupOf(id: string): LookupState {
  const state = lookups[id]
  if (state) return state
  const fresh: LookupState = { status: 'idle' }
  lookups[id] = fresh
  return fresh
}

/** Non-throwing accessor for the template: `undefined` until the lookup succeeds. */
function originalOf(item: SampleItem): OriginalItem | undefined {
  const state = lookups[item.id]
  return state?.status === 'ok' ? state.original : undefined
}

function stateLabel(item: SampleItem): string {
  if (item.state === 'unresolvable') return t('admin.database.samplesStateUnresolvable')
  if (item.state === 'unindexed') return t('admin.database.samplesStateUnindexed')
  return ''
}

function stateWhy(item: SampleItem): string {
  if (item.state === 'unresolvable') return t('admin.database.samplesUnresolvableWhy')
  if (item.state === 'unindexed') return t('admin.database.samplesUnindexedWhy')
  return ''
}

/* ── SFW mode ──────────────────────────────────────────────────────────────
   Both halves of the row are the same comparison, so both are masked by the
   SAMPLE's own path: revealing one side reveals the pair, and there is exactly
   one reveal to perform. The box is the reveal (role + keydown on the box, no
   nested confirm button). The remote box is only masked once its picture has
   arrived — before that it holds the lookup button, and masking a loading state
   would hide nothing while making that button unreachable. */
function isMasked(item: SampleItem): boolean {
  return isSfwMasked(item.path)
}

function remoteMasked(item: SampleItem): boolean {
  return isMasked(item) && !!originalOf(item)
}

function revealSample(item: SampleItem): void {
  if (isMasked(item)) revealFile(item.path)
}

/**
 * The manual field is for the two cases the automatic lookup cannot serve: a name
 * whose token is not an md5 (`unresolvable`), and an automatic lookup that came back
 * empty or failed. Nothing is downloaded from it here — the server validates it.
 */
function showManual(item: SampleItem): boolean {
  const state = lookupOf(item.id)
  if (item.state === 'unresolvable') return state.status !== 'ok'
  return state.status === 'error' || state.status === 'missing'
}

function manualError(item: SampleItem): string {
  const state = lookupOf(item.id)
  return state.status === 'error' ? reasonText(state.reason) : ''
}

async function load(): Promise<void> {
  loading.value = true
  try {
    // 200 is the server's cap: the whole sample set must arrive in one page, or the
    // "cannot be replaced" explanation would describe rows the admin never sees.
    const resp = await fetch('/api/samples?per_page=200')
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as {
      samples?: SampleItem[]
      total?: number
      unindexed?: number
      unresolvable?: number
      missing?: number
    }
    items.value = data.samples ?? []
    total.value = data.total ?? items.value.length
    unindexed.value = data.unindexed ?? 0
    unresolvable.value = data.unresolvable ?? 0
    missing.value = data.missing ?? 0
    for (const key of Object.keys(lookups)) delete lookups[key]
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    loading.value = false
  }
}

function openSamples(): void {
  open.value = true
  void load()
}

async function lookup(item: SampleItem): Promise<void> {
  // `unindexed` is addressable too: the id is a digest of the path and the md5 lives
  // in the filename, so the row is only needed for tags.
  if (item.state === 'unresolvable') return
  const state = lookupOf(item.id)
  state.status = 'loading'
  delete state.reason
  try {
    const resp = await fetch(`/api/samples/${encodeURIComponent(item.id)}/original`)
    if (!resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as { error?: string; reason?: string }
      const reason = data.reason || data.error || `HTTP ${resp.status}`
      state.status = reason === 'not_on_site' ? 'missing' : 'error'
      state.reason = reason
      return
    }
    const data = (await resp.json()) as { original?: OriginalItem }
    if (!data.original) {
      state.status = 'missing'
      state.reason = 'not_on_site'
      return
    }
    state.original = data.original
    state.status = 'ok'
  } catch (err) {
    state.status = 'error'
    state.reason = errorText(err)
  }
}

async function replace(item: SampleItem): Promise<void> {
  const state = lookupOf(item.id)
  if (state.status !== 'ok') return
  replacing[item.id] = true
  try {
    // A manually resolved row re-sends its value: the server would otherwise re-run
    // the md5 lookup that already failed. It re-validates it before downloading.
    const resp = state.manual
      ? await fetch(`/api/samples/${encodeURIComponent(item.id)}/replace`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ manual: state.manual }),
        })
      : await fetch(`/api/samples/${encodeURIComponent(item.id)}/replace`, { method: 'POST' })
    if (!resp.ok) throw new Error(await readError(resp))
    notify(t('admin.database.samplesReplaced'), 'success')
    await load()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    delete replacing[item.id]
  }
}

/** Resolve a post id or an http(s) URL typed by the admin, then behave like `ready`. */
async function resolveManual(item: SampleItem): Promise<void> {
  const value = (manualInput[item.id] || '').trim()
  if (!value) return
  const state = lookupOf(item.id)
  state.status = 'loading'
  delete state.reason
  try {
    const resp = await fetch(`/api/samples/${encodeURIComponent(item.id)}/manual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manual: value }),
    })
    if (!resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as { error?: string; reason?: string }
      state.status = 'error'
      state.reason = data.reason || data.error || `HTTP ${resp.status}`
      return
    }
    const data = (await resp.json()) as { original?: OriginalItem }
    if (!data.original) {
      state.status = 'error'
      state.reason = 'bad_payload'
      return
    }
    state.original = data.original
    state.manual = value
    state.status = 'ok'
  } catch (err) {
    state.status = 'error'
    state.reason = errorText(err)
  }
}

defineExpose({ open: openSamples })
</script>

<template>
  <ModalShell
    v-if="open"
    overlay-class="db-modal"
    panel-class="db-modal-box db-modal-wide"
    @close="open = false"
  >
    <div class="db-modal-header">
      <h3 class="db-modal-title">{{ t('admin.database.samplesTitle') }}</h3>
      <button class="db-modal-close" @click="open = false"><PhX /></button>
    </div>

    <div class="db-modal-body">
      <p class="sm-hint">{{ t('admin.database.samplesHint') }}</p>

      <div v-if="loading" class="db-empty">{{ t('common.loading') }}</div>
      <div v-else-if="!hasItems" class="db-empty">{{ t('admin.database.samplesEmpty') }}</div>
      <template v-else>
        <div class="sm-summary">
          <span class="sm-count">{{ t('admin.database.samplesReadyCount', { count: readyCount }) }}</span>
          <span v-if="unindexed > 0" class="sm-count">
            {{ t('admin.database.samplesUnindexed', { count: unindexed }) }}
          </span>
          <span v-if="unresolvable > 0" class="sm-count">
            {{ t('admin.database.samplesUnresolvableCount', { count: unresolvable }) }}
          </span>
          <span v-if="missing > 0" class="sm-count sm-count-warn">
            {{ t('admin.database.samplesMissingCount', { count: missing }) }}
          </span>
          <span v-if="truncated" class="sm-count">
            {{ t('admin.database.samplesTruncated', { shown: items.length, total }) }}
          </span>
        </div>

        <div class="sm-rows">
          <div
            v-for="item in items"
            :key="item.id"
            class="sm-row"
            :data-sample="item.id"
            :data-sample-state="item.state"
          >
            <!-- Left: the file that is on disk right now -->
            <section class="sm-side">
              <div class="sm-side-label">{{ t('admin.database.samplesLocal') }}</div>
              <div
                class="sm-box"
                :data-sfw-mask="isMasked(item) ? 'true' : 'false'"
                :role="isMasked(item) ? 'button' : undefined"
                :tabindex="isMasked(item) ? 0 : undefined"
                @click="revealSample(item)"
                @keydown.enter.prevent="revealSample(item)"
                @keydown.space.prevent="revealSample(item)"
              >
                <img :src="thumbUrl(item)" :alt="item.name" loading="lazy" />
                <span v-if="isMasked(item)" class="sm-sfw">
                  <SfwPlate :interactive="false" />
                </span>
              </div>
              <div class="sm-meta">
                <span class="sm-name" :title="item.path">{{ item.name }}</span>
                <span class="sm-kv">
                  {{ t('admin.database.samplesDims') }}: {{ formatDims(item.width, item.height) }}
                </span>
                <span class="sm-kv">
                  {{ t('admin.database.samplesSize') }}: {{ formatBytes(item.size) }}
                </span>
                <span class="sm-kv">
                  {{ t('admin.database.samplesHash') }}: <code class="sm-code">{{ item.hash }}</code>
                </span>
                <span class="sm-kv">
                  {{ t('admin.database.samplesTags') }}:
                  <template v-if="tagList(item.tags).length">
                    <span
                      v-for="tag in tagList(item.tags)"
                      :key="tag"
                      class="sm-chip"
                      :data-sfw-mask="isMasked(item) ? 'true' : 'false'"
                    >{{ tag }}</span>
                  </template>
                  <template v-else>{{ t('admin.database.samplesNoTags') }}</template>
                </span>
              </div>
            </section>

            <!-- Right: the original on the site, fetched on demand — or the reason there is none -->
            <section class="sm-side">
              <div class="sm-side-label">{{ t('admin.database.samplesRemote') }}</div>

              <div v-if="item.state === 'unresolvable' && !originalOf(item)" class="sm-box">
                <div class="sm-stack">
                  <span class="sm-state" :data-state="item.state">{{ stateLabel(item) }}</span>
                  <span class="sm-placeholder">{{ stateWhy(item) }}</span>
                </div>
              </div>

              <template v-else>
                <div
                  class="sm-box"
                  :data-sfw-mask="remoteMasked(item) ? 'true' : 'false'"
                  :role="remoteMasked(item) ? 'button' : undefined"
                  :tabindex="remoteMasked(item) ? 0 : undefined"
                  @click="revealSample(item)"
                  @keydown.enter.prevent="revealSample(item)"
                  @keydown.space.prevent="revealSample(item)"
                >
                  <img
                    v-if="originalOf(item)"
                    :src="originalOf(item)!.preview_url || originalOf(item)!.url"
                    :alt="`original of ${item.name}`"
                    loading="lazy"
                  />
                  <span v-else-if="lookupOf(item.id).status === 'loading'" class="sm-placeholder">
                    {{ t('admin.database.samplesLooking') }}
                  </span>
                  <div
                    v-else-if="lookupOf(item.id).status === 'missing' || lookupOf(item.id).status === 'error'"
                    class="sm-stack"
                  >
                    <span
                      class="sm-placeholder"
                      :class="{ 'sm-error': lookupOf(item.id).status === 'error' }"
                    >{{ reasonText(lookupOf(item.id).reason) }}</span>
                    <button class="db-btn db-btn-sm sm-lookup" @click="lookup(item)">
                      {{ t('admin.database.samplesRetry') }}
                    </button>
                  </div>
                  <button v-else class="db-btn db-btn-sm sm-lookup" @click="lookup(item)">
                    {{ t('admin.database.samplesLookup') }}
                  </button>
                  <span v-if="remoteMasked(item)" class="sm-sfw">
                    <SfwPlate :interactive="false" />
                  </span>
                </div>

                <div v-if="originalOf(item)" class="sm-meta">
                  <span class="sm-kv">
                    {{ t('admin.database.samplesDims') }}:
                    {{ formatDims(originalOf(item)!.width, originalOf(item)!.height) }}
                  </span>
                  <span class="sm-kv">
                    {{ t('admin.database.samplesSize') }}: {{ formatBytes(originalOf(item)!.file_size) }}
                  </span>
                  <span class="sm-kv">
                    {{ t('admin.database.samplesTags') }}:
                    <template v-if="originalOf(item)!.tags.length">
                      <span
                        v-for="tag in originalOf(item)!.tags"
                        :key="tag"
                        class="sm-chip"
                        :data-sfw-mask="remoteMasked(item) ? 'true' : 'false'"
                      >{{ tag }}</span>
                    </template>
                    <template v-else>{{ t('admin.database.samplesNoTags') }}</template>
                  </span>
                </div>

                <!-- Still fully replaceable: the md5 is in the filename; only tags are unknown. -->
                <p v-if="item.state === 'unindexed'" class="sm-row-note">
                  <span class="sm-state" data-state="unindexed">{{ stateLabel(item) }}</span>
                  {{ stateWhy(item) }}
                </p>
              </template>

              <!-- Manual fallback: post id or original URL, validated server-side. -->
              <div v-if="showManual(item)" class="sm-manual">
                <label class="sm-manual-label" :for="`sm-manual-${item.id}`">
                  {{ t('admin.database.samplesManualLabel') }}
                </label>
                <div class="sm-manual-row">
                  <input
                    :id="`sm-manual-${item.id}`"
                    v-model="manualInput[item.id]"
                    class="sm-manual-input"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="t('admin.database.samplesManualPlaceholder')"
                    @keydown.enter.prevent="resolveManual(item)"
                  />
                  <button
                    class="db-btn db-btn-sm"
                    :disabled="!manualInput[item.id] || !manualInput[item.id]!.trim()"
                    @click="resolveManual(item)"
                  >
                    {{ t('admin.database.samplesManualSubmit') }}
                  </button>
                </div>
                <span v-if="manualError(item)" class="sm-manual-error">{{ manualError(item) }}</span>
              </div>
            </section>

            <!-- The only path that replaces anything -->
            <div class="sm-actions">
              <button
                class="db-btn db-btn-primary sm-replace"
                :disabled="!originalOf(item) || !!replacing[item.id]"
                @click="replace(item)"
              >
                <PhArrowsClockwise class="db-btn-icon" />
                {{ replacing[item.id] ? t('admin.database.samplesReplacing') : t('admin.database.samplesReplace') }}
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="db-modal-actions">
      <button class="db-btn" @click="open = false">{{ t('common.cancel') }}</button>
    </div>
  </ModalShell>
</template>

<style scoped>
.sm-hint {
  margin: 0 0 12px;
  color: var(--text2);
  font-size: 13px;
  line-height: 1.4;
}

.sm-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text2);
}

.sm-count-warn {
  color: var(--danger);
}

.sm-rows {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 62vh;
  overflow-y: auto;
}

.sm-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 12px;
  align-items: start;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
}

.sm-side {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.sm-side-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
}

/* Fixed box, image fitted inside it: the two panes stay aligned whatever the aspects. */
.sm-box {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 200px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface2);
  position: relative;
}

.sm-box img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transition: filter 160ms ease;
}

@media (prefers-reduced-motion: reduce) {
  .sm-box img {
    transition: none;
  }
}

/* SFW: blur the picture and keep the box, so neither pane changes height. */
.sm-box[data-sfw-mask='true'] img {
  filter: blur(18px) saturate(0.75);
}

.sm-box[data-sfw-mask='true'] {
  cursor: pointer;
}

.sm-box:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.sm-sfw {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  pointer-events: none;
}

.sm-chip[data-sfw-mask='true'] {
  filter: blur(6px);
  user-select: none;
}

.sm-stack {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  min-width: 0;
}

.sm-state {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
}

.sm-state[data-state='unresolvable'] {
  color: var(--danger);
}

.sm-placeholder {
  color: var(--text2);
  font-size: 13px;
  text-align: center;
  padding: 0 12px;
}

.sm-error {
  color: var(--danger);
}

.sm-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--text2);
  min-width: 0;
}

.sm-row-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text2);
}

/* Manual fallback: a post id or an original URL, both validated by the server. */
.sm-manual {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sm-manual-label {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text2);
}

.sm-manual-label {
  font-weight: 600;
}

.sm-manual-row {
  display: flex;
  gap: 8px;
}

.sm-manual-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface2);
  color: var(--text);
  font: inherit;
  font-size: 13px;
}

.sm-manual-input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.sm-manual-error {
  font-size: 12px;
  color: var(--danger);
}

.sm-name {
  width: 100%;
  color: var(--text);
  font-weight: 600;
  word-break: break-all;
}

.sm-code {
  font-size: 11px;
  color: var(--text2);
}

.sm-chip {
  display: inline-block;
  margin-right: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-glow);
  color: var(--text);
}

.sm-actions {
  display: flex;
  align-items: center;
  align-self: center;
}

@media (max-width: 900px) {
  .sm-row {
    grid-template-columns: minmax(0, 1fr);
  }

  .sm-actions {
    justify-content: flex-start;
  }
}
</style>
