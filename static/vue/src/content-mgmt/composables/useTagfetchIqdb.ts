/**
 * useTagfetchIqdb — mode 02 «Найти по файлу».
 *
 * The first UI `POST /api/samples/{sample_id}/iqdb` has ever had. Three things
 * about that endpoint shape this file:
 *
 *  · it is SAMPLE-SCOPED. The id is a digest of a path, and the resolver only
 *    knows files the sample walk finds (`sample_<32hex>…`, plus the 40-hex
 *    previews it reports as unresolvable). There is no route that takes an
 *    arbitrary library path, so the picker lists exactly what can be sent —
 *    inventing a wider route is backend work, not a UI decision. The mode says
 *    this on screen instead of offering a drop zone that would 404.
 *
 *  · `no_matches` WITH an empty list is a SUCCESS (IQDB compared the image and
 *    knows nothing like it), while `blocked`/`unreachable`/`bad_response`/
 *    `iqdb_error` mean no comparison happened at all. They are rendered as two
 *    different empty states — «сайт ответил — нет» vs «сайт не ответил» — because
 *    reporting a timeout as "not found" is the lie this whole screen is about.
 *
 *  · it answers in 2–140 s (a volunteer server queues). One lookup registers a
 *    dock job so switching tabs cannot lose it, and the abort controller is what
 *    the dock's × calls.
 *
 * Writing tags goes through `POST /api/save_file` with `source: 'tag_editor'` —
 * the endpoint takes the tag string as given (merge into `files.tags`, insert the
 * row if the preview was never indexed), which is exactly "take these tags".
 * Nothing is written before the confirmation row is accepted.
 */
import { computed, ref } from 'vue'
import type { Ref } from 'vue'
import { addJob, dismissJob, finishJob } from './useTagfetchJobs'
import { useUntagged } from './useUntagged'

export interface SampleItem {
  id: string
  path: string
  name: string
  hash: string
  state: 'ready' | 'unindexed' | 'unresolvable'
  size: number
  width: number
  height: number
  mtime: number
  tags: string
}

export interface IqdbMatch {
  service: string
  post_url: string
  post_id: string
  similarity: number | null
  thumbnail: string
  section: string
  tags: string[]
  size: string
  rating: string
}

/** matches = a real answer with hits; no-match / no-verdict are DIFFERENT answers. */
export type IqdbOutcome = 'idle' | 'matches' | 'no-match' | 'no-verdict'

interface SamplesPayload {
  /**
   * The route answers under `samples` (routes/samples.py), not `items` — the
   * list is `{'ok', 'samples', 'total', 'unindexed', 'unresolvable', 'missing'}`.
   * Reading `items` here silently rendered an empty picker while `total` said 28.
   */
  samples?: SampleItem[]
  total?: number
  unindexed?: number
  unresolvable?: number
  error?: string
}

interface IqdbPayload {
  ok?: boolean
  matches?: IqdbMatch[]
  count?: number
  reason?: string | null
  sent_bytes?: number
}

const SAMPLES_PER_PAGE = 60

