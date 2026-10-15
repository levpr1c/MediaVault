<script setup lang="ts">
/**
 * DuplicatesModal — поиск и удаление дубликатов (админка).
 * Extracted from admin/views/DatabaseView.vue verbatim (state + template).
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import ModalShell from '../../shared/modal/ModalShell.vue'

const { t } = useI18n()
const { notify } = useNotify()

interface DupFile {
  path: string
  name: string
  size: number
  type: string
  folder_type: string
  tags: string
  is_sample?: boolean
  keeper?: boolean
  remove?: boolean
}
interface DupGroup {
  key: string
  files: DupFile[]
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

const dupModal = ref(false)
const dupLoading = ref(false)
const dupGroups = ref<DupGroup[]>([])

function openFindDuplicates(): void {
  dupModal.value = true
  dupLoading.value = true
  dupGroups.value = []
  void (async () => {
    try {
      const resp = await fetch('/api/find-duplicates', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { groups?: DupGroup[] }
      dupGroups.value = data.groups ?? []
      if (dupGroups.value.length === 0) {
        dupModal.value = false
        notify(t('admin.database.noDuplicates'), 'success')
      }
    } catch (err) {
      dupModal.value = false
      notify(errorText(err), 'error')
    } finally {
      dupLoading.value = false
    }
  })()
}

function toggleDup(f: DupFile): void {
  f.remove = !f.remove
}

async function removeSelectedDup(): Promise<void> {
  const paths = dupGroups.value.flatMap((g) => g.files.filter((f) => f.remove).map((f) => f.path))
  if (paths.length === 0) {
    notify(t('admin.database.noSelection'), 'error')
    return
  }
  try {
    const resp = await fetch('/api/remove-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    dupModal.value = false
    notify(t('admin.database.done'), 'success')
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

defineExpose({ open: openFindDuplicates })
</script>

<template>
  <ModalShell v-if="dupModal" overlay-class="db-modal" panel-class="db-modal-box db-modal-wide" @close="dupModal = false">
      <div class="db-modal-header">
        <h3 class="db-modal-title">{{ t('admin.database.findDuplicates') }}</h3>
        <button class="db-modal-close" @click="dupModal = false"><PhX /></button>
      </div>
      <div class="db-modal-body">
        <div v-if="dupLoading" class="db-empty">{{ t('common.loading') }}</div>
        <div v-else-if="dupGroups.length === 0" class="db-empty">{{ t('admin.database.noDuplicates') }}</div>
        <div v-else class="db-dup-groups">
          <div v-for="g in dupGroups" :key="g.key" class="db-dup-group">
            <div class="db-dup-key">{{ g.key }} ({{ g.files.length }})</div>
            <div v-for="f in g.files" :key="f.path" class="db-dup-file" @click="toggleDup(f)">
              <input type="checkbox" class="db-dup-cb" :checked="!!f.remove" @click.stop="toggleDup(f)" />
              <span class="db-dup-name">{{ f.name }}</span>
            </div>
          </div>
        </div>
      </div>
      <div class="db-modal-actions">
        <button class="db-btn" @click="dupModal = false">{{ t('common.cancel') }}</button>
        <button class="db-btn db-btn-danger" @click="removeSelectedDup">
          {{ t('admin.database.removeSelected') }}
        </button>
      </div>
  </ModalShell>
</template>

<style scoped>
/* Single-use: dup-сет только здесь (из DatabaseView удалён).
   Shared db-modal/db-btn/db-empty — глобально в admin/style.css. */
.db-dup-groups {
  max-height: 50vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.db-dup-group {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
}

.db-dup-key {
  font-size: 12px;
  color: var(--text2);
  font-weight: 600;
  margin-bottom: 8px;
}

.db-dup-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border-radius: 6px;
  cursor: pointer;
}

.db-dup-file:hover {
  background: var(--accent-glow);
}

.db-dup-cb {
  flex-shrink: 0;
}

.db-dup-name {
  font-size: 13px;
  color: var(--text);
  word-break: break-all;
  line-height: 1.3;
}
</style>
