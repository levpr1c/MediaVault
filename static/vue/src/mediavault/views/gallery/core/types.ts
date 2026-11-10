/**
 * Wire types for the gallery mockup.
 *
 * Mirrors the frozen Pydantic contracts in the reference implementation:
 *
 * - `GalleryFile` ← `MediaVault/src/app/schemas.py:11-21`
 * - `GalleryResponse` ← `MediaVault/src/app/schemas.py:23-34`
 *
 * The unions are deliberately NARROWER than the backend's. The `files.type`
 * column has the domain `image|video|audio|other`
 * (`media_helpers.py:239-247`) but only `image` and `video` actually occur in
 * the live 2832-row DB, and the gallery UI branches on exactly those two.
 * `folder_type` likewise only ever holds `gallery` or `downloads` — the live
 * DB has zero `comics` rows, which is why the real endpoint omits the `comics`
 * key from `folder_counts` entirely (`media_gallery.py:176-180`, the key is
 * only inserted when the count is truthy).
 *
 * Where the reference types a field `| None`, the mockup types it as `| null`:
 * Pydantic serialises absent to JSON `null`, so the browser never sees `undefined`.
 */

export type MediaType = 'image' | 'video'

export type FolderKey = 'gallery' | 'downloads'

export type SortKey = 'name' | 'newest' | 'oldest'

export type GridMode = 'masonry' | 'fixed'

export type Fit = 'cover' | 'contain'

export type Density = 's' | 'm' | 'l'

/**
 * `files.content_kind` — the art/real classifier's answer
 * (`tasks/content_kind_job.py`, column added by `a83f5d1c9e70`).
 *
 * Four values, and `comic` / `unknown` are NOT shades of `art`: `unknown` means
 * the model LOOKED and could not tell, `comic` is reserved for comic pages that
 * are never asked about at all. That is why the `Real` pill tests `=== 'real'`
 * rather than `!== 'art'`: an unclassified row must never be shown as a photo.
 */
export type ContentKind = 'art' | 'real' | 'comic' | 'unknown'

export interface GalleryFile {
  path: string
  name: string
  /** Comma-separated CSV, never JSON — see `db_index.py:106-110`. */
  tags: string
  type: MediaType
  /** `0` when unknown; there is no `ext` or `mime` column to fall back on. */
  width: number
  /** `0` when unknown. */
  height: number
  mtime: number
  source_site: string | null
  /** Mirrors `_has_non_meta_tags`: the file carries at least one non-`meta` tag. */
  fetched: boolean
  /**
   * `files.content_rating` — `general | sensitive | questionable | explicit`,
   * or `null` when the row has never been classified.
   *
   * OPTIONAL on purpose, and the reason is worth knowing: `isSfwMasked` fails
   * CLOSED on a missing value, so a caller that forgets it plates a family
   * photo — that was the live bug (30 of 30 tiles plated). It is NOT made
   * required because ~24 test fixtures construct `GalleryFile` literals and a
   * mandatory field turns every one of them into churn without buying a single
   * runtime guarantee; the two production call sites (the wall and the tile)
   * pass it explicitly and both are covered by `SfwMode.test.ts`.
   */
  rating?: string | null
  /**
   * `files.content_kind` — `art | real | comic | unknown`, or `null` when the row
   * has never been classified (`a83f5d1c9e70`, `tasks/content_kind_job.py`).
   *
   * OPTIONAL for the same reason as `rating`: two dozen test fixtures build
   * `GalleryFile` literals, and the two production call sites pass it through.
   * The wire name is kept (snake_case, like `source_site`) so a reader can grep
   * one spelling on both sides — the `rating` field already cost a live bug
   * because the mapper dropped a column the server was sending.
   */
  content_kind?: ContentKind | null
}

export interface GalleryResponse {
  files: GalleryFile[]
  total: number
  pages: number
  page: number
  per_page: number
  /** Flat `tag name -> #rrggbb` map, from `_get_tag_categories` (`media_helpers.py:111-129`). */
  categories: Record<string, string>
  folder_counts: Record<string, number>
  /** Counts per `source_site`, NULL rows excluded (`media_gallery.py:184-191`). */
  site_counts: Record<string, number>
  media_dir_set: boolean
  current_folder: string
  current_site: string
}