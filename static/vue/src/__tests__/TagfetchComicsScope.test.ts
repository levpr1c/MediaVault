/**
 * Comic pages must be out of the FILES list, and out of TAGFETCH's queue too.
 *
 * THE BUG THESE TESTS PIN. 1251 rows in the live corpus are pages inside a comic
 * archive, and the files table cannot tell them apart: 1200 of them sit under
 * `Downloads/HentaiChan/…` with `source_site` NULL, and the rest are joyreactor
 * archives. Only the `comic_pages` table knows, so the scope has to be a SERVER
 * parameter:
 *
 *   GET  /api/gallery?...&comics_scope=exclude   (always — the Files tab)
 *   GET  /api/tagfetch/untagged?...&include_comics=false   (the default scope)
 *   POST /api/tagfetch/retry  { paths | state+folder, include_comics: <scope> }
 *
 * What is worth pinning:
 *   · the Files tab asks for `comics_scope=exclude` on EVERY request, including
 *     the ones a toolbar switch triggers — the untagged-only filter narrows the
 *     same set and must not be able to widen it back;
 *   · tagfetch's queue defaults to OUT (owner's rule, 2026-11-25), but the scope
 *     is not a constant of the query any more (2026-11-28): the strip states it
 *     and can widen it, and BOTH the listing and every retry body shape follow
 *     the flag that was asked for, so a run cannot enqueue a page the list never
 *     shows;
 *   · the headline counts are the response's `counts`. The stub answers 0 for
 *     the default scope while the page still carries 2 rows — that gap is the
 *     proof that nothing is recounted locally.
 *
 * happy-dom has no layout: nothing here proves geometry or paint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, type Router } from 'vue-router'

import i18n from '../i18n'
import TagManagerView from '../content-mgmt/views/TagManagerView.vue'
import UntaggedSection from '../content-mgmt/components/tagfetch/UntaggedSection.vue'
import { createContentMgmtRouter } from '../content-mgmt/router'
import { resetSfwForTests } from '../shared/sfw'
import { resetUntaggedForTests, useUntagged } from '../content-mgmt/composables/useUntagged'

type Call = { url: string; init?: RequestInit }

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

/** localStorage is not dependable in this environment — same in-memory stub as TagManagerPageSize. */
function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size },
  } as unknown as Storage
}

function param(url: string, name: string): string {
  return new URL(url, 'http://localhost').searchParams.get(name) ?? ''
}

let wrapper: VueWrapper | null = null
let router: Router | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  vi.stubGlobal('localStorage', makeMemoryStorage())
  resetSfwForTests()
  resetUntaggedForTests()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  router = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. THE FILES TAB — comic pages never reach the grid, whatever the toolbar does
 * ═══════════════════════════════════════════════════════════════════════════ */

const galleryCalls: string[] = []

function galleryFile(i: number) {
  return {
    path: `/media/file_${String(i).padStart(3, '0')}.jpg`,
    name: `file_${String(i).padStart(3, '0')}.jpg`,
    tags: '',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1_700_000_000 + i,
    fetched: false,
  }
}

/** Real MasonryWall cannot settle in happy-dom; layout is not what this suite tests. */
const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

function installTagsPageFetch(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/gallery')) {
      galleryCalls.push(url)
      // The server answers the FILTERED set; total/pages describe it. The
      // untagged probe (the badge) asks at per_page=1 and gets the size of the
      // set the «Без тегов» switch would show.
      const untagged = param(url, 'untagged') === 'true'
      return untagged
        ? jsonResponse({ files: [], total: 325, page: 1, per_page: 1, pages: 325 })
        : jsonResponse({ files: [galleryFile(0), galleryFile(1)], total: 2746, page: 1, per_page: 30, pages: 92 })
    }
    if (url.startsWith('/api/categories')) return jsonResponse({ categories: [], members: {} })
    if (url.startsWith('/api/popular_tags')) return jsonResponse({ tags: [] })
    throw new Error(`unexpected fetch in test: ${url}`)
  }))
}

