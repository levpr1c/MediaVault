<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhTrash, PhWarning, PhX } from '@phosphor-icons/vue'
import { requestJson } from '../../shared/api'
import { useNotify } from '../../shared/notify'

/**
 * Trash view — the admin surface over `/api/trash` (src/app/routes/trash.py).
 *
 * STORE DECISION: no store slice. `useAdminStore` owns a SINGLE shared
 * `loading`/`error` pair that every view already reads, so parking a second
 * list there would make one view's spinner flip another's; and the trash is
 * exactly one screen with three calls. The fetch therefore lives here, on the
 * canonical `shared/api` helpers — which is what the admin KB asks for instead
 * of a new `fetchJson` wrapper.
 */

const { t, locale } = useI18n()
const { notify } = useNotify()

/** Mirrors `DEFAULT_RETENTION_DAYS` in src/app/services/trash.py:36. Repeated
 *  here on purpose: the confirmation must name the age the endpoint really uses. */
const RETENTION_DAYS = 30

interface TrashEntry {
  id: number
  path: string
  original_path: string
  size: number | null
  sha256: string | null
  deleted_at: string
  restored_at: string | null
  reason: string | null
}

interface TrashListResponse {
  ok?: boolean
  entries?: TrashEntry[]
  total?: number
}

/** `{error: snake}` — the only error shape this API returns. */
const ERROR_KEYS: Record<string, string> = {
  trash_entry_not_found: 'admin.trash.errNotFound',
  restore_refused: 'admin.trash.errRefused',
}

/** Reasons written by the backend (`services/trash.py` callers). Anything new
 *  lands on the raw snake string rather than on a blank cell. */
const REASON_KEYS: Record<string, string> = {
  replaced_by_original: 'admin.trash.reason.replacedByOriginal',
  superseded_by_original: 'admin.trash.reason.supersededByOriginal',
  remove_duplicates: 'admin.trash.reason.removeDuplicates',
  overwrite_redownload: 'admin.trash.reason.overwriteRedownload',
  containment_failed: 'admin.trash.reason.containmentFailed',
}

const entries = ref<TrashEntry[]>([])
const total = ref(0)
const loading = ref(false)
const loadError = ref('')
const restoringId = ref<number | null>(null)
const purgeOpen = ref(false)
const purging = ref(false)
const purgeError = ref('')

const isEmpty = computed(() => !loading.value && !loadError.value && entries.value.length === 0)

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const key = ERROR_KEYS[raw]
  return key ? t(key) : raw
}

function reasonLabel(reason: string): string {
  const key = REASON_KEYS[reason]
  return key ? t(key) : reason
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' })
}

