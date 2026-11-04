import type { CsLightboxItem, CsTaskStatus, CsMangaCheck } from './useSearch'
import { unwrapProxyUrl } from '../../shared/cdnProxy'
import { useNotify } from '../../shared/notify'

// ── Helpers ────────────────────────────────────────────────────

const { notify } = useNotify()

/** Build a human-readable download summary from a file's metadata */
export function downloadSummary(file: CsLightboxItem, count = 1): string {
  const parts: string[] = []

  // File name (truncate if > 40 chars)
  const name = file._galleryTitle || file._displayName || file.name || ''
  if (name) {
    parts.push(name.length > 40 ? name.slice(0, 37) + '...' : name)
  }

  // Character (from tags_by_category)
  const chars = file._tagsByCategory?.['character']
  if (chars?.length) {
    parts.push(chars.slice(0, 2).join(', '))
  }

  // Copyright (from tags_by_category)
  const copyright = file._tagsByCategory?.['copyright']
  if (copyright?.length) {
    parts.push(copyright[0])
  }

  // Author (from tags_by_category or _author)
  const artists = file._tagsByCategory?.['artist'] || file._tagsByCategory?.['author']
  if (artists?.length) {
    parts.push(artists[0])
  }

  // First 2 general tags
  const general = file._tagsByCategory?.['general']
  if (general?.length) {
    parts.push(general.slice(0, 2).join(', '))
  }

  if (count > 1) {
    return `${count} files — ${parts.join(' · ')}`
  }
  return parts.join(' · ') || 'Download completed'
}

/** Poll download task status every 2 seconds until completed/failed */
function pollTask(
  taskId: string,
  onDone: (err: string | null, result?: { count: number; comics_id?: number }) => void,
): void {
  const iv = setInterval(async () => {
    try {
      const res = await fetch(`/api/content-mgmt/search/task/${taskId}`)
      if (!res.ok) return // Keep polling on transient errors
      const status: CsTaskStatus = await res.json()

      if (status.status === 'completed') {
        clearInterval(iv)
        onDone(null, status.result)
      } else if (status.status === 'failed') {
        clearInterval(iv)
        onDone(status.message || 'Download failed')
      } else if (status.status === 'running' && status.total && status.total > 0) {
        notify(`Download: ${status.progress || 0}/${status.total}`, 'info')
      }
    } catch {
      // Keep polling on network errors
    }
  }, 2000)
}

// ── useDownload ────────────────────────────────────────────────

export function useDownload() {
  /** Download a single R34/Danbooru file */
  async function downloadR34Dan(file: CsLightboxItem): Promise<void> {
    // `file.path` for Danbooru is the display proxy (`/api/cdn?url=…`), because
    // cdn.donmai.us is IP-blocked for the browser. The backend downloads the
    // remote URL itself, so the proxy has to be unwrapped first.
    const url = unwrapProxyUrl(file.path)
    if (!url || !/^https?:\/\//i.test(url)) {
      notify('Download URL is missing or invalid', 'error')
      return
    }
    try {
      const payload = {
        url,
        source: file._source.toLowerCase(),
        tags: file.tags || '',
        tags_by_category: file._tagsByCategory || {},
      }

      const res = await fetch('/api/content-mgmt/search/download-async', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()

      if (data.error) {
        notify(data.error, 'error')
        return
      }

      notify('Download started', 'info')
      pollTask(data.task_id, (err) => {
        if (err) {
          notify(err, 'error')
          return
        }
        notify(downloadSummary(file), 'success')
      })
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Download failed', 'error')
    }
  }

  /** Download an NHentai manga (checks dir, then downloads all pages) */
  async function downloadNhentai(file: CsLightboxItem): Promise<void> {
    if (!file._gid || !file._mid) return

    try {
      // Check if directory already exists
      const checkUrl =
        `/api/content-mgmt/search/check-manga-dir` +
        `?gid=${encodeURIComponent(String(file._gid))}` +
        `&media_id=${encodeURIComponent(String(file._mid))}` +
        `&title=${encodeURIComponent(file._galleryTitle || '')}`

      const checkRes = await fetch(checkUrl)
      const check: CsMangaCheck = await checkRes.json()

      if (check.error) {
        notify(check.error, 'error')
        return
      }

      let overwrite = false
      if (check.exists) {
        overwrite = window.confirm(
          `Directory already exists: ${check.dir}\nOverwrite?`,
        )
        if (!overwrite) {
          notify('Download cancelled', 'info')
          return
        }
      }

      // Start download
      const payload = {
        source: 'nhentai',
        gid: file._gid,
        media_id: file._mid,
        num_pages: file._numPages || 1,
        title: file._galleryTitle || '',
        tags: file.tags || '',
        overwrite,
      }

      const res = await fetch('/api/content-mgmt/search/download-manga-async', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()

      if (data.error) {
        notify(data.error, 'error')
        return
      }

      notify('Download started', 'info')
      pollTask(data.task_id, (err, result) => {
        if (err) {
          notify(err, 'error')
          return
        }
        const title = file._galleryTitle || ''
        let msg = title
          ? `Download completed: ${result?.count || 0} files — ${title.length > 40 ? title.slice(0, 37) + '...' : title}`
          : `Download completed: ${result?.count || 0} files`
        if (result?.comics_id) {
          msg += ` — View comics: /comics/view?id=${result.comics_id}`
        }
        notify(msg, 'success')
      })
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Download failed', 'error')
    }
  }

  /** Download from a plugin source (optionally as art pack/comic) */
  async function downloadPlugin(
    file: CsLightboxItem,
    requestComic = false,
    comicTitle?: string,
  ): Promise<void> {
    const url = unwrapProxyUrl(file._galleryUrl || file.path)
    if (!url || !/^https?:\/\//i.test(url)) {
      notify('Download URL is missing or invalid', 'error')
      return
    }
    try {
      const payload: Record<string, unknown> = {
        source: file._source,
        url,
        title: file._galleryTitle || '',
        tags: file.tags || '',
      }

      if (requestComic) {
        payload.request_comic = true
        if (comicTitle) {
          payload.comic_title = comicTitle
        }
      }

      const res = await fetch('/api/content-mgmt/search/download-plugin-async', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()

      if (data.error) {
        notify(data.error, 'error')
        return
      }

      notify('Download started', 'info')
      pollTask(data.task_id, (err, result) => {
        if (err) {
          notify(err, 'error')
          return
        }
        let msg = downloadSummary(file, result?.count || 0)
        if (result?.comics_id) {
          msg += ` — View comics: /comics/view?id=${result.comics_id}`
        }
        notify(msg, 'success')
      })
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Download failed', 'error')
    }
  }

  return {
    downloadR34Dan,
    downloadNhentai,
    downloadPlugin,
  }
}
