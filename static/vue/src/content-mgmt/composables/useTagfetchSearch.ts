/**
 * useTagfetchSearch — mode 01 «Найти по тегам на сайтах».
 *
 * This is the content search that already exists (`GET /api/content-mgmt/search`
 * + `POST .../download-async` + `GET .../task/{id}`), moved under the tagfetch
 * frame. The source list is the client half of `src/sources/registry.py`: six
 * GALLERY sources whose per-post download the single-file endpoint really
 * handles (`r34`/`dan`/`yandere`/`realbooru`/`gelbooru`/`e621`).
 *
 * WHAT IS DELIBERATELY NOT HERE, because it is not a card with one «скачать»:
 * JoyReactor posts (a post is N files: `download-joyreactor`), nHentai and
 * HentaiChan books (`download-manga-async` + the reader), E-Hentai (metadata
 * only). Those four stay on `/mediavault/search`, and the mode says so on screen
 * instead of shipping a pill that answers with an empty wall.
 *
 * The wire keys are NOT the ids: the request speaks `sites=` tokens (`r34`,
 * `dan`, `yandere`…), the answer is bucketed by SITE name (`rule34`,
 * `danbooru`, `joyreactor`…), and the download endpoint wants the SHORT token
 * again. All three mappings are frozen server-side in
 * `services/content_search_search.py` and `hooks/useSearch.ts`; one table here
 * carries all three so a card can never send a bucket where a token belongs.
 *
 * `total` is the SUM of the sites' own totals, which is what the endpoint
 * reports — it is not "how many posts exist with this tag", and the readout says
 * «у сайтов всего» rather than pretending otherwise.
 */
import { computed, ref } from 'vue'
import type { Ref } from 'vue'
import { proxiedCdnUrl } from '../../shared/cdnProxy'
import { addJob, patchJob, finishJob } from './useTagfetchJobs'

export interface SearchSource {
  /** `sites=` token. */
  token: string
  /** `results` bucket key the answer arrives under. */
  bucket: string
  /** `source` field of the download body. */
  downloadToken: string
  label: string
}

/** The six single-post sources this mode can actually finish from a card. */
export const SEARCH_SOURCES: readonly SearchSource[] = Object.freeze([
  { token: 'r34', bucket: 'rule34', downloadToken: 'r34', label: 'Rule34' },
  { token: 'dan', bucket: 'danbooru', downloadToken: 'dan', label: 'Danbooru' },
  { token: 'yandere', bucket: 'yandere', downloadToken: 'yandere', label: 'Yande.re' },
  { token: 'realbooru', bucket: 'realbooru', downloadToken: 'realbooru', label: 'Realbooru' },
  { token: 'gelbooru', bucket: 'gelbooru', downloadToken: 'gelbooru', label: 'Gelbooru' },
  { token: 'e621', bucket: 'e621', downloadToken: 'e621', label: 'E621' },
])

export interface SearchHit {
  key: string
  source: SearchSource
  id: string
  tags: string[]
  previewUrl: string
  pageUrl: string
  fileUrl: string
  width: number
  height: number
  postDate: string
}

interface RawHit {
  id?: string | number
  tags?: string[]
  preview_url?: string
  sample_url?: string
  file_url?: string
  thumbnail?: string
  width?: number
  height?: number
  created_at?: string | number
  post_url?: string
}

interface Bucket {
  results?: RawHit[]
  total?: number
  error?: string
}

interface SearchPayload {
  results?: Record<string, Bucket>
  total?: number
  error?: string
}

const PER_PAGE_HINT = 100
const POLL_MS = 2000

/** Site page URL built from the post id — the endpoint reports no `post_url`. */
function pageUrlFor(source: SearchSource, id: string): string {
  switch (source.downloadToken) {
    case 'r34':
      return `https://rule34.xxx/index.php?page=post&s=view&id=${id}`
    case 'dan':
      return `https://danbooru.donmai.us/posts/${id}`
    case 'yandere':
      return `https://yande.re/post/show/${id}`
    case 'realbooru':
      return `https://realbooru.com/index.php?page=post&s=view&id=${id}`
    case 'gelbooru':
      return `https://gelbooru.com/index.php?page=post&s=view&id=${id}`
    case 'e621':
      return `https://e621.net/posts/${id}`
    default:
      return ''
  }
}

