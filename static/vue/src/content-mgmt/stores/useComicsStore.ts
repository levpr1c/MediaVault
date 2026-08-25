/**
 * First Pinia store of the content-mgmt SPA — pattern-setting reference for
 * future stores in this build (setup-style defineStore, typed api/ client,
 * no `any`).
 *
 * Conventions established here:
 *  - State refs: `comics`, `loading`, `error`.
 *  - Read action (`load`) records failures in `error` and resolves normally.
 *  - Mutating actions set `error` AND rethrow, so callers can toast while
 *    bound UI still reacts to state; they refresh the list on success.
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

import {
  ComicsApiError,
  addComic,
  deleteComic,
  importCbzArchive,
  listComics,
  mergeComics,
  splitComic,
  updateComic,
  uploadComicFile,
} from '../api/comics'
import type {
  AddComicPayload,
  ComicListItem,
  ImportCbzResult,
  MergeResult,
  SplitResult,
  UpdateComicPayload,
  UploadFileResult,
} from '../api/comics'

function toMessage(err: unknown): string {
  if (err instanceof ComicsApiError) return err.message
  return err instanceof Error ? err.message : String(err)
}

export const useComicsStore = defineStore('comics', () => {
  // ── State ──
  const comics = ref<ComicListItem[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  // ── Actions ──

  /** Refresh `comics` from GET /api/comics/list. Failure kept in `error`. */
  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      comics.value = await listComics()
    } catch (err) {
      error.value = toMessage(err)
    } finally {
      loading.value = false
    }
  }

  /** Create a comic from page paths; returns the new id. */
  async function create(payload: AddComicPayload): Promise<number> {
    error.value = null
    try {
      const result = await addComic(payload)
      await load()
      return result.id
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Differential update (id-stable pages); list refreshed afterwards. */
  async function update(payload: UpdateComicPayload): Promise<void> {
    error.value = null
    try {
      await updateComic(payload)
      await load()
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Delete a comic and its page rows; list refreshed afterwards. */
  async function remove(id: number): Promise<void> {
    error.value = null
    try {
      await deleteComic(id)
      comics.value = comics.value.filter((c) => c.id !== id)
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Split BEFORE at_page; returns the created second comic. */
  async function split(id: number, atPage: number): Promise<SplitResult> {
    error.value = null
    try {
      const result = await splitComic(id, atPage)
      await load()
      return result
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Append second comic's pages after first; returns merged comic info. */
  async function merge(ids: [number, number]): Promise<MergeResult> {
    error.value = null
    try {
      const result = await mergeComics(ids)
      await load()
      return result
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Upload a single image; returns its media_dir-relative path. */
  async function uploadFile(file: File): Promise<UploadFileResult> {
    error.value = null
    try {
      return await uploadComicFile(file)
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  /** Import a .cbz archive; returns naturally sorted page paths. */
  async function importCbz(file: File): Promise<ImportCbzResult> {
    error.value = null
    try {
      return await importCbzArchive(file)
    } catch (err) {
      error.value = toMessage(err)
      throw err
    }
  }

  return {
    comics,
    loading,
    error,
    load,
    create,
    update,
    remove,
    split,
    merge,
    uploadFile,
    importCbz,
  }
})
