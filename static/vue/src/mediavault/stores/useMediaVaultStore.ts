import { defineStore } from 'pinia'
import { ref } from 'vue'

// ─── Типы данных API ─────────────────────────────────────────────────────────
// Ground truth: src/app/routes/comics.py GET /api/comics/list — голый список
// (НЕ {comics: [...]}), каждый элемент: {id, title, cover, created_at, source,
// page_count}. Поле `cover` = cover_path, либо (если пусто) путь первой страницы.
// Поля `tags` в списке НЕТ — теги комикса живут только в comics.tags (БД) и
// отдаются через /api/comics/metadata-export (admin). План F2 ошибочно
// предполагал `Comic { id, title, tags }` — см. learnings.md.

export interface Comic {
  id: number
  title: string
  cover: string | null
  created_at: string | null
  source: string
  page_count: number
}

// Страница комикса: зеркало модели ComicPage (comic_pages: id, page_number,
// file_path). ⚠ Реальный эндпоинт страниц — POST /api/comics/get (не GET
// /api/comics/page), и он возвращает pages как [{page_number, path}] — без
// id/file_path. F3: маппить под этот тип при построении ридера.
export interface ComicPage {
  id: number
  file_path: string
  page_number: number
}

// ─── Store ───────────────────────────────────────────────────────────────────

export const useMediaVaultStore = defineStore('mediaVault', () => {
  // State
  const comics = ref<Comic[]>([])
  const selectedComic = ref<Comic | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  // ── Actions ──

  async function fetchComics(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const resp = await fetch('/api/comics/list')
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      comics.value = (await resp.json()) as Comic[]
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  function selectComic(comic: Comic | null): void {
    selectedComic.value = comic
  }

  return {
    comics,
    selectedComic,
    loading,
    error,
    fetchComics,
    selectComic,
  }
})
