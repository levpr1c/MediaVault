import { defineStore } from 'pinia'
import { ref } from 'vue'

// ─── Типы данных API ─────────────────────────────────────────────────────────
// Формы ответов сверены с бэкендом (commit 310338b + B1-B4):
//   GET /api/categories  → {categories, members, cat_colors, cat_map} (tagfetch.py:993)
//   GET /api/tag-aliases → [{alias, tag, source}]                        (B2, tag_aliases.py)
//   GET /api/comics/list → [{id, title, cover, created_at, source, page_count}] (comics.py:71)

export interface TagCategory {
  name: string
  color: string
}

interface CategoriesResponse {
  categories: TagCategory[]
  members: Record<string, string[]>
  cat_colors: Record<string, string>
  cat_map: Record<string, string>
}

export interface TagAlias {
  alias: string
  tag: string
  source: string
}

export interface ComicSummary {
  id: number
  title: string
  cover: string | null
  created_at: string | null
  source: string
  page_count: number
}

// ─── Тонкая fetch-обёртка ────────────────────────────────────────────────────
// Паттерн admin-стора: единая обработка !ok и парсинг JSON. Ошибки
// пробрасываются в action, который складывает их в state.error.

async function fetchJson<T>(url: string): Promise<T> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return (await resp.json()) as T
}

// ─── Store ───────────────────────────────────────────────────────────────────

export const useContentMgmtStore = defineStore('contentMgmt', () => {
  // State — общие для сайдбара/нескольких вью списки. Каждый вью может
  // тянуть данные локально (план F4/F5); store держит кэш для шаринга.
  const categories = ref<TagCategory[]>([])
  const categoryMembers = ref<Record<string, string[]>>({})
  const aliases = ref<TagAlias[]>([])
  const comics = ref<ComicSummary[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  // ── Actions ──

  async function loadCategories(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const data = await fetchJson<CategoriesResponse>('/api/categories')
      categories.value = data.categories ?? []
      categoryMembers.value = data.members ?? {}
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  async function loadAliases(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      aliases.value = await fetchJson<TagAlias[]>('/api/tag-aliases')
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  async function loadComics(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      comics.value = await fetchJson<ComicSummary[]>('/api/comics/list')
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  return {
    categories,
    categoryMembers,
    aliases,
    comics,
    loading,
    error,
    loadCategories,
    loadAliases,
    loadComics,
  }
})