/** Preview chain mirrors `ContentSearchCard.getPreviewUrl` for image posts. */
function previewFor(hit: RawHit): string {
  const raw = hit.preview_url || hit.sample_url || hit.thumbnail || hit.file_url || ''
  return proxiedCdnUrl(raw)
}

export function useTagfetchSearch() {
  const enabled = ref<Record<string, boolean>>(
    Object.fromEntries(SEARCH_SOURCES.map((s) => [s.bucket, true])),
  ) as Ref<Record<string, boolean>>
  /** Tag chips, joined with a space — the endpoint's AND semantics. */
  const tags = ref<string[]>([])
  const draft = ref('')
  const aiFilter = ref(false)
  const page = ref(1)
  const loading = ref(false)
  /** Wire/transport failure, shown verbatim. */
  const error = ref('')
  /** Local refusal the component owns the wording of: 'empty' | 'no-sources'. */
  const errorKey = ref('')
  const buckets = ref<Record<string, Bucket>>({})
  const searched = ref(false)
  const downloadState = ref<Record<string, string>>({})

  const selectedSources = computed<SearchSource[]>(() =>
    SEARCH_SOURCES.filter((s) => enabled.value[s.bucket]),
  )

  const query = computed(() => tags.value.join(' '))

  /**
   * One flat list, interleaved round-robin: grouped output would put the first
   * source's whole page above everything else, and the mockup's wall is mixed.
   * Order inside a source is the site's own relevance order, untouched.
   */
  const hits = computed<SearchHit[]>(() => {
    const perSource = selectedSources.value.map((source) => {
      const rows = buckets.value[source.bucket]?.results ?? []
      return rows.map<SearchHit>((raw, index) => {
        const id = String(raw.id ?? '')
        return {
          key: `${source.bucket}:${id || index}`,
          source,
          id,
          tags: Array.isArray(raw.tags) ? raw.tags : [],
          previewUrl: previewFor(raw),
          pageUrl: pageUrlFor(source, id),
          fileUrl: raw.file_url || '',
          width: raw.width ?? 0,
          height: raw.height ?? 0,
          postDate: raw.created_at === undefined ? '' : String(raw.created_at),
        }
      })
    })
    const flat: SearchHit[] = []
    const longest = perSource.reduce((n, rows) => Math.max(n, rows.length), 0)
    for (let i = 0; i < longest; i += 1) {
      for (const rows of perSource) {
        const hit = rows[i]
        if (hit) flat.push(hit)
      }
    }
    return flat
  })

  /** Per-source counts + the reason a source contributed nothing. */
  const sourceState = computed(() =>
    selectedSources.value.map((source) => {
      const bucket = buckets.value[source.bucket]
      return {
        source,
        count: bucket?.results?.length ?? 0,
        total: bucket?.total ?? 0,
        error: bucket?.error ?? '',
      }
    }),
  )

  const shownTotal = computed(() => hits.value.length)
  const sitesTotal = computed(() => sourceState.value.reduce((n, s) => n + s.total, 0))

  function toggleSource(bucket: string): void {
    enabled.value = { ...enabled.value, [bucket]: !enabled.value[bucket] }
  }

  function allSelected(): boolean {
    return SEARCH_SOURCES.every((s) => enabled.value[s.bucket])
  }

  function toggleAll(): void {
    const next = !allSelected()
    enabled.value = Object.fromEntries(SEARCH_SOURCES.map((s) => [s.bucket, next]))
  }

  function addTag(raw: string): void {
    const value = raw.trim().replace(/\s+/g, '_')
    if (!value) return
    if (!tags.value.includes(value)) tags.value = [...tags.value, value]
    draft.value = ''
  }

  function removeTag(tag: string): void {
    tags.value = tags.value.filter((t) => t !== tag)
  }

  /** Drop a chip from the draft on Enter / comma / space, like the old field. */
  function onDraftKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
      event.preventDefault()
      addTag(draft.value)
    } else if (event.key === 'Backspace' && draft.value === '' && tags.value.length > 0) {
      tags.value = tags.value.slice(0, -1)
    }
  }

  async function search(nextPage = 1): Promise<void> {
    errorKey.value = ''
    if (query.value === '') {
      errorKey.value = 'empty'
      return
    }
    if (selectedSources.value.length === 0) {
      errorKey.value = 'no-sources'
      return
    }
    loading.value = true
    error.value = ''
    page.value = nextPage
    buckets.value = {}
    const params = new URLSearchParams({
      q: query.value,
      page: String(nextPage),
      sites: selectedSources.value.map((s) => s.token).join(','),
      filter_ai: aiFilter.value ? '1' : '0',
    })
    try {
      const resp = await fetch(`/api/content-mgmt/search?${params.toString()}`)
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as SearchPayload
      buckets.value = data.results ?? {}
      if (data.error) error.value = data.error
      searched.value = true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  /**
   * Download one post into the library and follow it in the dock. The task
   * endpoint reports `progress`/`total` only once the transfer is under way, so
   * the bar is indeterminate until then rather than a fake 0%.
   */
  async function download(hit: SearchHit): Promise<void> {
    if (!hit.fileUrl) {
      downloadState.value = { ...downloadState.value, [hit.key]: 'nourl' }
      return
    }
    downloadState.value = { ...downloadState.value, [hit.key]: 'pending' }
    try {
      const resp = await fetch('/api/content-mgmt/search/download-async', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: hit.fileUrl,
          source: hit.source.downloadToken,
          tags: hit.tags.join(','),
          tags_by_category: {},
          post_id: hit.id,
          post_date: hit.postDate || undefined,
        }),
      })
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as { task_id?: string }
      const taskId = data.task_id || ''
      if (!taskId) throw new Error('no task id')
      walkDownloadTask(taskId, hit)
    } catch (err) {
      downloadState.value = { ...downloadState.value, [hit.key]: 'failed' }
      error.value = err instanceof Error ? err.message : String(err)
    }
  }

  function walkDownloadTask(taskId: string, hit: SearchHit): void {
    const title = `${hit.source.label} · ${hit.id}`
    const jobId = addJob({
      mode: '01',
      kind: 'download',
      title,
      log: '',
      done: 0,
      total: 0,
      percent: null,
      status: 'running',
      // No cancel route exists for a download task — the × dismisses the entry.
      cancellable: false,
    })
    const tick = async (): Promise<void> => {
      try {
        const resp = await fetch(`/api/content-mgmt/search/task/${taskId}`)
        if (resp.ok) {
          const status = (await resp.json()) as {
            status?: string
            progress?: number
            total?: number
            message?: string
            result?: { count?: number }
          }
          const total = status.total ?? 0
          const done = status.progress ?? 0
          patchJob(jobId, {
            done,
            total,
            percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null,
            log: total > 0 ? `${done}/${total}` : '',
          })
          if (status.status === 'completed') {
            finishJob(jobId, 'done', `${status.result?.count ?? 1}`)
            downloadState.value = { ...downloadState.value, [hit.key]: 'done' }
            return
          }
          if (status.status === 'failed') {
            finishJob(jobId, 'failed', status.message || 'failed')
            downloadState.value = { ...downloadState.value, [hit.key]: 'failed' }
            return
          }
        }
      } catch {
        // A poll that fails is not a failed download; the next tick retries.
      }
      window.setTimeout(() => void tick(), POLL_MS)
    }
    void tick()
  }

  return {
    sources: SEARCH_SOURCES,
    perPageHint: PER_PAGE_HINT,
    enabled,
    tags,
    draft,
    query,
    aiFilter,
    page,
    loading,
    error,
    errorKey,
    hits,
    sourceState,
    shownTotal,
    sitesTotal,
    searched,
    downloadState,
    selectedSources,
    toggleSource,
    toggleAll,
    allSelected,
    addTag,
    removeTag,
    onDraftKeydown,
    search,
    download,
  }
}
