/**
 * Типы shared/viewer (F1) — контракт между ридером и загрузчиками страниц.
 *
 * Shared-вьюер НЕ импортирует из mediavault/ (изоляция бандлов: его
 * используют MV, а позже Admin (F2) и Content Management (F3)) — поэтому
 * тип страницы живёт здесь, а mediavault-стор переэкспортирует его.
 */

/**
 * Страница комикса: зеркало ORM-модели ComicPage (comic_pages: id,
 * page_number, file_path). ⚠ Реальный эндпоинт страниц — POST /api/comics/get
 * (не GET /api/comics/page), и он возвращает pages как [{page_number, path}]
 * — без id/file_path. Загрузчики маппят ответ под этот тип при построении
 * ридера (id в ответе отсутствует — ставится 0, ридеру он не нужен).
 */
export interface ComicPage {
  id: number
  file_path: string
  page_number: number
}
