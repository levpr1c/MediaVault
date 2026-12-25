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
  /** Derived by `/api/comics/list` from `comics.tags` + `comics.source`
   *  (`russian` | `english` | `other`). Optional so older fixtures and cached
   *  responses still type-check; the catalogue derives a bucket locally when
   *  it is absent. */
  language?: string | null
  /** Optional raw tags for client-side language derivation (the list endpoint
   *  currently returns only the derived `language`, but fixtures/tests may
   *  supply tags directly). */
  tags?: string | string[] | null
}

// Страница комикса: канонический тип вынесен в shared/viewer/types (F1) —
// shared-вьюер не должен импортировать из mediavault/ (изоляция бандлов).
// Переэкспорт сохраняет импорты mediavault-компонентов (ComicReaderView,
// ComicViewerModal) без правок их типа.
// ⚠ Реальный эндпоинт страниц — POST /api/comics/get (не GET
// /api/comics/page), и он возвращает pages как [{page_number, path}] — без
// id/file_path. Загрузчики маппят ответ под этот тип при построении ридера.
export type { ComicPage } from '../../shared/viewer/types'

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
