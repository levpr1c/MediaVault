/**
 * The wall's endpoints — the only file in this directory that knows a path.
 *
 * ── THE SEAM ────────────────────────────────────────────────────────────────
 * Everything above this file talks to the `NewWallApi` INTERFACE. The real
 * implementation is `createNewWallApi()`, and it is the only thing that calls
 * `fetch`. Tests never import a mock: they stub `globalThis.fetch` and assert on
 * the URL — the same boundary the screenshots intercept at.
 *
 * ── AN ENDPOINT THAT IS NOT THERE IS A STATE, NOT AN ERROR ─────────────────
 * `POST /api/new/download` is being finished on another lane, so a 404 is a normal
 * answer today. It is thrown as its own class (`EndpointMissing`) so the caller can
 * tell it apart from a 500 or a dead network, and the tile can say «скачивание пока
 * не подключено» instead of doing nothing or blaming the file.
 *
 * ── WHY EVERY BODY IS NORMALISED HERE ──────────────────────────────────────
 * A proxy that eats a body, a hand-written response, or a server one revision older
 * than this build will not send every key the contract lists, and an unguarded
 * `data.posts.length` in a template is a blank page rather than a notice. Every
 * field is read through a guard; `per_source` is filtered to well-formed entries;
 * `next_cursor` is only ever a string or `null` — the one value the paginator
 * trusts. A post's `tags` accept BOTH wire forms (array or space/comma string):
 * the wall joins with a space while the rest of the project speaks CSV, and the
 * previous revision's array-only reader silently emptied every chip.
 */

import { postJson, requestJson, ApiError } from '../../../shared/api'
import type {
  Categories,
  CategoryGroup,
  FeedsResponse,
  SavedFeed,
  SourceStatus,
  TaskStatus,
  WallBoundary,
  WallPage,
  WallPost,
  WallTag,
} from './types'
import { normaliseTags, WALL_PAGE_LIMIT } from './wall-logic'
import { FALLBACK_CAT_COLORS } from '../../../shared/color'

/** One row of a feed's tag list, as `GET /api/categories` groups its members. */
export interface WallQuery {
  tags: readonly string[]
  sources: readonly string[]
  limit?: number
  cursor?: string | null
}

export interface DownloadRequest {
  source: string
  file_url: string
  page_url?: string
  post_id?: string
  post_date?: number | null
  tags: readonly string[]
}

/** `add` / `remove` are the only favourite mutations the strip has. */
export type FeedAction = 'add' | 'remove'

export interface NewWallApi {
  wall(query: WallQuery, signal?: AbortSignal): Promise<WallPage>
  feeds(): Promise<FeedsResponse>
  categories(signal?: AbortSignal): Promise<Categories>
  download(request: DownloadRequest): Promise<{ task_id: string }>
  taskStatus(taskId: string): Promise<TaskStatus>
  mutateFeed(tag: string, kind: string, action: FeedAction): Promise<void>
}

/**
 * The endpoint is not there. Distinct from every other failure on purpose: it is
 * the one a surface renders as "not connected yet" rather than "something broke".
 */
export class EndpointMissing extends Error {
  constructor(message = 'endpoint_missing') {
    super(message)
    this.name = 'EndpointMissing'
  }
}

/** A 404 becomes `EndpointMissing`; every other non-2xx stays an `ApiError`. */
function rethrowMissing(error: unknown): never {
  if (error instanceof ApiError && error.status === 404) throw new EndpointMissing()
  throw error
}

/* ─────────────────────────── URLs ─────────────────────────── */

/**
 * `/api/new/wall?tags=…&sources=…&limit=…`
 *
 * `limit` is always explicit: the number the wall draws and the number the server
 * slices by must be the same number, or «ещё» appears over a page that had nothing
 * more in it. `cursor` is omitted while it is `null` — an empty parameter is not
 * the same request as an absent one. Tag order is the reader's and is preserved:
 * the server reports `tags` back in the same order, and the selection row prints it.
 */
export function wallUrl(query: WallQuery): string {
  const params = new URLSearchParams({
    tags: query.tags.join(','),
    limit: String(query.limit ?? WALL_PAGE_LIMIT),
  })
  if (query.sources.length > 0) params.set('sources', query.sources.join(','))
  if (typeof query.cursor === 'string' && query.cursor !== '') params.set('cursor', query.cursor)
  return `/api/new/wall?${params.toString()}`
}

export function feedsUrl(): string {
  return '/api/new/feeds'
}

export function categoriesUrl(): string {
  return '/api/categories'
}

export function downloadUrl(): string {
  return '/api/new/download'
}

