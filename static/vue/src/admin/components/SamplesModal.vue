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

interface SampleItem {
  id: string
  path: string
  name: string
  hash: string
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
  message?: string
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

const open = ref(false)
const loading = ref(false)
const items = ref<SampleItem[]>([])
const unindexed = ref(0)
const lookups = reactive<Record<string, LookupState>>({})
const replacing = reactive<Record<string, boolean>>({})

const hasItems = computed(() => items.value.length > 0)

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

async function load(): Promise<void> {
  loading.value = true
  try {
    const resp = await fetch('/api/samples')
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { samples?: SampleItem[]; unindexed?: number }
    items.value = data.samples ?? []
    unindexed.value = data.unindexed ?? 0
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
  const state = lookupOf(item.id)
  state.status = 'loading'
  delete state.message
  try {
    const resp = await fetch(`/api/samples/${encodeURIComponent(item.id)}/original`)
    if (resp.status === 404) {
      const data = (await resp.json()) as { error?: string }
      state.status = data.error === 'original_not_found' ? 'missing' : 'error'
      state.message = data.error || 'HTTP 404'
      return
    }
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { original?: OriginalItem }
    if (!data.original) {
      state.status = 'missing'
      return
    }
    state.original = data.original
    state.status = 'ok'
  } catch (err) {
    state.status = 'error'
    state.message = errorText(err)
  }
}

async function replace(item: SampleItem): Promise<void> {
  const state = lookupOf(item.id)
  if (state.status !== 'ok') return
  replacing[item.id] = true
  try {
    const resp = await fetch(`/api/samples/${encodeURIComponent(item.id)}/replace`, { method: 'POST' })
    if (!resp.ok) throw new Error(await readError(resp))
    notify(t('admin.database.samplesReplaced'), 'success')
    await load()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    delete replacing[item.id]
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
      <div v-else class="sm-rows">
        <div v-for="item in items" :key="item.id" class="sm-row" :data-sample="item.id">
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

          <!-- Right: the original on the site, fetched on demand -->
          <section class="sm-side">
            <div class="sm-side-label">{{ t('admin.database.samplesRemote') }}</div>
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
              <span v-else-if="lookupOf(item.id).status === 'missing'" class="sm-placeholder">
                {{ t('admin.database.samplesNotFound') }}
              </span>
              <span v-else-if="lookupOf(item.id).status === 'error'" class="sm-placeholder sm-error">
                {{ lookupOf(item.id).message || t('common.error') }}
              </span>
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

      <p v-if="unindexed > 0" class="sm-note">
        {{ t('admin.database.samplesUnindexed', { count: unindexed }) }}
      </p>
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

.sm-note {
  margin: 12px 0 0;
  font-size: 12px;
  color: var(--text2);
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
