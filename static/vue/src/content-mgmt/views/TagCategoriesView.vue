<script setup lang="ts">
// Read-only порт content/tags.js (F5). Показывает категории с цветами
// и тегами из GET /api/categories. Без мутаций — управление тегами
// происходит в TagManagerView (таб «Файлы»).
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { PhFunnel, PhCircleNotch } from '@phosphor-icons/vue'
import type { TagCategory } from '../stores/useContentMgmtStore'
import { hexToRgba } from '../utils'

const { t } = useI18n()

interface CategoriesResponse {
  categories: TagCategory[]
  members: Record<string, string[]>
  cat_colors: Record<string, string>
  cat_map: Record<string, string>
}

const loading = ref(false)
const error = ref<string | null>(null)
const categories = ref<TagCategory[]>([])
const members = ref<Record<string, string[]>>({})

// Поиск по названию тега — клиентская фильтрация карточек
const searchQ = ref('')

const UNCATEGORIZED_COLOR = '#999999'

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const resp = await fetch('/api/categories')
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as CategoriesResponse
    categories.value = data.categories ?? []
    members.value = data.members ?? {}
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

onMounted(load)

function filteredTags(catName: string): string[] {
  const tags = members.value[catName] ?? []
  const q = searchQ.value.trim().toLowerCase()
  if (!q) return tags
  return tags.filter(t => t.toLowerCase().includes(q))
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
      <h1 class="cm-page-title">{{ t('cm.tagCategories.title', 'Категории тегов') }}</h1>

      <!-- Клиентская фильтрация по названию тега -->
      <div class="cm-cats-search">
        <PhFunnel :size="16" class="cm-cats-search-icon" />
        <input
          v-model="searchQ"
          class="cm-cats-search-input"
          type="text"
          :placeholder="t('cm.tagCategories.searchPlaceholder', 'Поиск тега…')"
        />
      </div>
    </div>

    <!-- Ошибка -->
    <div v-if="error" class="cm-cats-error">
      {{ t('cm.tagCategories.loadError', 'Ошибка загрузки:') }} {{ error }}
    </div>

    <!-- Загрузка -->
    <div v-if="loading" class="cm-cats-loading">
      <PhCircleNotch :size="20" class="cm-cats-spinner" weight="bold" />
      <span>{{ t('cm.common.loading', 'Загрузка…') }}</span>
    </div>

    <!-- Список категорий -->
    <div v-else-if="categories.length" class="cm-tags-scroll">
      <div
        v-for="cat in categories"
        :key="cat.name"
        class="cm-tags-card"
      >
        <div
          class="cm-tags-card-head"
          :style="{ background: hexToRgba(cat.color || UNCATEGORIZED_COLOR, 0.18) }"
        >
          <span
            class="cm-tags-dot"
            :style="{ background: cat.color || UNCATEGORIZED_COLOR }"
          ></span>
          <span class="cm-tags-name">{{ cat.name }}</span>
          <span class="cm-tags-count">{{ filteredTags(cat.name).length }}</span>
        </div>

        <div class="cm-tags-card-body">
          <span
            v-for="tag in filteredTags(cat.name)"
            :key="tag"
            class="cm-tags-chip"
            :class="{ 'uncat-tag': !cat.color }"
            :title="tag"
          >
            {{ tag }}
          </span>
          <span v-if="filteredTags(cat.name).length === 0" class="cm-tags-empty">
            {{ t('cm.tagCategories.empty', 'Нет тегов') }}
          </span>
        </div>
      </div>
    </div>

    <!-- Пусто -->
    <div v-else-if="!loading" class="cm-cats-empty">
      {{ t('cm.tagCategories.noCategories', 'Категории не найдены') }}
    </div>
  </motion.div>
</template>

<style scoped>
.cm-page-header {
  margin-bottom: 16px;
}

.cm-cats-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text2);
  transition: border-color 0.15s, box-shadow 0.15s;
}

.cm-cats-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.cm-cats-search-input {
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  width: 180px;
}

.cm-cats-search-input:focus {
  border-color: var(--accent);
}

.cm-cats-error {
  padding: 12px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--danger);
  color: var(--danger);
  font-size: 13px;
  margin-bottom: 12px;
}

.cm-cats-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text2);
  font-size: 13px;
}

.cm-cats-spinner {
  animation: cm-spin 0.8s linear infinite;
}

@keyframes cm-spin {
  to { transform: rotate(360deg); }
}

/* Повторяем структуру легаси content.css (.cm-tags-scroll/.cm-tags-card/...) —
   SPA не грузит content.css, поэтому токены воспроизводятся scoped. */
.cm-tags-scroll {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 4px 16px;
}

.cm-tags-card {
  flex-shrink: 0;
  width: 280px;
  max-height: 65vh;
  overflow-y: auto;
  align-self: flex-start;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface);
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}

.cm-tags-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 16px var(--shadow);
  transform: translateY(-2px);
}

.cm-tags-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 11px 11px 0 0;
  cursor: pointer;
  position: sticky;
  top: 0;
  border-bottom: 1px solid var(--border);
}

.cm-tags-dot {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  flex-shrink: 0;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.cm-tags-name {
  font-size: 14px;
  font-weight: 700;
  flex: 1;
  letter-spacing: 0.2px;
}

.cm-tags-count {
  font-size: 11px;
  color: var(--text2);
  flex-shrink: 0;
  background: var(--surface2);
  padding: 2px 8px;
  border-radius: 10px;
  font-weight: 600;
  line-height: 1.4;
}

.cm-tags-card-body {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 10px 10px 6px;
}

.cm-tags-chip {
  cursor: default;
  user-select: none;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 12px;
  background: var(--surface2);
  color: var(--text2);
  white-space: nowrap;
  transition: background 0.15s, color 0.15s;
}

.cm-tags-chip:hover {
  background: var(--surface3);
  color: var(--text);
}

.uncat-tag {
  border: 1px solid transparent;
  transition: border-color 0.15s;
}

.uncat-tag:hover {
  border-color: var(--accent);
}

.cm-tags-empty {
  font-size: 12px;
  color: var(--text2);
  padding: 8px;
  text-align: center;
}

.cm-cats-empty {
  padding: 40px;
  text-align: center;
  color: var(--text2);
  font-size: 14px;
}
</style>
