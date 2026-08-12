<script setup lang="ts">
// Таблица алиасов тегов + Danbooru-fetch (F5, B2).
// API (tag_aliases.py):
//   GET    /api/tag-aliases?[q=]           → [{alias, tag, source}]
//   POST   /api/tag-aliases {alias, tag}   → {ok}  (upsert, source='manual')
//   DELETE /api/tag-aliases/{alias}        → {ok}
//   POST   /api/tag-aliases/fetch          → {inserted, pages}  (502 fetch_failed)
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import {
  PhPlus,
  PhTrash,
  PhMagnifyingGlass,
  PhCloudArrowDown,
  PhCircleNotch,
} from '@phosphor-icons/vue'
import type { TagAlias } from '../stores/useContentMgmtStore'
import { notify, errorText, readApiError } from '../utils'

const { t } = useI18n()

const aliases = ref<TagAlias[]>([])
const loading = ref(false)
const error = ref<string | null>(null)

// Поиск по алиасу/тегу (debounce → ?q=)
const searchQ = ref('')
let debounceTimer: ReturnType<typeof setTimeout> | null = null

// Форма добавления
const newAlias = ref('')
const newTag = ref('')
const adding = ref(false)

// Danbooru-fetch
const fetching = ref(false)
const fetchResult = ref<{ inserted: number; pages: number } | null>(null)

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const q = searchQ.value.trim()
    const url = q ? `/api/tag-aliases?q=${encodeURIComponent(q)}` : '/api/tag-aliases'
    const resp = await fetch(url)
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    aliases.value = (await resp.json()) as TagAlias[]
  } catch (err) {
    error.value = errorText(err)
  } finally {
    loading.value = false
  }
}

watch(searchQ, () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(load, 300)
})

onMounted(load)