async function mountTagsPage(): Promise<VueWrapper> {
  router = createContentMgmtRouter(createMemoryHistory())
  await router.push('/tags')
  await router.isReady()
  const w = mount(TagManagerView, {
    global: { plugins: [i18n, router], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
  await flushPromises()
  return w
}

describe('Files tab — comic pages are excluded server-side', () => {
  it('asks for comics_scope=exclude on the first request', async () => {
    galleryCalls.length = 0
    installTagsPageFetch()
    wrapper = await mountTagsPage()

    expect(galleryCalls.length).toBeGreaterThan(0)
    expect(param(galleryCalls[0]!, 'comics_scope')).toBe('exclude')
  })

  it('keeps excluding them when the untagged-only switch re-queries', async () => {
    galleryCalls.length = 0
    installTagsPageFetch()
    const w = await mountTagsPage()
    const before = galleryCalls.length

    await w.find('.tm-toggle-box').setValue(true)
    await flushPromises()

    expect(galleryCalls.length).toBeGreaterThan(before)
    const last = galleryCalls[galleryCalls.length - 1]!
    expect(param(last, 'untagged')).toBe('true')
    // Narrowing the set must never widen the scope back to archive pages.
    expect(param(last, 'comics_scope')).toBe('exclude')
  })

  it('shows the response counter and paginator, not a count of the page', async () => {
    galleryCalls.length = 0
    installTagsPageFetch()
    const w = await mountTagsPage()

    // 2 cards on the page, 2746 in the filtered set, 92 pages of them.
    expect(w.findAll('.tm-card')).toHaveLength(2)
    expect(w.text()).toContain('2746')
    expect(w.findAll('.tm-page-btn').some(b => b.text().trim() === '92')).toBe(true)
  })

  it('sizes the «Без тегов» badge from the scoped set, not the unfiltered walk', async () => {
    galleryCalls.length = 0
    installTagsPageFetch()
    const w = await mountTagsPage()

    // 325 — what the switch returns — not the 2064 that
    // /api/content-mgmt/files-without-tags reported with comic pages included.
    expect(w.find('.tm-toggle .tm-count').text()).toBe('325')

    const probe = galleryCalls.find(u => param(u, 'untagged') === 'true')
    expect(probe).toBeDefined()
    expect(param(probe!, 'comics_scope')).toBe('exclude')
    expect(param(probe!, 'per_page')).toBe('1')
  })
})

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. TAGFETCH — comic pages are OUT of the auto-tag queue, with no switch
 * ═══════════════════════════════════════════════════════════════════════════ */

const NEVER_PATH = 'Downloads/HentaiChan/ch1/001.png'

function listing(includeComics: boolean): Record<string, unknown> {
  return {
    items: [
      {
        path: NEVER_PATH,
        name: '001.png',
        type: 'image',
        width: 100,
        height: 140,
        mtime: 1_700_000_000,
        tags: '',
        state: 'never_fetched',
        found_at: null,
        folder: 'Downloads',
      },
      {
        path: 'Gallery/plain.png',
        name: 'plain.png',
        type: 'image',
        width: 100,
        height: 140,
        mtime: 1_700_000_100,
        tags: 'photo',
        state: 'no_match',
        found_at: 1_690_000_000,
        folder: 'Gallery',
      },
    ],
    page: 1,
    per_page: 24,
    pages: 1,
    total: 2,
    state: 'all',
    folder: '',
    // The scope that was asked for decides the numbers. The queue can now only
    // ask for one scope, so the comic-page numbers must never arrive.
    counts: includeComics
      ? { all: 1251, never_fetched: 1200, no_match: 51 }
      : { all: 0, never_fetched: 0, no_match: 0 },
    folders: [{ folder: 'Downloads', count: 1, never_fetched: 1, no_match: 0 }],
  }
}

function installUntaggedFetch(): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url.startsWith('/api/tagfetch/untagged')) {
      return jsonResponse(listing(param(url, 'include_comics') === 'true'))
    }
    if (url === '/api/tagfetch/retry') return jsonResponse({ ok: true, task_id: 'job-1', total: 2 })
    if (url === '/api/tagfetch/retry/status') return jsonResponse({ active: null, jobs: [] })
    throw new Error(`unexpected fetch in test: ${url}`)
  }))
  return calls
}

