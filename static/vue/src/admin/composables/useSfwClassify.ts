import { computed, ref } from 'vue'
import type { NotifyOptions, NotifyType } from '../../shared/notify'

/**
 * SFW/NSFW-классификация для DatabaseView.
 *
 * Модель грузится в фоне на сервере (`tasks/sfw_classify.py`), поэтому здесь
 * только поллинг `GET /api/admin/sfw-classify/status`. ETA не «крутилка»: сервер
 * отдаёт `ms_per_file`, посчитанный на уже обработанных файлах, и `eta_seconds`
 * из него — поэтому цифра на экране честная, а не выдуманная из общего времени.
 */

export interface SfwTaggerStatus {
  available: boolean
  extra: boolean
  model_present: boolean
  model_dir: string
  hint: string
  reason: string
}

export interface SfwStatus {
  status: 'idle' | 'running' | 'done' | 'cancelled' | 'error'
  task_id: string
  trigger: string
  mode: string
  source: string
  index: number
  total: number
  classified: number
  skipped: number
  errors: number
  counts: Record<string, number>
  sources: Record<string, number>
  photo_weakness: number
  ms_per_file: number
  eta_seconds: number
  elapsed_seconds: number
  last_path: string
  error: string
  started_at: number | null
  finished_at: number | null
  tagger: SfwTaggerStatus
  auto_classify: boolean
  last_decision: string
}

/** Стартовое состояние — рисуем блок до первого ответа сервера. */
function emptyStatus(): SfwStatus {
  return {
    status: 'idle',
    task_id: '',
    trigger: '',
    mode: '',
    source: '',
    index: 0,
    total: 0,
    classified: 0,
    skipped: 0,
    errors: 0,
    counts: { general: 0, sensitive: 0, questionable: 0, explicit: 0 },
    sources: { model: 0, tags: 0 },
    photo_weakness: 0,
    ms_per_file: 0,
    eta_seconds: 0,
    elapsed_seconds: 0,
    last_path: '',
    error: '',
    started_at: null,
    finished_at: null,
    tagger: {
      available: false, extra: false, model_present: false,
      model_dir: '', hint: 'uv sync --extra tagger', reason: '',
    },
    auto_classify: true,
    last_decision: '',
  }
}

export function useSfwClassify(deps: {
  t: (key: string, named?: Record<string, unknown>) => string
  notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number
  readError: (resp: Response) => Promise<string>
  errorText: (err: unknown) => string
}) {
  const { t, notify, readError, errorText } = deps
  const status = ref<SfwStatus>(emptyStatus())
  const busy = ref(false)
  const error = ref('')
  let timer: ReturnType<typeof setInterval> | null = null

  const running = computed(() => status.value.status === 'running')
  const percent = computed(() => {
    const { index, total } = status.value
    if (!total) return 0
    return Math.min(100, Math.round((index / total) * 100))
  })
  /** «n / total»: index включает пропущенные, classified — записанные. */
  const progressText = computed(() => `${status.value.index} / ${status.value.total}`)
  const etaText = computed(() => {
    const { eta_seconds: eta, ms_per_file: ms } = status.value
    if (!running.value || !eta) return ''
    const minutes = Math.floor(eta / 60)
    const seconds = Math.round(eta % 60)
    const left = minutes > 0
      ? t('admin.database.sfwEtaMin', { m: minutes, s: seconds })
      : t('admin.database.sfwEtaSec', { s: seconds })
    return `${left} · ${t('admin.database.sfwPerFile', { ms: Math.round(ms) })}`
  })
  const counts = computed(() => status.value.counts)
  const tagger = computed(() => status.value.tagger)

  async function refresh(): Promise<void> {
    try {
      const resp = await fetch('/api/admin/sfw-classify/status')
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = (await resp.json()) as SfwStatus
      status.value = { ...emptyStatus(), ...data }
      if (data.status === 'running' && !timer) startPolling()
      if (data.status !== 'running' && timer) stopPolling()
    } catch (err) {
      error.value = errorText(err)
    }
  }

  function startPolling(): void {
    if (timer) clearInterval(timer)
    timer = setInterval(() => void refresh(), 1500)
  }

  function stopPolling(): void {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  /** Прогон по кнопке. Пустой `limit` = вся непроклассифицированная библиотека. */
  async function startRun(): Promise<void> {
    if (busy.value || running.value) return
    busy.value = true
    error.value = ''
    try {
      // mode='auto': модель, если extra стоит; иначе честный тег-fallback
      // (сервер вернёт source: 'tags' и блок это покажет).
      const resp = await fetch('/api/admin/sfw-classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'auto' }),
      })
      if (resp.status === 409) {
        // Кто-то уже гонит (стартовый авто-прогон) — присоединяемся, не дублируем.
        notify(t('admin.database.sfwAlreadyRunning'), 'success')
        await refresh()
        startPolling()
        return
      }
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { total?: number; source?: string }
      if (!data.total) {
        notify(t('admin.database.sfwNothing'), 'success')
        await refresh()
        return
      }
      notify(t('admin.database.sfwStarted', { n: data.total }), 'success')
      await refresh()
      startPolling()
    } catch (err) {
      const message = errorText(err)
      error.value = message
      notify(message, 'error')
    } finally {
      busy.value = false
    }
  }

  async function cancelRun(): Promise<void> {
    try {
      const resp = await fetch('/api/admin/sfw-classify/cancel', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { cancelled?: boolean }
      notify(
        data.cancelled ? t('admin.database.sfwCancelling') : t('admin.database.sfwNotRunning'),
        'success',
      )
      await refresh()
    } catch (err) {
      notify(errorText(err), 'error')
    }
  }

  /** Авто-прогон на старте сервера: настройка читается только при загрузке. */
  async function setAuto(flag: boolean): Promise<void> {
    try {
      const resp = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sfw_auto_classify: flag }),
      })
      if (!resp.ok) throw new Error(await readError(resp))
      status.value.auto_classify = flag
      notify(t('admin.database.saved'), 'success')
    } catch (err) {
      notify(errorText(err), 'error')
      await refresh()
    }
  }

  return {
    status, busy, error, running, percent, progressText, etaText, counts, tagger,
    refresh, startRun, cancelRun, setAuto, stopPolling,
  }
}
