import { ref } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'

export interface RegenEvent {
  type: string
  current?: number
  total?: number
  generated?: number
  skipped?: number
  failed?: number
  message?: string
}

/**
 * Thumbnail-regen SSE flow for DatabaseView.
 * Extracted from admin/views/DatabaseView.vue verbatim.
 */
export function useRegenThumbnails(deps: {
  t: (key: string) => string
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  readError: (resp: Response) => Promise<string>
  errorText: (err: unknown) => string
  sse: { connect: (url: string, handlers: { onMessage: (d: unknown) => void; onError: () => void }) => void; close: () => void }
}) {
  const { t, notify, readError, errorText, sse } = deps
  const regenActive = ref(false)
  const regenBar = ref(0)
  const regenText = ref('')
  const regenError = ref('')

  function handleRegenEvent(d: RegenEvent): void {
    if (d.type === 'start') {
      regenBar.value = 0
      regenText.value = `0 / ${d.total ?? 0}`
    } else if (d.type === 'progress') {
      regenBar.value = d.total && d.total > 0 ? Math.round(((d.current ?? 0) / d.total) * 100) : 0
      regenText.value = `${d.current ?? 0} / ${d.total ?? 0}`
    } else if (d.type === 'done') {
      regenBar.value = 100
      regenText.value = `${d.total ?? 0} ${t('admin.database.processed')}`
      regenActive.value = false
      sse.close()
      notify(t('admin.database.done'), 'success')
    } else if (d.type === 'cancelled') {
      regenActive.value = false
      sse.close()
      notify(t('admin.database.cancelled'), 'success')
    } else if (d.type === 'error') {
      regenActive.value = false
      regenError.value = d.message || t('admin.database.error')
      sse.close()
    }
  }

  function startRegen(): void {
    void (async () => {
      try {
        // POST first: it wipes the cache and mints the one-time SSE token. The
        // stream itself refuses to run without it, which is what keeps a
        // cross-site GET (EventSource can only GET) from triggering a regen.
        const resp = await fetch('/api/regenerate_thumbnails/start', { method: 'POST' })
        if (!resp.ok) throw new Error(await readError(resp))
        const { token } = (await resp.json()) as { token: string }
        regenActive.value = true
        regenError.value = ''
        regenBar.value = 0
        regenText.value = t('admin.database.running')
        sse.connect(`/api/regenerate_thumbnails/stream?token=${encodeURIComponent(token)}`, {
          onMessage: (d) => handleRegenEvent(d as RegenEvent),
          onError: () => {
            regenActive.value = false
            regenError.value = t('admin.database.connectionLost')
          },
        })
      } catch (err) {
        notify(errorText(err), 'error')
      }
    })()
  }

  function cancelRegen(): void {
    void (async () => {
      try {
        const resp = await fetch('/api/cancel_regen', { method: 'POST' })
        if (!resp.ok) throw new Error(await readError(resp))
        notify(t('admin.database.done'), 'success')
      } catch (err) {
        notify(errorText(err), 'error')
      }
    })()
  }

  return { regenActive, regenBar, regenText, regenError, startRegen, handleRegenEvent, cancelRegen }
}