/**
 * `/api/content-mgmt/search/task/{id}` — the download lane's own note says a wall
 * download is polled through the EXISTING channel: no second progress endpoint is
 * added. This is that channel, unchanged.
 */
export function taskStatusUrl(taskId: string): string {
  return `/api/content-mgmt/search/task/${encodeURIComponent(taskId)}`
}

/* ─────────────────────────── normalisers ─────────────────────────── */

/**
 * A boundary is `{post_date, source}` or nothing.
 *
 * An absent one reads as `'none'` — "by source", never a date. A number without
 * the `'library'` claim is NOT a boundary: the page would print a date the server
 * never used, and the whole cut-off would be a lie with a decimal point.
 */
function asBoundary(raw: unknown): WallBoundary {
  const value = (raw ?? {}) as Partial<WallBoundary>
  const date = typeof value.post_date === 'number' && value.post_date > 0 ? value.post_date : null
  return { post_date: date, source: value.source === 'library' && date !== null ? 'library' : 'none' }
}

function asWallTag(raw: unknown): WallTag | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Partial<WallTag>
  const tag = typeof value.tag === 'string' ? value.tag.trim() : ''
  if (tag === '') return null
  return {
    tag,
    kind: typeof value.kind === 'string' && value.kind.trim() !== '' ? value.kind.trim() : 'general',
    boundary: asBoundary(value.boundary),
  }
}

function asStrings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []
}

function asPost(raw: unknown): WallPost | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  const id = typeof value.id === 'string' || typeof value.id === 'number' ? String(value.id) : ''
  const source = typeof value.source === 'string' ? value.source.trim() : ''
  if (id === '' || source === '') return null
  const date = typeof value.post_date === 'number' && value.post_date > 0 ? value.post_date : null
  return {
    id,
    source,
    post_date: date,
    thumb: typeof value.thumb === 'string' ? value.thumb : '',
    file_url: typeof value.file_url === 'string' ? value.file_url : '',
    page_url: typeof value.page_url === 'string' ? value.page_url : '',
    tags: normaliseTags(value.tags),
    already_local: value.already_local === true,
    // A date the server did not confirm is not shown, even if a number slipped in.
    date_known: value.date_known === true && date !== null,
    matched_tags: asStrings(value.matched_tags),
  }
}

function asPerSource(raw: unknown): Record<string, SourceStatus> {
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Record<string, SourceStatus> = {}
  for (const [site, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue
    const status = value as Record<string, unknown>
    const entry: SourceStatus = { ok: status.ok === true }
    if (typeof status.reason === 'string' && status.reason.trim() !== '') entry.reason = status.reason
    if (typeof status.got === 'number' && Number.isFinite(status.got)) entry.got = status.got
    if (typeof status.failed_tags === 'number' && Number.isFinite(status.failed_tags)) {
      entry.failed_tags = status.failed_tags
    }
    if (typeof status.undated === 'number' && Number.isFinite(status.undated)) entry.undated = status.undated
    out[site] = entry
  }
  return out
}

/** The wall body, normalised once, so no view asks whether `posts` might be `undefined`. */
function asWallPage(body: unknown): WallPage {
  const raw = (body ?? {}) as Record<string, unknown>
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map(asWallTag).filter((tag): tag is WallTag => tag !== null)
    : []
  const posts = Array.isArray(raw.posts)
    ? raw.posts.map(asPost).filter((post): post is WallPost => post !== null)
    : []
  return {
    tags,
    posts,
    next_cursor: typeof raw.next_cursor === 'string' && raw.next_cursor !== '' ? raw.next_cursor : null,
    per_source: asPerSource(raw.per_source),
  }
}

function asSavedFeed(raw: unknown): SavedFeed | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Partial<SavedFeed>
  const tag = typeof value.tag === 'string' ? value.tag.trim() : ''
  if (tag === '') return null
  return {
    tag,
    // A server that sends no label is not a reason to print the raw tag twice.
    label: typeof value.label === 'string' && value.label.trim() !== '' ? value.label : tag,
    kind: typeof value.kind === 'string' && value.kind.trim() !== '' ? value.kind.trim() : 'artist',
    pinned: value.pinned === true,
    position: typeof value.position === 'number' && Number.isFinite(value.position) ? value.position : 0,
    local_count: typeof value.local_count === 'number' ? value.local_count : 0,
    dated_count: typeof value.dated_count === 'number' ? value.dated_count : 0,
    boundary: asBoundary(value.boundary),
  }
}

function asFeeds(body: unknown): FeedsResponse {
  const raw = (body ?? {}) as Record<string, unknown>
  const feeds = Array.isArray(raw.feeds)
    ? raw.feeds.map(asSavedFeed).filter((feed): feed is SavedFeed => feed !== null)
    : []
  return {
    feeds,
    default_count: typeof raw.default_count === 'number' ? raw.default_count : undefined,
  }
}

