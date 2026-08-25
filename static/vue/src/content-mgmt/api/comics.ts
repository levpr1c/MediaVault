/**
 * Typed API client for the comics backend (src/app/routes/comics.py).
 *
 * Ground truth for payload shapes: the raw text() SQL responses in comics.py.
 * Task 21 endpoints (upload-file / import-cbz / split / merge) included.
 * First module of the content-mgmt api/ layer — keep it fetch-only, no Vue
 * imports, so both components and Pinia stores can consume it.
 */

// ─── Response types ──────────────────────────────────────────────────────────

/** GET /api/comics/list item. `cover` = cover_path or first page path fallback. */
export interface ComicListItem {
  id: number
  title: string
  cover: string | null
  created_at: string | null
  source: string
  page_count: number
}

/** GET /api/comics/search item (no source/page_count). */
export interface ComicSearchItem {
  id: number
  title: string
  cover: string | null
  created_at: string | null
}

/** POST /api/comics/get page ref — note: no row id, path is media_dir-relative. */
export interface ComicPageRef {
  page_number: number
  path: string
}

export interface ComicDetail {
  id: number
  title: string
  cover: string | null
  pages: ComicPageRef[]
}

export interface AddComicResult {
  id: number
  title: string
}

export interface MutationOk {
  ok: true
}

/** POST /api/comics/upload-file — path is media_dir-relative, forward slashes. */
export interface UploadFileResult {
  path: string
  name: string
}

/** POST /api/comics/import-cbz — naturally sorted, media_dir-relative paths. */
export interface ImportCbzResult {
  paths: string[]
}

/** POST /api/comics/{id}/split — tail pages moved into a new '{title} (II)' comic. */
export interface SplitResult {
  ok: true
  first_id: number
  second_id: number
  title: string
  moved: number
}

/** POST /api/comics/merge — b appended to a, b deleted. */
export interface MergeResult {
  ok: true
  id: number
  title: string
  page_count: number
}

export interface MetadataExportOk {
  ok: true
  path?: string
  metadata?: Record<string, unknown>
}

export interface MetadataImportOk extends MutationOk {
  message: string
  title: string
}

// ─── Request payloads ────────────────────────────────────────────────────────

export interface AddComicPayload {
  title: string
  paths: string[]
  cover_path?: string
  source?: string
  source_id?: string
}

export interface UpdateComicPayload {
  id: number
  title: string
  paths: string[]
  cover_path?: string
}

export type PageTagSource = 'r34' | 'dan' | 'nhentai' | 'manual'

// ─── Fetch plumbing ──────────────────────────────────────────────────────────

export class ComicsApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ComicsApiError'
    this.status = status
  }
}

async function errorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string; message?: string }
    return data.error || data.message || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init)
  if (!resp.ok) throw new ComicsApiError(resp.status, await errorMessage(resp))
  return (await resp.json()) as T
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function postMultipart<T>(url: string, file: File, field = 'file'): Promise<T> {
  const form = new FormData()
  form.append(field, file)
  return requestJson<T>(url, { method: 'POST', body: form })
}

// ─── Endpoints ───────────────────────────────────────────────────────────────

export function listComics(): Promise<ComicListItem[]> {
  return requestJson<ComicListItem[]>('/api/comics/list')
}

export function searchComics(q: string): Promise<ComicSearchItem[]> {
  return requestJson<ComicSearchItem[]>(`/api/comics/search?q=${encodeURIComponent(q)}`)
}

export function getComic(id: number): Promise<ComicDetail> {
  return postJson<ComicDetail>('/api/comics/get', { id })
}

export function addComic(payload: AddComicPayload): Promise<AddComicResult> {
  return postJson<AddComicResult>('/api/comics/add', payload)
}

export function updateComic(payload: UpdateComicPayload): Promise<MutationOk> {
  return postJson<MutationOk>('/api/comics/update', payload)
}

export function deleteComic(id: number): Promise<MutationOk> {
  return postJson<MutationOk>('/api/comics/delete', { id })
}

export function reorderPages(comicId: number, pageIds: number[]): Promise<MutationOk> {
  return postJson<MutationOk>(`/api/comics/${comicId}/pages/reorder`, { page_ids: pageIds })
}

export function setComicTags(comicId: number, tags: string): Promise<MutationOk> {
  return postJson<MutationOk>(`/api/comics/${comicId}/tags`, { tags })
}

export function tagPage(path: string, tag: string, source?: PageTagSource): Promise<MutationOk> {
  return postJson<MutationOk>('/api/comics/pages/tag', { path, tag, source: source ?? '' })
}

export function untagPage(path: string, tag: string): Promise<MutationOk> {
  return postJson<MutationOk>('/api/comics/pages/untag', { path, tag })
}

export function splitComic(comicId: number, atPage: number): Promise<SplitResult> {
  return postJson<SplitResult>(`/api/comics/${comicId}/split`, { at_page: atPage })
}

export function mergeComics(ids: [number, number]): Promise<MergeResult> {
  return postJson<MergeResult>('/api/comics/merge', { ids })
}

export function uploadComicFile(file: File): Promise<UploadFileResult> {
  return postMultipart<UploadFileResult>('/api/comics/upload-file', file)
}

export function importCbzArchive(file: File): Promise<ImportCbzResult> {
  return postMultipart<ImportCbzResult>('/api/comics/import-cbz', file)
}

export function exportMetadata(comicId: number): Promise<MetadataExportOk> {
  return requestJson<MetadataExportOk>(
    `/api/comics/metadata-export?comic_id=${encodeURIComponent(String(comicId))}`,
  )
}

export function importMetadata(comicId: number): Promise<MetadataImportOk> {
  return requestJson<MetadataImportOk>(
    `/api/comics/metadata-import?comic_id=${encodeURIComponent(String(comicId))}`,
    { method: 'POST' },
  )
}
