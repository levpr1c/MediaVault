import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import i18n from '../i18n'
import ComicsEditorView from '../content-mgmt/views/ComicsEditorView.vue'

/* ═══════════════════════════════════════════════════════════════
 * ComicsEditorView — library PICKER (incremental add) contract.
 *
 * Phase C fixes:
 *  - C1: loadPicker must request per_page=0 (legacy fetch-all) so filters
 *    can find files beyond the first 200 (server clamps per_page to 200).
 *  - C2: matchesSource must match source folders regardless of case and
 *    wrapper dir (Downloads/Rule34, rule34, Rule34, ...).
 *  - C4: picker sort name/newest/oldest by mtime.
 *
 * The modal is <Teleport to="body"> → query document.body for its content.
 * ═══════════════════════════════════════════════════════════════ */

const comics = [
  { id: 1, title: 'Comic One', cover: 'Comics/One/001.png', created_at: '2026-01-01', source: 'local', page_count: 1 },
]

const detail = {
  id: 1,
  title: 'Comic One',
  cover: 'Comics/One/001.png',
  pages: [{ page_number: 1, path: 'Comics/One/001.png' }],
}

function okJson(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

interface GalleryFileMock {
  path: string
  name: string
  mtime?: number
}

function routeFetch(files: GalleryFileMock[]): (url: string) => Response {
  return (url: string): Response => {
    if (url.startsWith('/api/comics/list')) return okJson(comics)
    if (url.startsWith('/api/comics/get')) return okJson(detail)
    if (url.startsWith('/api/gallery')) return okJson({ files, total: files.length })
    return okJson({})
  }
}

async function mountWithModal(files: GalleryFileMock[]): Promise<{ wrapper: VueWrapper; fetchMock: ReturnType<typeof vi.fn> }> {
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) =>
    Promise.resolve(routeFetch(files)(String(input))),
  )
  vi.stubGlobal('fetch', fetchMock)
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(ComicsEditorView, {
    global: { plugins: [i18n, pinia] },
  })
  await flushPromises()

  const editBtn = wrapper.find('.cm-comic-tool')
  await editBtn.trigger('click')
  await flushPromises()
  await flushPromises()
  return { wrapper, fetchMock }
}

function galleryFetchUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  const call = fetchMock.mock.calls.find((c) => String(c[0]).startsWith('/api/gallery'))
  return call ? String(call[0]) : ''
}

function cellTitles(): string[] {
  return Array.from(document.body.querySelectorAll('.cmce-cell')).map((c) => c.getAttribute('title') ?? '')
}

function clickSource(label: string): void {
  const btn = Array.from(document.body.querySelectorAll('.cmce-source-filter button.action-btn'))
    .find((b) => b.textContent?.trim() === label) as HTMLElement | undefined
  if (!btn) throw new Error(`source button not found: ${label}`)
  btn.click()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })))
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicsEditorView — picker loadPicker (C1)', () => {
  it('requests per_page=0 (legacy fetch-all) so filters reach files beyond the 200 cap', async () => {
    const { wrapper, fetchMock } = await mountWithModal([{ path: 'Gallery/x.png', name: 'x.png' }])

    const url = galleryFetchUrl(fetchMock)
    expect(url).toContain('/api/gallery')
    expect(new URLSearchParams(url.split('?')[1]).get('per_page')).toBe('0')

    wrapper.unmount()
  })
})

describe('ComicsEditorView — picker matchesSource (C2)', () => {
  it('matches source folders regardless of case and wrapper dir', async () => {
    const files: GalleryFileMock[] = [
      { path: 'Downloads/Rule34/a.png', name: 'a.png' },
      { path: 'rule34/b.png', name: 'b.png' },
      { path: 'Rule34/c.png', name: 'c.png' },
      { path: 'Downloads/Danbooru/d.png', name: 'd.png' },
      { path: 'Downloads/nhentai/e.png', name: 'e.png' },
      { path: 'Gallery/plain.png', name: 'plain.png' },
    ]
    const { wrapper } = await mountWithModal(files)

    // R34 tab → all rule34 variants (wrapper dir, root, mixed case).
    clickSource('R34')
    await flushPromises()
    expect(cellTitles()).toEqual(['a.png', 'b.png', 'c.png'])

    // Dan tab → Downloads/Danbooru.
    clickSource('Dan')
    await flushPromises()
    expect(cellTitles()).toEqual(['d.png'])

    // NH tab → Downloads/nhentai.
    clickSource('NH')
    await flushPromises()
    expect(cellTitles()).toEqual(['e.png'])

    // All tab → everything.
    clickSource('All')
    await flushPromises()
    expect(cellTitles()).toHaveLength(6)

    wrapper.unmount()
  })
})

describe('ComicsEditorView — picker sort by mtime (C4)', () => {
  it('sorts newest/oldest by mtime client-side', async () => {
    const files: GalleryFileMock[] = [
      { path: 'Gallery/old.png', name: 'old.png', mtime: 100 },
      { path: 'Gallery/mid.png', name: 'mid.png', mtime: 200 },
      { path: 'Gallery/new.png', name: 'new.png', mtime: 300 },
    ]
    const { wrapper } = await mountWithModal(files)

    // Default sort = name.
    expect(cellTitles()).toEqual(['mid.png', 'new.png', 'old.png'])

    // Cycle to newest.
    const sortBtn = document.body.querySelector('.cmce-sort-btn') as HTMLElement
    sortBtn.click()
    await flushPromises()
    expect(cellTitles()).toEqual(['new.png', 'mid.png', 'old.png'])

    // Cycle to oldest.
    sortBtn.click()
    await flushPromises()
    expect(cellTitles()).toEqual(['old.png', 'mid.png', 'new.png'])

    wrapper.unmount()
  })

  it('does not crash when mtime is missing (malformed input)', async () => {
    const files: GalleryFileMock[] = [
      { path: 'Gallery/a.png', name: 'a.png' },
      { path: 'Gallery/b.png', name: 'b.png', mtime: 500 },
    ]
    const { wrapper } = await mountWithModal(files)

    const sortBtn = document.body.querySelector('.cmce-sort-btn') as HTMLElement
    sortBtn.click() // newest
    await flushPromises()
    sortBtn.click() // oldest
    await flushPromises()

    expect(cellTitles()).toHaveLength(2)

    wrapper.unmount()
  })
})