async function addAlias(): Promise<void> {
  const alias = newAlias.value.trim()
  const tag = newTag.value.trim()
  if (!alias || !tag) {
    notify('Заполните оба поля: алиас и тег', 'error')
    return
  }
  adding.value = true
  error.value = null
  try {
    const resp = await fetch('/api/tag-aliases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias, tag }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    notify(`Алиас «${alias}» → «${tag}» сохранён`, 'success')
    newAlias.value = ''
    newTag.value = ''
    await load()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  } finally {
    adding.value = false
  }
}

async function removeAlias(alias: string): Promise<void> {
  if (!window.confirm(`Удалить алиас «${alias}»?`)) return
  error.value = null
  try {
    const resp = await fetch(`/api/tag-aliases/${encodeURIComponent(alias)}`, {
      method: 'DELETE',
    })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    notify(`Алиас «${alias}» удалён`, 'success')
    await load()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  }
}

async function fetchFromDanbooru(): Promise<void> {
  if (fetching.value) return
  fetching.value = true
  fetchResult.value = null
  error.value = null
  try {
    const resp = await fetch('/api/tag-aliases/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, `HTTP ${resp.status}`))
    fetchResult.value = (await resp.json()) as { inserted: number; pages: number }
    notify(`Импортировано алиасов: ${fetchResult.value.inserted}`, 'success')
    await load()
  } catch (err) {
    error.value = errorText(err)
    notify(error.value, 'error')
  } finally {
    fetching.value = false
  }
}
</script>

<template>
  <motion.div
    class="cm-main"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <div class="cm-page-header">
      <h1 class="cm-page-title">{{ t('cm.tagAliases.title', 'Алиасы тегов') }}</h1>

      <button
        class="action-btn"
        type="button"
        :disabled="fetching"
        :title="'Импортировать алиасы с Danbooru'"
        @click="fetchFromDanbooru"
      >
        <PhCloudArrowDown :size="16" />
        <span v-if="fetching">{{ t('cm.common.loading', 'Загрузка…') }}</span>
        <span v-else>{{ t('cm.tagAliases.fetch', 'Импорт с Danbooru') }}</span>
      </button>
    </div>

    <!-- Результат импорта -->
    <div v-if="fetchResult" class="cm-alias-fetch-result">
      <span class="cm-alias-fetch-ok">
        {{ t('cm.tagAliases.fetchOk', 'Импортировано алиасов: {n} (страниц: {p})', {
          named: { n: String(fetchResult.inserted), p: String(fetchResult.pages) },
        }) }}
      </span>
    </div>

    <!-- Ошибка -->
    <div v-if="error" class="cm-alias-error">
      {{ error }}
    </div>

    <!-- Форма добавления -->
    <div class="cm-alias-add">
      <input
        v-model="newAlias"
        class="cm-alias-input"
        type="text"
        :placeholder="t('cm.tagAliases.aliasPlaceholder', 'Алиас (например: hypno)')"
        @keyup.enter="addAlias"
      />
      <span class="cm-alias-arrow">→</span>
      <input
        v-model="newTag"
        class="cm-alias-input"
        type="text"
        :placeholder="t('cm.tagAliases.tagPlaceholder', 'Тег (например: hypnotized)')"
        @keyup.enter="addAlias"
      />
      <button class="action-btn action-btn-primary" type="button" :disabled="adding" @click="addAlias">
        <PhPlus :size="16" />
        <span>{{ t('cm.common.add', 'Добавить') }}</span>
      </button>
    </div>

    <!-- Поиск -->
    <div class="cm-alias-search">
      <PhMagnifyingGlass :size="15" class="cm-alias-search-icon" />
      <input
        v-model="searchQ"
        class="cm-alias-search-input"
        type="text"
        :placeholder="t('cm.tagAliases.searchPlaceholder', 'Поиск по алиасу или тегу…')"
      />
    </div>

    <!-- Таблица -->
    <div class="cm-alias-table-wrap">
      <div v-if="loading" class="cm-alias-loading">
        <PhCircleNotch :size="18" class="cm-alias-spinner" weight="bold" />
        <span>{{ t('cm.common.loading', 'Загрузка…') }}</span>
      </div>

      <table v-else-if="aliases.length" class="cm-alias-table">
        <thead>
          <tr>
            <th>{{ t('cm.tagAliases.alias', 'Алиас') }}</th>
            <th>{{ t('cm.tagAliases.tag', 'Тег') }}</th>
            <th>{{ t('cm.tagAliases.source', 'Источник') }}</th>
            <th class="cm-alias-col-actions"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in aliases" :key="a.alias">
            <td class="cm-alias-cell-alias">{{ a.alias }}</td>
            <td>{{ a.tag }}</td>
            <td>
              <span class="cm-alias-source" :class="`cm-alias-source-${a.source}`">{{ a.source }}</span>
            </td>
            <td class="cm-alias-col-actions">
              <button
                class="action-btn danger"
                type="button"
                :title="`Удалить алиас ${a.alias}`"
                @click="removeAlias(a.alias)"
              >
                <PhTrash :size="15" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <div v-else-if="!loading" class="cm-alias-empty">
        {{ t('cm.tagAliases.empty', 'Алиасы не найдены') }}
      </div>
    </div>
  </motion.div>
</template>

<style scoped>
.cm-alias-fetch-result {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--success);
  background: var(--surface);
  font-size: 13px;
  margin-bottom: 12px;
}

.cm-alias-fetch-ok {
  color: var(--success);
}

.cm-alias-error {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--danger);
  background: var(--surface);
  color: var(--danger);
  font-size: 13px;
  margin-bottom: 12px;
}

.cm-alias-add {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.cm-alias-input {
  flex: 0 1 240px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.cm-alias-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.cm-alias-arrow {
  color: var(--text2);
  font-size: 14px;
}

.cm-alias-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  margin-bottom: 12px;
  max-width: 340px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.cm-alias-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.cm-alias-search-icon {
  color: var(--text2);
  flex-shrink: 0;
}

.cm-alias-search-input {
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  flex: 1;
}

.cm-alias-table-wrap {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.cm-alias-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.cm-alias-table th {
  text-align: left;
  padding: 8px 12px;
  color: var(--text2);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.4px;
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  background: var(--surface);
  z-index: 1;
}

.cm-alias-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text);
}

.cm-alias-table tbody tr {
  transition: background 0.15s;
}

.cm-alias-table tbody tr:hover {
  background: var(--surface2);
}

.cm-alias-cell-alias {
  font-weight: 600;
  color: var(--accent);
}

.cm-alias-source {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 600;
  background: var(--surface2);
  color: var(--text2);
}

.cm-alias-source-manual {
  color: var(--pt-ok, #22c55e);
}

.cm-alias-source-danbooru {
  color: var(--accent);
}

.cm-alias-col-actions {
  width: 48px;
  text-align: right;
}

.cm-alias-col-actions .action-btn {
  padding: 4px 6px;
}

.cm-alias-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text2);
  font-size: 13px;
}

.cm-alias-spinner {
  animation: cm-alias-spin 0.8s linear infinite;
}

@keyframes cm-alias-spin {
  to { transform: rotate(360deg); }
}

.cm-alias-empty {
  padding: 40px;
  text-align: center;
  color: var(--text2);
  font-size: 14px;
}
</style>
