<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhMagnifyingGlass } from '@phosphor-icons/vue'
import { CATEGORY_COLORS, chipBg } from '../components/tagfetch/categoryColors'
import { errorText } from '../utils'

const { t } = useI18n()

interface CategoryVm {
  name: string
  color: string
  count: number
  members: string[]
}

const categories = ref<CategoryVm[]>([])
const loading = ref(true)
const loadError = ref('')
const query = ref('')

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const [catResp, popResp] = await Promise.all([
      fetch('/api/categories'),
      fetch('/api/popular_tags'),
    ])
    if (!catResp.ok) throw new Error(String(catResp.status))
    const data = (await catResp.json()) as {
      categories?: { name: string; color?: string }[]
      members?: Record<string, string[]>
    }
    const members = data.members ?? {}
    const cats: CategoryVm[] = (data.categories ?? []).map((c) => {
      const tags = members[c.name] ?? []
      return {
        name: c.name,
        color: c.color || CATEGORY_COLORS[c.name] || CATEGORY_COLORS.uncategorized,
        count: tags.length,
        members: tags,
      }
    })

    // Legacy «Uncategorized» section FIRST: popular tags not present in any
    // category's members — purely client-side, no DB writes. Popular-tags
    // failure stays silent (legacy .catch(() => {})) so categories still show.
    let orphans: string[] = []
    if (popResp.ok) {
      const popData = (await popResp.json()) as { tags?: { name?: string }[] }
      const known = new Set(cats.flatMap((c) => c.members))
      orphans = (popData.tags ?? [])
        .map((entry) => entry.name)
        .filter((name): name is string => !!name && !known.has(name))
    }
    cats.unshift({ name: 'uncategorized', color: '#999999', count: orphans.length, members: orphans })
    categories.value = cats
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => { void load() })

const filtered = computed<CategoryVm[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return categories.value
  return categories.value
    .map((c) => ({ ...c, members: c.members.filter((m) => m.toLowerCase().includes(q)) }))
    .filter((c) => c.members.length > 0 || c.name.toLowerCase().includes(q))
})

function chipStyle(color: string): Record<string, string> {
  return { background: chipBg(color, 0.15), borderColor: chipBg(color, 0.35) }
}
</script>

<template>
  <div class="tc-page fx-stagger">
    <div class="tc-search">
      <PhMagnifyingGlass class="tc-search-icon" :aria-hidden="true" />
      <input v-model="query" type="search" :placeholder="t('cm.tagCategories.searchPlaceholder')">
    </div>

    <div v-if="loadError" class="tc-error">{{ t('cm.tagCategories.loadError') }} {{ loadError }}</div>
    <div v-else-if="loading" class="tc-empty">{{ t('cm.common.loading') }}</div>
    <div v-else-if="filtered.length === 0" class="tc-empty">{{ t('cm.tagCategories.noCategories') }}</div>

    <div v-else class="tc-grid">
      <section v-for="cat in filtered" :key="cat.name" class="tc-card">
        <header class="tc-head">
          <span class="tc-dot" :style="{ background: cat.color }" />
          <span class="tc-name">{{ cat.name === 'uncategorized' ? t('cm.tags.uncategorized') : cat.name }}</span>
          <span class="tc-count">{{ cat.count }}</span>
        </header>
        <div v-if="cat.members.length > 0" class="tc-chips">
          <span v-for="tag in cat.members" :key="tag" class="tc-chip" :style="chipStyle(cat.color)">{{ tag }}</span>
        </div>
        <div v-else class="tc-nomembers">{{ t('cm.tagCategories.empty') }}</div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tc-page { padding: 20px; }

.tc-search {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 360px;
  margin-bottom: 16px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}
.tc-search:focus-within { border-color: var(--accent); }
.tc-search input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
}
.tc-search-icon { width: 16px; height: 16px; color: var(--text2); flex-shrink: 0; }

.tc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }

.tc-card { padding: 14px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }

.tc-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.tc-dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
.tc-name { font-size: 15px; font-weight: 700; text-transform: capitalize; }
.tc-count {
  margin-left: auto;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
}

.tc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.tc-chip { padding: 2px 9px; border: 1px solid transparent; border-radius: 999px; font-size: 12px; color: var(--text); }

.tc-nomembers, .tc-empty, .tc-error { padding: 24px 0; color: var(--text2); font-size: 14px; }
.tc-error { color: var(--danger); }
</style>
