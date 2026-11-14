/**
 * Downloading one wall post, and saying the truth while the endpoint is missing.
 *
 * ── THE CONTRACT ────────────────────────────────────────────────────────────
 * `POST /api/new/download {source, file_url, page_url?, post_id?, post_date?,
 * tags}` answers `{task_id}`, and progress is polled through the EXISTING channel
 * `GET /api/content-mgmt/search/task/{task_id}` — the download lane's own note is
 * explicit that no second progress endpoint is added, so this file adds none.
 *
 * ── 404 IS THE EXPECTED ANSWER TODAY ───────────────────────────────────────
 * The endpoint is not deployed yet. A 404 therefore becomes the `missing` phase,
 * and the BUTTON ITSELF says so («скачивание пока не подключено») and stops being
 * pressable. The alternative — a button that looks alive and does nothing — is the
 * exact defect the brief names.
 *
 * ── WHY THE STATE IS PER POST AND NOT PER WALL ─────────────────────────────
 * Two tiles can be downloading at once, one can fail while the other succeeds, and
 * a failure is a sentence next to the post it belongs to. So the unit is the post
 * key, and the tile renders its own phase.
 *
 * ── `done` REPLACES `already_local` RATHER THAN WAITING FOR A REFETCH ───────
 * The server marks ownership on the next wall request; the reader who just
 * pressed the button should not wait for one. `isOwned` ORs the two, so the tile
 * turns «уже у тебя» on success and stays that way if the wall is refetched.
 *
 * Every timer is owned: leaving the page clears them, and a poll chain that has
 * become pointless stops after `MAX_POLLS` instead of counting to infinity.
 */

import { ref, type Ref } from 'vue'

import { createNewWallApi, EndpointMissing, type NewWallApi } from './api'
import type { WallPost } from './types'
import { postKey } from './wall-logic'

/**
 * `idle` — pressable. `running` — a task exists. `done` — in the library now.
 * `missing` — the endpoint is not deployed. `error` — the task or the request failed.
 */
export type DownloadPhase = 'idle' | 'running' | 'done' | 'missing' | 'error'

/** How often a task is asked. The existing search downloads poll at the same rate. */
export const DOWNLOAD_POLL_MS = 2000

/** ~5 minutes at {@link DOWNLOAD_POLL_MS}. A stuck task stops being our problem. */
export const DOWNLOAD_MAX_POLLS = 150

export interface UseWallDownload {
  /** Phase per `source:id`. Absent means `idle`. */
  phases: Ref<Record<string, DownloadPhase>>
  /** The server's own message for a failed post, rendered as text. */
  details: Ref<Record<string, string>>
  phaseOf: (post: WallPost) => DownloadPhase
  detailOf: (post: WallPost) => string
  /** In the library — by the payload's flag OR by a task that just completed. */
  isOwned: (post: WallPost) => boolean
  start: (post: WallPost) => Promise<void>
  dispose: () => void
}

export interface WallDownloadOptions {
  pollMs?: number
  maxPolls?: number
}

export function useWallDownload(
  api: NewWallApi = createNewWallApi(),
  options: WallDownloadOptions = {},
): UseWallDownload {
  const pollMs = options.pollMs ?? DOWNLOAD_POLL_MS
  const maxPolls = options.maxPolls ?? DOWNLOAD_MAX_POLLS

  const phases = ref<Record<string, DownloadPhase>>({})
  const details = ref<Record<string, string>>({})

  const timers = new Set<ReturnType<typeof setTimeout>>()
  let disposed = false

  function phaseOf(post: WallPost): DownloadPhase {
    return phases.value[postKey(post)] ?? 'idle'
  }

  function detailOf(post: WallPost): string {
    return details.value[postKey(post)] ?? ''
  }

  function isOwned(post: WallPost): boolean {
    return post.already_local || phaseOf(post) === 'done'
  }

  function put(key: string, phase: DownloadPhase, detail?: string): void {
    phases.value = { ...phases.value, [key]: phase }
    if (detail !== undefined) details.value = { ...details.value, [key]: detail }
  }

  async function start(post: WallPost): Promise<void> {
    const key = postKey(post)
    if (disposed || isOwned(post) || phaseOf(post) === 'running') return
    put(key, 'running', '')
    try {
      const { task_id: taskId } = await api.download({
        source: post.source,
        file_url: post.file_url,
        page_url: post.page_url,
        post_id: post.id,
        post_date: post.post_date,
        tags: post.tags,
      })
      schedule(key, taskId, 0)
    } catch (error) {
      if (error instanceof EndpointMissing) {
        // Not a failure: the server simply does not serve the download endpoint yet.
        put(key, 'missing', '')
        return
      }
      put(key, 'error', messageOf(error))
    }
  }

  /**
   * One poll, then the next. A transient failure keeps polling (the existing
   * download path does the same) because a task that is running is more likely to
   * still be running than to have vanished; a 404 on the task, a `failed` status
   * and the attempt cap all stop the chain.
   */
  function schedule(key: string, taskId: string, attempt: number): void {
    if (disposed) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      void poll(key, taskId, attempt)
    }, pollMs)
    timers.add(timer)
  }

  async function poll(key: string, taskId: string, attempt: number): Promise<void> {
    if (disposed) return
    try {
      const status = await api.taskStatus(taskId)
      if (status.status === 'completed') {
        put(key, 'done', '')
        return
      }
      if (status.status === 'failed') {
        put(key, 'error', status.message !== '' ? status.message : status.status)
        return
      }
    } catch (error) {
      if (error instanceof EndpointMissing) {
        // The progress channel is gone as well; there is nothing left to wait for.
        put(key, 'error', messageOf(error))
        return
      }
      // Anything else is treated as transient and retried inside the cap.
    }
    if (attempt + 1 >= maxPolls) {
      put(key, 'error', 'timeout')
      return
    }
    schedule(key, taskId, attempt + 1)
  }

  function dispose(): void {
    disposed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
  }

  return { phases, details, phaseOf, detailOf, isOwned, start, dispose }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