export function useTagfetchIqdb() {
  const samples = ref<SampleItem[]>([]) as Ref<SampleItem[]>
  const samplesTotal = ref(0)
  const samplesLoading = ref(false)
  const samplesError = ref('')
  const filter = ref('')

  const selectedId = ref('')
  const searching = ref(false)
  const outcome = ref<IqdbOutcome>('idle')
  const matches = ref<IqdbMatch[]>([]) as Ref<IqdbMatch[]>
  const reason = ref('')
  const sentBytes = ref(0)
  const error = ref('')

  /** The confirmation row: tags ticked by the owner, before any write. */
  const pendingTags = ref<string[]>([])
  const saving = ref(false)
  const savedMessage = ref('')
  const saveError = ref('')

  let abort: AbortController | null = null

  const selected = computed<SampleItem | null>(
    () => samples.value.find((item) => item.id === selectedId.value) ?? null,
  )

  const visibleSamples = computed<SampleItem[]>(() => {
    const needle = filter.value.trim().toLowerCase()
    if (!needle) return samples.value
    return samples.value.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) || item.tags.toLowerCase().includes(needle),
    )
  })

  /** Best match = highest similarity IQDB printed; `null` rows sort last. */
  const bestMatch = computed<IqdbMatch | null>(() => {
    let best: IqdbMatch | null = null
    for (const match of matches.value) {
      if (match.similarity === null) continue
      if (!best || (best.similarity ?? -1) < match.similarity) best = match
    }
    return best ?? matches.value[0] ?? null
  })

  async function loadSamples(): Promise<void> {
    samplesLoading.value = true
    samplesError.value = ''
    try {
      const resp = await fetch(`/api/samples?page=1&per_page=${SAMPLES_PER_PAGE * 4}`)
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as SamplesPayload
      samples.value = data.samples ?? []
      samplesTotal.value = data.total ?? samples.value.length
      samplesError.value = data.error ?? ''
      if (!selectedId.value && samples.value.length > 0) selectedId.value = samples.value[0].id
    } catch (err) {
      samplesError.value = err instanceof Error ? err.message : String(err)
    } finally {
      samplesLoading.value = false
    }
  }

  function select(id: string): void {
    selectedId.value = id
    resetResult()
  }

  function resetResult(): void {
    abort?.abort()
    abort = null
    searching.value = false
    outcome.value = 'idle'
    matches.value = []
    reason.value = ''
    sentBytes.value = 0
    error.value = ''
    pendingTags.value = []
    savedMessage.value = ''
    saveError.value = ''
  }

  /** Run the lookup. `title`/`waiting` are localised by the caller (dock copy). */
  async function lookup(copy: {
    title: string
    waiting: string
    /** «4 совпадения» / «совпадений нет» — the dock's closing line. */
    answered: (n: number) => string
    /** The same sentence the panel prints for a refusal — never a raw code. */
    reasonText: (reason: string) => string
  }): Promise<void> {
    const item = selected.value
    if (!item || searching.value) return
    resetResult()
    searching.value = true
    const jobId = addJob({
      mode: '02',
      kind: 'iqdb',
      title: copy.title,
      log: copy.waiting,
      done: 0,
      total: 0,
      percent: null,
      status: 'running',
      cancellable: true,
    })
    abort = new AbortController()
    try {
      const resp = await fetch(`/api/samples/${encodeURIComponent(item.id)}/iqdb`, {
        method: 'POST',
        signal: abort.signal,
      })
      const data = (await resp.json().catch(() => ({}))) as IqdbPayload & { error?: string }
      if (resp.ok) {
        matches.value = Array.isArray(data.matches) ? data.matches : []
        reason.value = data.reason ?? ''
        sentBytes.value = data.sent_bytes ?? 0
        outcome.value = matches.value.length > 0 ? 'matches' : 'no-match'
        finishJob(jobId, 'done', copy.answered(matches.value.length))
      } else {
        // 409 / 502 with a reason: no comparison happened. Never "not found".
        reason.value = data.reason || data.error || `HTTP ${resp.status}`
        outcome.value = 'no-verdict'
        finishJob(jobId, 'failed', copy.reasonText(reason.value))
      }
    } catch (err) {
      if (!abort?.signal.aborted) {
        error.value = err instanceof Error ? err.message : String(err)
        outcome.value = 'no-verdict'
        reason.value = error.value
        finishJob(jobId, 'failed', error.value)
      }
    } finally {
      searching.value = false
      abort = null
    }
  }

  function cancelLookup(): void {
    abort?.abort()
    abort = null
    searching.value = false
    outcome.value = 'no-verdict'
    reason.value = 'cancelled'
  }

  /** The dock's × for an IQDB job — same abort, without inventing a verdict. */
  function cancelJobById(jobId: string): void {
    dismissJob(jobId)
    cancelLookup()
  }

  function togglePending(tag: string): void {
    pendingTags.value = pendingTags.value.includes(tag)
      ? pendingTags.value.filter((t) => t !== tag)
      : [...pendingTags.value, tag]
  }

  /** Preload the confirmation row with one match's tags (all ticked). */
  function propose(match: IqdbMatch): void {
    savedMessage.value = ''
    saveError.value = ''
    pendingTags.value = [...match.tags]
  }

  /** `save_file` with `tag_editor`: it merges into `files.tags` verbatim. */
  async function saveTags(tags: string[]): Promise<boolean> {
    const item = selected.value
    if (!item || tags.length === 0 || saving.value) return false
    saving.value = true
    saveError.value = ''
    savedMessage.value = ''
    try {
      const resp = await fetch('/api/save_file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: item.path, tags: tags.join(','), source: 'tag_editor' }),
      })
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; tags?: string; error?: string }
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`)
      savedMessage.value = data.tags ?? tags.join(',')
      pendingTags.value = []
      // The queue's counts are server numbers: re-read them, never decrement here.
      void useUntagged().load()
      return true
    } catch (err) {
      saveError.value = err instanceof Error ? err.message : String(err)
      return false
    } finally {
      saving.value = false
    }
  }

  return {
    samples,
    samplesTotal,
    samplesLoading,
    samplesError,
    filter,
    visibleSamples,
    selectedId,
    selected,
    searching,
    outcome,
    matches,
    bestMatch,
    reason,
    sentBytes,
    error,
    pendingTags,
    saving,
    savedMessage,
    saveError,
    loadSamples,
    select,
    resetResult,
    lookup,
    cancelLookup,
    cancelJobById,
    togglePending,
    propose,
    saveTags,
  }
}
