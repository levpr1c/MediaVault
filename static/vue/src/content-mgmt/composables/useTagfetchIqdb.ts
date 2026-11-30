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
import { replaceIqdbSample } from '../api/iqdb'
import type { ReplaceSampleResult, ReplaceStepName } from '../api/iqdb'
import { addJob, dismissJob, finishJob } from './useTagfetchJobs'
import { useUntagged } from './useUntagged'
import { safeExternalUrl } from '../../shared/url'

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

/**
 * Must stay in step with `services/iqdb_replace.SUPPORTED_SITES`. The server is
 * still the authority (`unsupported_site`), but the button has to say WHY it is
 * disabled before the owner presses it.
 */
const REPLACE_SITES = new Set(['danbooru', 'rule34', 'yande.re'])
const REPLACE_STEPS: readonly ReplaceStepName[] = ['trashed', 'downloaded', 'classified']

function serviceKey(service: string): string {
  const token = (service || '').trim().toLowerCase()
  return token === 'yandere' ? 'yande.re' : token
}

/**
 * The `post_url` an IQDB hit carries is an anchor `href` lifted from IQDB's own
 * result HTML, and the server keeps it verbatim once it is already absolute —
 * so `javascript:`/`data:` reach the browser as a clickable navigation unless
 * the scheme is checked here. Normalising ONCE, at the boundary where the
 * payload enters, means every consumer (the anchor, `postIdFor`, the replace
 * body) receives a value that is either a real http(s) URL or `''`.
 */
function normalizeMatch(match: IqdbMatch): IqdbMatch {
  return { ...match, post_url: safeExternalUrl(match.post_url ?? '') }
}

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

  /** The replace dialog: the chosen match, its per-step answer, and its error. */
  const replaceMatch = ref<IqdbMatch | null>(null) as Ref<IqdbMatch | null>
  const replacing = ref(false)
  const replaceResult = ref<ReplaceSampleResult | null>(null) as Ref<ReplaceSampleResult | null>
  const replaceError = ref('')
  const replaceNotice = ref('')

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

  const replaceStepOrder = REPLACE_STEPS

  /** The first step that did not say ok — the dialog names it instead of "failed". */
  const failedReplaceStep = computed<ReplaceStepName | null>(() => {
    const steps = replaceResult.value?.steps
    if (!steps) return null
    for (const step of REPLACE_STEPS) {
      const status = steps[step]
      if (status && status.ok === false) return step
    }
    return null
  })

  /** The hit's post number, from the field or from the post URL (same rule as the server). */
  function postIdFor(match: IqdbMatch): string {
    if (match.post_id && /^\d+$/.test(match.post_id)) return match.post_id
    const url = match.post_url || ''
    const patterns = [
      /\/posts?\/(?:show\/)?(\d+)/,
      /\/post\/(?:show\/)?(\d+)/,
      /[?&](?:id|p)=(\d+)/,
      /\/(\d{2,})(?:[/?#]|$)/,
    ]
    for (const pattern of patterns) {
      const found = url.match(pattern)
      if (found?.[1]) return found[1]
    }
    return ''
  }

  /** '' = the button is usable; otherwise the i18n reason it is not. */
  function replaceBlockedReason(match: IqdbMatch): string {
    if (!selected.value) return 'replaceNoSample'
    if (!postIdFor(match)) return 'replaceNoId'
    if (!REPLACE_SITES.has(serviceKey(match.service))) return 'replaceUnsupported'
    return ''
  }

  function canReplace(match: IqdbMatch): boolean {
    return replaceBlockedReason(match) === ''
  }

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
    replaceNotice.value = ''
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
    replaceMatch.value = null
    replaceResult.value = null
    replaceError.value = ''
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
        matches.value = Array.isArray(data.matches) ? data.matches.map(normalizeMatch) : []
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

  // ── Replace the sample with the hit's original ────────────────────────────
  //
  // Destructive on press: the sample goes to `.mv-trash/`. The confirmation
  // dialog exists for that reason, and it stays open on a partial failure so
  // the step that failed is readable instead of vanishing with the row.

  function openReplace(match: IqdbMatch): void {
    if (!canReplace(match) || replacing.value) return
    replaceMatch.value = match
    replaceResult.value = null
    replaceError.value = ''
    replaceNotice.value = ''
  }

  function closeReplace(): void {
    if (replacing.value) return
    replaceMatch.value = null
    replaceResult.value = null
    replaceError.value = ''
  }

  async function confirmReplace(): Promise<void> {
    const item = selected.value
    const match = replaceMatch.value
    if (!item || !match || replacing.value) return
    replacing.value = true
    replaceError.value = ''
    replaceResult.value = null
    try {
      const result = await replaceIqdbSample({
        sample_id: item.id,
        site: serviceKey(match.service),
        post_id: postIdFor(match),
        post_url: match.post_url,
      })
      replaceResult.value = result
      if (!result.ok) {
        // The server executed the flow; `error` names the step. Keep the
        // dialog open — closing it would hide which step stopped.
        replaceError.value = result.error || 'replace_failed'
        return
      }
      replaceNotice.value = 'replaceDone'
      // The sample is in trash, so its row must leave the picker. The gallery is
      // another SPA and will show the new file on its next load.
      samples.value = samples.value.filter((sample) => sample.id !== item.id)
      samplesTotal.value = Math.max(0, samplesTotal.value - 1)
      selectedId.value = ''
      resetResult()
      replaceMatch.value = null
      void loadSamples()
      void useUntagged().load()
    } catch (err) {
      replaceError.value = err instanceof Error ? err.message : String(err)
    } finally {
      replacing.value = false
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
    replaceMatch,
    replacing,
    replaceResult,
    replaceError,
    replaceNotice,
    replaceStepOrder,
    failedReplaceStep,
    replaceBlockedReason,
    canReplace,
    loadSamples,
    select,
    resetResult,
    lookup,
    cancelLookup,
    cancelJobById,
    togglePending,
    propose,
    saveTags,
    openReplace,
    closeReplace,
    confirmReplace,
  }
}
