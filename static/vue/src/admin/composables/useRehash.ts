import { ref } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'

/**
 * Rehash polling flow for DatabaseView.
 * Extracted from admin/views/DatabaseView.vue verbatim.
 */
export function useRehash(deps: {
  t: (key: string) => string
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  readError: (resp: Response) => Promise<string>
  errorText: (err: unknown) => string
}) {
  const { t, notify, readError, errorText } = deps
  const rehashActive = ref(false)
  const rehashBar = ref(0)
  const rehashText = ref('')
  let rehashTimer: ReturnType<typeof setInterval> | null = null

  function startRehash(): void {
    void (async () => {
      try {
        const resp = await fetch('/api/rehash', { method: 'POST' })
        if (!resp.ok) throw new Error(await readError(resp))
        const data = (await resp.json()) as { total?: number }
        if ((data.total ?? 0) === 0) {
          notify(t('admin.database.noDuplicates'), 'success')
          return
        }
        rehashActive.value = true
        rehashBar.value = 0
        rehashText.value = t('admin.database.rehashRunning')
        pollRehash()
      } catch (err) {
        notify(errorText(err), 'error')
      }
    })()
  }

  function pollRehash(): void {
    if (rehashTimer) clearInterval(rehashTimer)
    rehashTimer = setInterval(() => {
      void (async () => {
        try {
          const resp = await fetch('/api/rehash-progress')
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const data = (await resp.json()) as { status?: string; done?: number; total?: number; error?: string }
          if (data.status === 'done') {
            stopRehashPoll()
            rehashActive.value = false
            notify(t('admin.database.rehashDone'), 'success')
          } else if (data.status === 'error') {
            stopRehashPoll()
            rehashActive.value = false
            notify(data.error || t('admin.database.error'), 'error')
          } else {
            rehashBar.value = data.total && data.total > 0 ? Math.round(((data.done ?? 0) / data.total) * 100) : 0
            rehashText.value = `${data.done ?? 0} / ${data.total ?? 0}`
          }
        } catch {
          stopRehashPoll()
          rehashActive.value = false
        }
      })()
    }, 1000)
  }

  function stopRehashPoll(): void {
    if (rehashTimer) {
      clearInterval(rehashTimer)
      rehashTimer = null
    }
  }

  return { rehashActive, rehashBar, rehashText, startRehash, pollRehash, stopRehashPoll }
}