async function mountSection(): Promise<VueWrapper> {
  const w = mount(UntaggedSection, { global: { plugins: [i18n] } })
  wrapper = w
  await flushPromises()
  return w
}

function lastUntagged(calls: Call[]): string {
  const urls = calls.filter(c => c.url.startsWith('/api/tagfetch/untagged')).map(c => c.url)
  expect(urls.length, 'expected at least one untagged request').toBeGreaterThan(0)
  return urls[urls.length - 1]!
}

function headline(w: VueWrapper): number {
  return Number(w.findAll('.tu-state-n')[0]!.text())
}

describe('UntaggedSection — comic pages are out by default, and the scope is on the wire', () => {
  it('asks for include_comics=false when the scope was never widened', async () => {
    const calls = installUntaggedFetch()
    const w = await mountSection()

    // The owner's default: «тут не должны быть страницы комиксов». The switch
    // that widens it lives on the landing's strip, not in this list.
    expect(param(lastUntagged(calls), 'include_comics')).toBe('false')
    // The comic-page scope would have said 1251; the asked-for one says 0.
    expect(headline(w)).toBe(0)
  })

  it('follows the widened scope in the request AND in the numbers', async () => {
    const calls = installUntaggedFetch()
    const w = await mountSection()
    expect(headline(w)).toBe(0)

    useUntagged().setIncludeComics(true)
    await flushPromises()

    expect(param(lastUntagged(calls), 'include_comics')).toBe('true')
    // The server's counts for THAT scope, not a local recount: 1251 comic pages.
    expect(headline(w)).toBe(1251)
  })

  it('prints the response`s counts with the same rows in the page', async () => {
    installUntaggedFetch()
    const w = await mountSection()

    // Two rows on the page in every scope: the numbers came from the server,
    // not from counting what happens to be rendered.
    expect(w.findAll('.tu-row')).toHaveLength(2)
    expect(w.findAll('.tu-state-n')[1]!.text()).toBe('0')
    expect(w.findAll('.tu-state-n')[2]!.text()).toBe('0')
  })

  it('carries the CURRENT scope on the retry-all body — both directions', async () => {
    const calls = installUntaggedFetch()
    const w = await mountSection()

    calls.length = 0
    await w.find('[data-testid="tu-retry-all"]').trigger('click')
    await flushPromises()
    let post = calls.find(c => c.url === '/api/tagfetch/retry')
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      state: 'all',
      folder: '',
      include_comics: false,
    })

    // Widen the scope, and the derived body must widen with it: a retry cannot
    // target a narrower set than the list it was launched from.
    calls.length = 0
    useUntagged().setIncludeComics(true)
    await flushPromises()
    await w.find('[data-testid="tu-retry-all"]').trigger('click')
    await flushPromises()
    post = calls.find(c => c.url === '/api/tagfetch/retry')
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      state: 'all',
      folder: '',
      include_comics: true,
    })
  })

  it('carries include_comics:false on a per-row retry body too', async () => {
    const calls = installUntaggedFetch()
    const w = await mountSection()

    calls.length = 0
    await w.findAll('.tu-retry-one')[0]!.trigger('click')
    await flushPromises()

    const post = calls.find(c => c.url === '/api/tagfetch/retry')
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      paths: [NEVER_PATH],
      include_comics: false,
    })
  })
})
