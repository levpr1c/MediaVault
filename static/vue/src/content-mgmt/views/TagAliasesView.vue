<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhDownloadSimple, PhMagnifyingGlass, PhPlus, PhTrash } from '@phosphor-icons/vue'
import { errorText, notify, readApiError } from '../utils'

const { t } = useI18n()

interface AliasRow {
  alias: string
  tag: string
  source: string
}

const rows = ref<AliasRow[]>([])
const loading = ref(true)
const loadError = ref('')
const query = ref('')
const newAlias = ref('')
const newTag = ref('')
const adding = ref(false)
const importing = ref(false)
const importBanner = ref('')

let debounce: ReturnType<typeof setTimeout> | undefined

async function load(q = ''): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const url = q ? `/api/tag-aliases?q=${encodeURIComponent(q)}` : '/api/tag-aliases'
    const resp = await fetch(url)
    if (!resp.ok) throw new Error(String(resp.status))
    rows.value = (await resp.json()) as AliasRow[]
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => { void load() })
onBeforeUnmount(() => clearTimeout(debounce))

function onSearchInput(): void {
  clearTimeout(debounce)
  debounce = setTimeout(() => { void load(query.value.trim()) }, 300)
}

async function addAlias(): Promise<void> {
  const alias = newAlias.value.trim()
  const tag = newTag.value.trim()
  if (!alias || !tag || adding.value) return
  adding.value = true
  try {
    const resp = await fetch('/api/tag-aliases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias, tag }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    newAlias.value = ''
    newTag.value = ''
    await load(query.value.trim())
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    adding.value = false
  }
}

async function removeAlias(row: AliasRow): Promise<void> {
  if (!window.confirm(`${t('cm.common.delete')} "${row.alias}"?`)) return
  try {
    const resp = await fetch(`/api/tag-aliases/${encodeURIComponent(row.alias)}`, { method: 'DELETE' })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    await load(query.value.trim())
  } catch (err) {
    notify(errorText(err), 'error')
  }
}

async function importDanbooru(): Promise<void> {
  importing.value = true
  importBanner.value = ''
  try {
    const resp = await fetch('/api/tag-aliases/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    const data = (await resp.json()) as { inserted: number; pages: number }
    importBanner.value = t('cm.tagAliases.fetchOk', { n: data.inserted, p: data.pages })
    await load(query.value.trim())
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    importing.value = false
  }
}
</script>

<template>
  <div class="ta-page fx-stagger">
    <div class="ta-head">
      <h1 class="cm-page-title">{{ t('cm.tagAliases.title') }}</h1>
      <button class="action-btn action-btn-primary" :disabled="importing" @click="importDanbooru">
        <PhDownloadSimple :size="16" :aria-hidden="true" />
        {{ importing ? t('cm.common.loading') : t('cm.tagAliases.fetch') }}
      </button>
    </div>

    <div v-if="importBanner" class="ta-banner">{{ importBanner }}</div>

    <form class="ta-add" @submit.prevent="addAlias">
      <input v-model="newAlias" class="ta-input" :placeholder="t('cm.tagAliases.aliasPlaceholder')">
      <input v-model="newTag" class="ta-input" :placeholder="t('cm.tagAliases.tagPlaceholder')">
      <button type="submit" class="action-btn action-btn-primary" :disabled="adding || !newAlias.trim() || !newTag.trim()">
        <PhPlus :size="16" :aria-hidden="true" />
        {{ t('cm.common.add') }}
      </button>
    </form>

    <div class="ta-search">
      <PhMagnifyingGlass class="ta-search-icon" :aria-hidden="true" />
      <input v-model="query" type="search" :placeholder="t('cm.tagAliases.searchPlaceholder')" @input="onSearchInput">
    </div>

    <div v-if="loadError" class="ta-error">{{ loadError }}</div>
    <div v-else-if="loading" class="ta-empty">{{ t('cm.common.loading') }}</div>

    <table v-else-if="rows.length > 0" class="ta-table">
      <thead>
        <tr>
          <th>{{ t('cm.tagAliases.alias') }}</th>
          <th>{{ t('cm.tagAliases.tag') }}</th>
          <th>{{ t('cm.tagAliases.source') }}</th>
          <th class="ta-col-actions" />
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.alias">
          <td class="ta-alias">{{ row.alias }}</td>
          <td>{{ row.tag }}</td>
          <td><span class="ta-badge" :class="`ta-badge--${row.source}`">{{ row.source }}</span></td>
          <td class="ta-actions">
            <button class="action-btn danger" @click="removeAlias(row)">
              <PhTrash :size="14" :aria-hidden="true" />
              {{ t('cm.common.delete') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>

    <div v-else class="ta-empty">{{ t('cm.tagAliases.empty') }}</div>
  </div>
</template>

<style scoped>
.ta-page { padding: 20px; }

.ta-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }

.ta-banner {
  margin-top: 12px;
  padding: 8px 12px;
  border: 1px solid var(--success);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--success) 12%, transparent);
  color: var(--text);
  font-size: 13px;
}

.ta-add { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; }

.ta-input {
  flex: 1;
  min-width: 180px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
}
.ta-input:focus { outline: none; border-color: var(--accent); }

.ta-search {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 360px;
  margin: 14px 0;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}
.ta-search:focus-within { border-color: var(--accent); }
.ta-search input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
}
.ta-search-icon { width: 16px; height: 16px; color: var(--text2); flex-shrink: 0; }

.ta-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.ta-table th {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--border-light);
  color: var(--text2);
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.ta-table td { padding: 8px 10px; border-bottom: 1px solid var(--border); }
.ta-alias { font-weight: 600; }
.ta-col-actions { width: 1%; }
.ta-actions { text-align: right; white-space: nowrap; }

.ta-badge {
  display: inline-block;
  padding: 1px 9px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
}
.ta-badge--danbooru { background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent); }
.ta-badge--manual { background: color-mix(in srgb, var(--brand) 15%, transparent); color: var(--brand); }

.ta-empty, .ta-error { padding: 24px 0; color: var(--text2); font-size: 14px; }
.ta-error { color: var(--danger); }
</style>