/** 1536 → `1.5 KB`, edge cases fall back to an em dash (never `0 B` for null). */
function formatSize(size: number | null): string {
  if (size === null || !Number.isFinite(size) || size < 0) return '—'
  if (size < 1024) return `${size} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = size / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const data = await requestJson<TrashListResponse>('/api/trash')
    entries.value = data.entries ?? []
    total.value = typeof data.total === 'number' ? data.total : entries.value.length
  } catch (err) {
    loadError.value = errorText(err)
    entries.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

async function restoreEntry(entry: TrashEntry): Promise<void> {
  if (restoringId.value !== null) return
  restoringId.value = entry.id
  try {
    await requestJson<{ ok?: boolean }>(`/api/trash/${entry.id}/restore`, { method: 'POST' })
    notify(t('admin.trash.restored', { path: entry.original_path }), 'success')
    await load()
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    restoringId.value = null
  }
}

function askPurge(): void {
  purgeError.value = ''
  purgeOpen.value = true
}

async function confirmPurge(): Promise<void> {
  if (purging.value) return
  purging.value = true
  try {
    const data = await requestJson<{ removed?: number }>('/api/trash/purge', { method: 'POST' })
    purgeOpen.value = false
    notify(t('admin.trash.purged', { count: data.removed ?? 0 }), 'success')
    await load()
  } catch (err) {
    purgeError.value = errorText(err)
    notify(errorText(err), 'error')
  } finally {
    purging.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="trash-page adm-page fx-stagger">
    <div class="adm-head">
      <h1 class="adm-title">{{ t('admin.title.trash') }}</h1>
      <div class="trash-header-actions adm-actions">
        <span class="trash-total" data-role="trash-total">{{ t('admin.trash.summary', { count: total }) }}</span>
        <button class="db-btn db-btn-sm trash-refresh-btn" type="button" :disabled="loading" @click="load">
          {{ t('admin.trash.refresh') }}
        </button>
        <button class="db-btn db-btn-sm db-btn-danger trash-purge-btn" type="button" @click="askPurge">
          <PhTrash class="db-btn-icon" />
          {{ t('admin.trash.purgeExpired') }}
        </button>
      </div>
    </div>

    <div class="db-card">
      <div v-if="loadError" class="db-error-text trash-load-error">
        <PhWarning class="db-error-icon" />
        {{ loadError }}
      </div>

      <div v-else-if="loading" class="adm-empty trash-loading">{{ t('common.loading') }}</div>

      <div v-else-if="isEmpty" class="adm-empty trash-empty">
        <div>{{ t('admin.trash.empty') }}</div>
        <div class="trash-empty-hint">{{ t('admin.trash.emptyHint', { days: RETENTION_DAYS }) }}</div>
      </div>

      <div v-else class="trash-table-wrap adm-scroll-x">
        <table class="trash-table adm-table">
          <thead>
            <tr>
              <th>{{ t('admin.trash.colPath') }}</th>
              <th>{{ t('admin.trash.colDeleted') }}</th>
              <th>{{ t('admin.trash.colSize') }}</th>
              <th>{{ t('admin.trash.colReason') }}</th>
              <th class="trash-th-actions">{{ t('admin.trash.colActions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in entries" :key="entry.id" class="trash-row" :data-id="entry.id">
              <td class="trash-path" :title="entry.path">{{ entry.original_path }}</td>
              <td class="trash-deleted">{{ formatDate(entry.deleted_at) }}</td>
              <td class="trash-size">{{ formatSize(entry.size) }}</td>
              <td class="trash-reason">
                {{ entry.reason ? reasonLabel(entry.reason) : t('admin.trash.reasonUnknown') }}
              </td>
              <td class="trash-actions">
                <button
                  class="db-btn db-btn-sm trash-restore-btn"
                  type="button"
                  :disabled="restoringId !== null"
                  @click="restoreEntry(entry)"
                >
                  {{ t('admin.trash.restore') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Purge confirmation: names the exact effect, never a bare "are you sure" -->
    <div v-if="purgeOpen" class="db-modal">
      <div class="db-modal-box">
        <div class="db-modal-header">
          <h3 class="db-modal-title">{{ t('admin.trash.purgeConfirmTitle') }}</h3>
          <button class="db-modal-close" type="button" @click="purgeOpen = false"><PhX /></button>
        </div>
        <div class="db-modal-body">
          <p class="db-modal-text trash-purge-text">{{ t('admin.trash.purgeConfirm', { days: RETENTION_DAYS }) }}</p>
          <div v-if="purgeError" class="db-error-text">
            <PhWarning class="db-error-icon" />
            {{ purgeError }}
          </div>
        </div>
        <div class="db-modal-actions">
          <button class="db-btn" type="button" @click="purgeOpen = false">{{ t('common.cancel') }}</button>
          <button
            class="db-btn db-btn-danger trash-purge-confirm"
            type="button"
            :disabled="purging"
            @click="confirmPurge"
          >
            <PhTrash class="db-btn-icon" />
            {{ t('admin.trash.purgeConfirmAction') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Page frame, title, card, table and empty state are `.adm-*` in
   admin/style.css. `.trash-*` survives for the cells this table owns. */

.trash-total {
  font-size: 12px;
  font-weight: 600;
  color: var(--text2);
}

.trash-table tbody tr:hover td {
  background: var(--accent-glow);
}

.trash-th-actions {
  text-align: right;
}

.trash-path {
  font-weight: 600;
  color: var(--text);
  overflow-wrap: anywhere;
  min-width: 220px;
}

.trash-deleted,
.trash-size,
.trash-reason {
  color: var(--text2);
  white-space: nowrap;
}

.trash-actions {
  text-align: right;
  white-space: nowrap;
}

.trash-empty-hint {
  margin-top: 4px;
  color: var(--text2);
  font-size: 12px;
}

/* ─── Responsive ───
   On a phone each entry is one block: path, then date · size, then the reason,
   then Restore. Nothing needs a sideways swipe to be reachable. */
@media (max-width: 720px) {
  .trash-table-wrap {
    overflow: visible;
  }

  .trash-table,
  .trash-table tbody {
    display: block;
  }

  .trash-table thead {
    display: none;
  }

  .trash-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 12px;
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }

  .trash-row:last-child {
    border-bottom: none;
  }

  .trash-row td {
    display: block;
    padding: 0;
    border: 0;
    white-space: normal;
  }

  .trash-path {
    grid-column: 1 / -1;
    min-width: 0;
  }

  .trash-reason {
    grid-column: 1 / -1;
  }

  .trash-actions {
    grid-column: 1 / -1;
    text-align: left;
    margin-top: 4px;
  }

  .trash-restore-btn,
  .trash-purge-btn,
  .trash-refresh-btn {
    min-height: 44px;
  }
}
</style>