/** Hex for a family, from the server's own colour when it sent one. */
function colourOf(family: string, colours: Record<string, string>): string {
  const fromServer = colours[family]
  if (typeof fromServer === 'string' && fromServer.trim() !== '') return fromServer
  return FALLBACK_CAT_COLORS[family] ?? '#888888'
}

/**
 * `GET /api/categories` → the picker's three groups plus one tag→family index.
 *
 * The response carries the same information twice (`categories[].color`,
 * `cat_colors`, and `members` per category). `members` is the part the picker
 * needs — it is the only list of LOCAL tags this install has — and `cat_map` would
 * be the index if a server sent it, so it is used when present and rebuilt from
 * `members` when it is not.
 *
 * Only categories with at least one member survive: an empty group in the picker
 * is a heading with nothing under it.
 */
function asCategories(body: unknown): Categories {
  const raw = (body ?? {}) as Record<string, unknown>
  const colours: Record<string, string> = {}
  if (Array.isArray(raw.categories)) {
    for (const entry of raw.categories) {
      if (typeof entry !== 'object' || entry === null) continue
      const value = entry as { name?: unknown; color?: unknown }
      if (typeof value.name !== 'string') continue
      if (typeof value.color === 'string' && value.color.trim() !== '') colours[value.name] = value.color.trim()
    }
  }
  if (typeof raw.cat_colors === 'object' && raw.cat_colors !== null) {
    for (const [name, colour] of Object.entries(raw.cat_colors as Record<string, unknown>)) {
      if (typeof colour === 'string' && colour.trim() !== '') colours[name] = colour.trim()
    }
  }

  const byTag: Record<string, string> = {}
  if (typeof raw.cat_map === 'object' && raw.cat_map !== null) {
    for (const [tag, family] of Object.entries(raw.cat_map as Record<string, unknown>)) {
      if (typeof family === 'string' && family.trim() !== '') byTag[tag.toLowerCase()] = family.trim()
    }
  }

  const groups: CategoryGroup[] = []
  const members = typeof raw.members === 'object' && raw.members !== null
    ? (raw.members as Record<string, unknown>)
    : {}
  for (const [name, list] of Object.entries(members)) {
    const tags = asStrings(list).map((tag) => tag.trim()).filter((tag) => tag !== '')
    if (tags.length === 0) continue
    for (const tag of tags) if (byTag[tag.toLowerCase()] === undefined) byTag[tag.toLowerCase()] = name
    groups.push({ name, colour: colourOf(name, colours), members: tags })
  }

  return { groups, byTag }
}

function asTaskStatus(body: unknown): TaskStatus {
  const raw = (body ?? {}) as Record<string, unknown>
  return {
    status: typeof raw.status === 'string' ? raw.status : '',
    message: typeof raw.message === 'string' ? raw.message : '',
    progress: typeof raw.progress === 'number' ? raw.progress : 0,
    total: typeof raw.total === 'number' ? raw.total : 0,
    result: typeof raw.result === 'object' && raw.result !== null ? (raw.result as Record<string, unknown>) : null,
  }
}

/* ─────────────────────────── the live implementation ─────────────────────────── */

export function createNewWallApi(): NewWallApi {
  return {
    async wall(query, signal) {
      try {
        const init = signal ? { signal } : undefined
        return asWallPage(await requestJson<unknown>(wallUrl(query), init))
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async feeds() {
      try {
        return asFeeds(await requestJson<unknown>(feedsUrl()))
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async categories(signal) {
      try {
        const init = signal ? { signal } : undefined
        return asCategories(await requestJson<unknown>(categoriesUrl(), init))
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async download(request) {
      try {
        // The CSRF header comes from `shared/api`'s `withCsrf`: a hand-rolled
        // `fetch` here would 403 with `csrf_failed`.
        const body = await postJson<{ task_id?: unknown }>(downloadUrl(), {
          source: request.source,
          file_url: request.file_url,
          page_url: request.page_url ?? '',
          post_id: request.post_id ?? '',
          post_date: request.post_date ?? null,
          tags: [...request.tags],
        })
        const taskId = typeof body?.task_id === 'string' ? body.task_id : ''
        if (taskId === '') throw new Error('task_id_missing')
        return { task_id: taskId }
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async taskStatus(taskId) {
      try {
        return asTaskStatus(await requestJson<unknown>(taskStatusUrl(taskId)))
      } catch (error) {
        rethrowMissing(error)
      }
    },
    async mutateFeed(tag, kind, action) {
      await postJson<unknown>(feedsUrl(), { tag, kind, action })
    },
  }
}
