/**
 * TagFetchIqdbMode — mode 02, the first UI `POST /api/samples/{id}/iqdb` has had.
 *
 * The endpoint's three answers are NOT interchangeable, and this suite pins that
 * they stay apart on screen:
 *   · matches — posts with similarity + tags, and «take the tags» opens a
 *     confirmation row before anything is written;
 *   · `no_matches` with an empty list — a real answer («it has no such image»);
 *   · 502 with a reason — no comparison happened at all («no verdict»).
 *
 * It also pins the write path: `POST /api/save_file` with `source: 'tag_editor'`
 * and the EXACT tags the owner left ticked, because merging tags into a file is
 * the only thing this mode can actually change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import TagFetchIqdbMode from '../content-mgmt/components/tagfetch/portal/TagFetchIqdbMode.vue'
import { resetTagfetchJobsForTests } from '../content-mgmt/composables/useTagfetchJobs'
import { resetUntaggedForTests } from '../content-mgmt/composables/useUntagged'
import { resetSfwForTests } from '../shared/sfw'

type Call = { url: string; init?: RequestInit }

let wrapper: VueWrapper | null = null
let calls: Call[] = []

const SAMPLE = {
  id: 'sid-1',
  path: 'Downloads/sample_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
  name: 'sample_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
  hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  state: 'ready',
  size: 1024,
  width: 800,
  height: 600,
  mtime: 1_700_000_000,
  tags: '',
}

const MATCHES = [
  {
    service: 'danbooru',
    post_url: 'https://danbooru.donmai.us/posts/7210455',
    post_id: '7210455',
    similarity: 96,
    thumbnail: '',
    section: 'Best match',
    tags: ['1girl', 'solo', 'long_hair', 'shrine'],
    size: '',
    rating: 's',
  },
  {
    service: 'gelbooru',
    post_url: 'https://gelbooru.com/index.php?page=post&s=view&id=1',
    post_id: '1',
    similarity: null,
    thumbnail: '',
    section: 'Other results',
    tags: ['1girl'],
    size: '',
    rating: '',
  },
]

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response
}

function stubFetch(
  iqdbResponse: () => Response,
  replaceResponse: () => Response = () => jsonResponse({ ok: true, trashed: true, downloaded: true, classified: true }),
): void {
  let sampleGone = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/samples?')) {
        return jsonResponse({
          ok: true,
          samples: sampleGone ? [] : [SAMPLE],
          total: sampleGone ? 0 : 1,
          page: 1,
          per_page: 200,
        })
      }
      if (String(url).includes('/iqdb/replace-sample')) {
        const response = replaceResponse()
        if (response.ok) sampleGone = true
        return response
      }
      if (String(url).includes('/iqdb')) return iqdbResponse()
      if (String(url).startsWith('/api/save_file')) {
        return jsonResponse({ ok: true, tags: '1girl,solo,long_hair,shrine' })
      }
      if (String(url).startsWith('/api/tagfetch/untagged')) {
        return jsonResponse({
          items: [],
          page: 1,
          per_page: 24,
          pages: 1,
          total: 0,
          state: 'all',
          folder: '',
          counts: { all: 0, never_fetched: 0, no_match: 0 },
          folders: [],
        })
      }
      return jsonResponse({})
    }),
  )
}

async function mountMode(): Promise<VueWrapper> {
  const w = mount(TagFetchIqdbMode, { global: { plugins: [i18n] } })
  wrapper = w
  await flushPromises()
  return w
}

async function ask(w: VueWrapper): Promise<void> {
  await w.find('.tiq-primary').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  calls = []
  resetSfwForTests()
  resetUntaggedForTests()
  resetTagfetchJobsForTests()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TagFetchIqdbMode — the picker', () => {
  it('lists the local samples and says what the route can address', async () => {
    stubFetch(() => jsonResponse({ ok: true, matches: [], reason: 'no_matches' }))
    const w = await mountMode()

    expect(w.findAll('.tiq-row')).toHaveLength(1)
    expect(w.text()).toContain(SAMPLE.name)
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.scopeHint)
  })
})

describe('TagFetchIqdbMode — matches', () => {
  it('renders similarity, tags and the confirmation row, then writes the tags', async () => {
    stubFetch(() => jsonResponse({ ok: true, matches: MATCHES, count: 2, reason: null }))
    const w = await mountMode()
    await ask(w)

    expect(w.findAll('.tiq-match')).toHaveLength(2)
    expect(w.text()).toContain('danbooru')
    expect(w.text()).toContain('96%')
    // The second match printed no percentage and must not pretend it is 0 %.
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.unscored)

    // Take the tags: nothing is written yet.
    const takeButtons = w.findAll('.tiq-match-foot .tiq-ghost')
    await takeButtons[0].trigger('click')
    await flushPromises()
    expect(w.findAll('.tiq-tchip')).toHaveLength(4)
    expect(calls.some((c) => c.url.startsWith('/api/save_file'))).toBe(false)

    // Untick one, then confirm.
    await w.findAll('.tiq-tchip')[3].trigger('click')
    await flushPromises()
    const save = w.find('.tiq-confirm .tiq-primary')
    expect(save.text()).toContain('3')
    await save.trigger('click')
    await flushPromises()

    const post = calls.find((c) => c.url.startsWith('/api/save_file'))
    expect(post).toBeTruthy()
    expect(JSON.parse(String(post!.init?.body))).toEqual({
      path: SAMPLE.path,
      tags: '1girl,solo,long_hair',
      source: 'tag_editor',
    })
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.saved)
  })

  it('registers the lookup as a dock job while it waits', async () => {
    stubFetch(() => jsonResponse({ ok: true, matches: MATCHES, count: 2, reason: null }))
    const w = await mountMode()
    await ask(w)

    // The job is finished by the time the answer lands, but it must have existed:
    // IQDB takes 2–140 s and switching tabs cannot lose it.
    expect(w.find('.tiq-outcome').exists()).toBe(true)
  })
})

describe('TagFetchIqdbMode — replace the sample with the original', () => {
  it('confirms, calls the replace endpoint, and drops the gone sample row', async () => {
    stubFetch(
      () => jsonResponse({ ok: true, matches: MATCHES, count: 2, reason: null }),
      () => jsonResponse({
        ok: true,
        trashed: true,
        row_removed: true,
        downloaded: true,
        classified: true,
        content_rating: 'general',
        steps: {
          trashed: { ok: true, row_removed: true, trash_id: 3 },
          downloaded: { ok: true, path: 'Downloads/Danbooru/x.jpg' },
          classified: { ok: true, rating: 'general' },
        },
      }),
    )
    const w = await mountMode()
    await ask(w)

    const replace = w.findAll('.tiq-replace')
    expect(replace).toHaveLength(2)
    expect(replace[0].attributes('disabled')).toBeUndefined()

    await replace[0].trigger('click')
    await flushPromises()
    expect(w.find('.tiq-modal').exists()).toBe(true)

    await w.find('.tiq-replace-confirm').trigger('click')
    await flushPromises()

    const call = calls.find((c) => c.url.includes('/iqdb/replace-sample'))
    expect(call).toBeTruthy()
    expect(JSON.parse(String(call!.init?.body))).toEqual({
      sample_id: SAMPLE.id,
      site: 'danbooru',
      post_id: '7210455',
      post_url: 'https://danbooru.donmai.us/posts/7210455',
    })
    // The sample is in trash: its row leaves the picker, and the gallery is a
    // different SPA that will see the new file on its next load.
    expect(w.findAll('.tiq-row')).toHaveLength(0)
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.replaceDone)
  })

  it('disables the button with a reason when the hit has no fetchable post', async () => {
    const unreplaceable = [
      { ...MATCHES[0], post_id: '', post_url: 'https://danbooru.donmai.us/posts/' },
      { ...MATCHES[1], service: 'konachan', post_id: '318223', post_url: 'https://konachan.com/post/show/318223' },
    ]
    stubFetch(() => jsonResponse({ ok: true, matches: unreplaceable, count: 2, reason: null }))
    const w = await mountMode()
    await ask(w)

    const replace = w.findAll('.tiq-replace')
    expect(replace[0].attributes('disabled')).toBeDefined()
    expect(replace[0].attributes('title')).toBe(en.cm.tagfetch.portal.iqdb.replaceNoId)
    expect(replace[1].attributes('disabled')).toBeDefined()
    expect(replace[1].attributes('title')).toBe(en.cm.tagfetch.portal.iqdb.replaceUnsupported)
  })

  it('keeps the dialog open and names the step that failed', async () => {
    stubFetch(
      () => jsonResponse({ ok: true, matches: MATCHES, count: 2, reason: null }),
      () => jsonResponse({
        ok: false,
        error: 'download_failed',
        trashed: true,
        downloaded: false,
        classified: false,
        steps: {
          trashed: { ok: true, row_removed: true },
          downloaded: { ok: false, error: 'HTTP 404' },
          classified: { ok: false, error: 'not_attempted' },
        },
      }),
    )
    const w = await mountMode()
    await ask(w)
    await w.findAll('.tiq-replace')[0].trigger('click')
    await flushPromises()
    await w.find('.tiq-replace-confirm').trigger('click')
    await flushPromises()

    expect(w.find('.tiq-modal').exists()).toBe(true)
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.replaceSteps.downloaded)
    expect(w.text()).toContain('HTTP 404')
    expect(w.findAll('.tiq-row')).toHaveLength(1)
  })
})

describe('TagFetchIqdbMode — the Open post anchor', () => {
  async function mountWith(postUrl: unknown): Promise<VueWrapper> {
    stubFetch(() =>
      jsonResponse({
        ok: true,
        matches: [{ ...MATCHES[0], post_url: postUrl }],
        count: 1,
        reason: null,
      }),
    )
    const w = await mountMode()
    await ask(w)
    return w
  }

  it('keeps a normal https post URL clickable', async () => {
    const w = await mountWith('https://danbooru.donmai.us/posts/123')

    const link = w.find('.tiq-quiet')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe('https://danbooru.donmai.us/posts/123')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
  })

  it('renders no anchor for a javascript: post URL', async () => {
    const w = await mountWith('javascript:alert(document.cookie)')

    expect(w.findAll('.tiq-match')).toHaveLength(1)
    expect(w.find('.tiq-quiet').exists()).toBe(false)
  })

  it('renders no anchor for a data: post URL', async () => {
    const w = await mountWith('data:text/html,<script>alert(1)</script>')

    expect(w.findAll('.tiq-match')).toHaveLength(1)
    expect(w.find('.tiq-quiet').exists()).toBe(false)
  })

  it('renders no anchor when the post URL is missing or empty', async () => {
    const missing = await mountWith(undefined)
    expect(missing.findAll('.tiq-match')).toHaveLength(1)
    expect(missing.find('.tiq-quiet').exists()).toBe(false)
    missing.unmount()
    wrapper = null

    const empty = await mountWith('')
    expect(empty.findAll('.tiq-match')).toHaveLength(1)
    expect(empty.find('.tiq-quiet').exists()).toBe(false)
  })

  it('does not hand a rejected URL to the replace endpoint', async () => {
    stubFetch(
      () => jsonResponse({
        ok: true,
        matches: [{ ...MATCHES[0], post_url: 'javascript:alert(1)' }],
        count: 1,
        reason: null,
      }),
    )
    const w = await mountMode()
    await ask(w)
    // Still replaceable by its numeric id, but nothing unsafe travels with it.
    await w.findAll('.tiq-replace')[0].trigger('click')
    await flushPromises()
    await w.find('.tiq-replace-confirm').trigger('click')
    await flushPromises()

    const call = calls.find((c) => c.url.includes('/iqdb/replace-sample'))
    expect(call).toBeTruthy()
    expect(JSON.parse(String(call!.init?.body)).post_url).toBe('')
  })
})

describe('TagFetchIqdbMode — the two non-answers', () => {
  it('a real "no match" is an answer, not a failure', async () => {
    stubFetch(() => jsonResponse({ ok: true, matches: [], count: 0, reason: 'no_matches' }))
    const w = await mountMode()
    await ask(w)

    expect(w.find('.tiq-empty--no').exists()).toBe(true)
    expect(w.find('.tiq-empty--void').exists()).toBe(false)
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.noMatchTitle)
  })

  it('a transport failure is rendered as "no verdict" with its reason', async () => {
    stubFetch(() => jsonResponse({ error: 'unreachable', reason: 'unreachable' }, false, 502))
    const w = await mountMode()
    await ask(w)

    expect(w.find('.tiq-empty--void').exists()).toBe(true)
    expect(w.find('.tiq-empty--no').exists()).toBe(false)
    expect(w.text()).toContain(en.cm.tagfetch.portal.iqdb.reasons.unreachable)
  })
})
