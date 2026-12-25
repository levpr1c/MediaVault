/**
 * GUARD — the upload dialog (2026-12-08).
 *
 * ── WHAT THIS SUITE CAN AND CANNOT SEE ───────────────────────────────────────
 * happy-dom has no layout engine and resolves no CSS, so NOTHING here asserts what
 * a browser paints. What it asserts is the SOURCE and the WIRING: that the dialog
 * exists with the two panes the owner asked for, that picking a file only STAGES
 * it locally (no upload until the explicit «Добавить» button), that the add posts
 * exactly once and is disabled afterwards, that the tag hand-off posts to the
 * endpoint the backend exposes, and that the stylesheet still obeys the gallery's
 * own house rules (the 44px phone floor, the spacing ladder, the one focus ring,
 * no width sniffing).
 *
 * ── WHY THE FETCH DOUBLE, AND WHAT IT PROVES ─────────────────────────────────
 * The upload is EXPLICIT now: the owner saw seven untagged files land just from
 * choosing them, so staging must never hit the network and closing without
 * pressing Add must leave the library untouched. The double answers by URL, so
 * the add and copy steps can be asserted separately — copy must hit
 * `/api/admin/upload/tags`, not `/api/save_file`, because the latter is `admin`
 * only while tag editing is the `tag` permission.
 */

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* The remote search is replaced, not exercised: this suite is about the MODAL's
 * wiring, and `useSearch` has its own suites. The double is a module singleton so
 * a test can seed `pageItems` and the component sees it — the same object every
 * call, exactly like the real hook's block cache. */
vi.mock('../mediavault/hooks/useSearch', () => {
  const state = {
    query: ref(''),
    pageItems: ref<unknown[]>([]),
    loading: ref(false),
    error: ref<string | null>(null),
    currentPage: ref(1),
    totalPages: ref(1),
    search: vi.fn(() => undefined),
    goToPage: vi.fn(() => undefined),
    setSelectedSites: vi.fn(() => undefined),
    setPageSize: vi.fn(() => undefined),
  }
  return { useSearch: () => state }
})

import { useSearch } from '../mediavault/hooks/useSearch'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import type { GalleryFile } from '../mediavault/views/gallery/core/types'
import UploadModal from '../mediavault/views/gallery/ui/UploadModal.vue'

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')

/** The shape `POST /api/admin/upload` returns (`LibraryUploadResult`). */
const UPLOADED = {
  path: 'gallery/2026/12/pic.png',
  name: 'pic.png',
  type: 'image',
  size: 2048,
  width: 640,
  height: 480,
}

let wrapper: VueWrapper | null = null
let fetchSpy: ReturnType<typeof vi.fn>
const originalFetch = globalThis.fetch
const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL
const originalFileReader = globalThis.FileReader

/** Deterministic `FileReader` double: images become a `data:` URL synchronously. */
class MockFileReader {
  result: string | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readAsDataURL(): void {
    this.result = 'data:image/png;base64,eA=='
    this.onload?.()
  }
}

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 400,
    json: async () => body,
  } as unknown as Response
}

function mountModal(open = true): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(UploadModal, {
    props: { open },
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  return wrapper
}

type SearchState = {
  query: { value: string }
  pageItems: { value: unknown[] }
  loading: { value: boolean }
  error: { value: string | null }
  currentPage: { value: number }
  totalPages: { value: number }
  search: ReturnType<typeof vi.fn>
  goToPage: ReturnType<typeof vi.fn>
  setSelectedSites: ReturnType<typeof vi.fn>
  setPageSize: ReturnType<typeof vi.fn>
}

function searchApi(): SearchState {
  return useSearch() as unknown as SearchState
}

/** The shell payload `shared/perms` reads — admin owns `download`. */
function seedShell(role = 'admin', permissions = '{}'): void {
  document.body.innerHTML = `<div id="app" data-role="${role}" data-permissions='${permissions}'></div>`
}

beforeEach(() => {
  seedShell()
  const s = searchApi()
  s.query.value = ''
  s.pageItems.value = []
  s.loading.value = false
  s.error.value = null
  s.currentPage.value = 1
  s.totalPages.value = 1
  s.search.mockClear()
  s.goToPage.mockClear()
  s.setSelectedSites.mockClear()
  s.setPageSize.mockClear()
  fetchSpy = vi.fn(async (url: string) => {
    if (String(url).includes('/api/admin/upload/tags')) return jsonResponse({ ok: true })
    if (String(url).includes('/api/admin/upload')) return jsonResponse(UPLOADED)
    return jsonResponse({})
  })
  globalThis.fetch = fetchSpy as unknown as typeof fetch
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
  globalThis.FileReader = MockFileReader as unknown as typeof FileReader
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  globalThis.fetch = originalFetch
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
  globalThis.FileReader = originalFileReader
  document.body.innerHTML = ''
})

describe('upload dialog · structure', () => {
  it('mounts a dialog with both panes and no second header landmark', () => {
    const view = mountModal()
    expect(view.find('dialog.up').exists()).toBe(true)
    expect(view.find('.up__left').exists()).toBe(true)
    expect(view.find('.up__right').exists()).toBe(true)
    // The gallery's chrome contract: no `<header>` anywhere in its tree. The
    // dialog's head is a flex div for exactly this reason.
    expect(view.find('header').exists()).toBe(false)
  })

  it('offers a media-only picker, because the server whitelist is media-only', () => {
    const view = mountModal()
    const accept = view.find('input[type="file"]').attributes('accept') ?? ''
    expect(accept).toContain('image/')
    expect(accept).toContain('video/')
  })

  it('gates the picker on the `download` permission the endpoint enforces', () => {
    document.body.innerHTML = `<div id="app" data-role="user" data-permissions='{"download":false}'></div>`
    const view = mountModal()
    expect(view.find('input[type="file"]').attributes('disabled')).toBeDefined()
  })

  it('opens the tag hand-off disabled until a source row is chosen', () => {
    const view = mountModal()
    // No file, no row: the button exists only once a row is picked.
    expect(view.find('[data-testid="upload-copy-tags"]').exists()).toBe(false)
  })
})

describe('upload dialog · wiring', () => {
  async function pickFile(view: VueWrapper): Promise<void> {
    const input = view.find('input[type="file"]')
    const file = new File(['x'], 'pic.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
  }

  function uploadCalls(): string[] {
    return fetchSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes('/api/admin/upload'))
  }

  it('stages the chosen file locally without uploading it', async () => {
    const view = mountModal()
    await pickFile(view)

    expect(uploadCalls()).toEqual([])
    expect(view.find('.up__status').attributes('data-phase')).toBe('staged')
    expect(view.find('.up__status').text()).not.toBe('')
    expect(view.text()).toContain('pic.png')
    // The preview uses the FileReader data URL, not a blob URL, and alt is empty
    // so a broken image never paints the filename as black-box alt text.
    const img = view.find('[data-testid="upload-preview"] img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('data:image/png;base64,eA==')
    expect(img.attributes('alt')).toBe('')
    // The explicit Add button is what commits the upload.
    const add = view.find('[data-testid="upload-add"]')
    expect(add.exists()).toBe(true)
    expect(add.attributes('disabled')).toBeUndefined()
  })

  it('uploads once only when «Добавить» is pressed, then disables the button', async () => {
    const view = mountModal()
    await pickFile(view)
    expect(uploadCalls()).toEqual([])

    await view.find('[data-testid="upload-add"]').trigger('click')
    await flushPromises()

    expect(uploadCalls()).toEqual(['/api/admin/upload'])
    expect(view.find('.up__status').attributes('data-phase')).toBe('done')
    expect(view.text()).toContain('pic.png')
    expect(view.find('[data-testid="upload-add"]').attributes('disabled')).toBeDefined()

    // A second press cannot upload again.
    await view.find('[data-testid="upload-add"]').trigger('click')
    await flushPromises()
    expect(uploadCalls()).toEqual(['/api/admin/upload'])
  })

  it('closing/resetting without pressing Add never uploads', async () => {
    const view = mountModal()
    await pickFile(view)
    expect(uploadCalls()).toEqual([])

    await view.setProps({ open: false })
    await flushPromises()
    await view.setProps({ open: true })
    await flushPromises()

    expect(uploadCalls()).toEqual([])
    expect(view.find('[data-testid="upload-add"]').exists()).toBe(false)
    expect(view.find('.up__status').exists()).toBe(false)
  })

  it('revokes the video object URL on replace and keeps an image data URL', async () => {
    const view = mountModal()
    const input = view.find('input[type="file"]')
    const video = new File(['v'], 'clip.mp4', { type: 'video/mp4' })
    Object.defineProperty(input.element, 'files', { value: [video], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(URL.createObjectURL).toHaveBeenCalledWith(video)
    expect(view.find('[data-testid="upload-preview"] video').attributes('src')).toBe('blob:preview')
    expect(uploadCalls()).toEqual([])

    await view.setProps({ open: false })
    await flushPromises()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
  })

  it('shows a framed icon + filename fallback when the preview image fails', async () => {
    const view = mountModal()
    await pickFile(view)
    const img = view.find('[data-testid="upload-preview"] img')
    await img.trigger('error')
    await flushPromises()

    expect(view.find('[data-testid="upload-preview"] img').exists()).toBe(false)
    const fallback = view.find('.up__preview-fallback')
    expect(fallback.exists()).toBe(true)
    expect(fallback.text()).toContain('pic.png')
    expect(view.find('[data-testid="upload-preview"]').attributes('disabled')).toBeDefined()
  })

  it('posts the copied tags to /api/admin/upload/tags, never /api/save_file', async () => {
    const view = mountModal()
    await pickFile(view)
    await view.find('[data-testid="upload-add"]').trigger('click')
    await flushPromises()

    // The modal renders whatever the search hook holds; a picked row is what
    // unlocks the hand-off. Seed the singleton the component reads.
    const s = useSearch() as unknown as { pageItems: { value: unknown[] } }
    s.pageItems.value = [{ id: 1, _source: 'r34', tags: ['alpha', 'beta'] }]
    await view.vm.$nextTick()
    const rowButton = view.find('.up__result')
    expect(rowButton.exists()).toBe(true)
    await rowButton.trigger('click')

    const button = view.find('[data-testid="upload-copy-tags"]')
    expect(button.exists()).toBe(true)
    expect(button.attributes('disabled')).toBeUndefined()

    await button.trigger('click')
    await flushPromises()

    const urls = fetchSpy.mock.calls.map((c) => String(c[0]))
    expect(urls).toContain('/api/admin/upload/tags')
    expect(urls).not.toContain('/api/save_file')
    const tagsCall = fetchSpy.mock.calls.find((c) =>
      String(c[0]).includes('/api/admin/upload/tags'),
    )
    const body = JSON.parse(String((tagsCall?.[1] as RequestInit | undefined)?.body))
    expect(body.path).toBe(UPLOADED.path)
    expect(body.tags).toBe('alpha,beta')
  })

  it('opens the preview in a nested top-layer dialog above the upload modal', async () => {
    const view = mountModal()
    await pickFile(view)

    await view.find('[data-testid="upload-preview"]').trigger('click')
    await flushPromises()

    const viewer = view.find('[data-testid="upload-viewer"]')
    expect(viewer.exists()).toBe(true)
    expect(viewer.element.tagName).toBe('DIALOG')
    expect(viewer.attributes('open')).toBeDefined()
    expect(viewer.find('img').attributes('src')).toBe('data:image/png;base64,eA==')
    expect(viewer.find('img').attributes('alt')).toBe('')

    await view.find('[data-testid="upload-viewer-close"]').trigger('click')
    await flushPromises()
    expect(viewer.attributes('open')).toBeUndefined()
  })

  it('renders the AI filter as a real checkbox toggle switch and passes it to useSearch', async () => {
    const view = mountModal()
    const toggle = view.find('[data-testid="upload-ai-filter"]')
    expect(toggle.exists()).toBe(true)
    expect((toggle.element as HTMLInputElement).type).toBe('checkbox')
    expect(view.find('.up__ai-track').exists()).toBe(true)
    expect(view.find('.up__ai-thumb').exists()).toBe(true)
    // Existing key `cm.tagfetch.portal.search.aiFilter` (EN fallback in tests).
    expect(view.find('.up__ai').text()).toContain('No AI-generated')

    const input = view.find('[data-testid="upload-search-input"]')
    await input.setValue('alpha')
    await toggle.setValue(true)
    await flushPromises()

    expect(searchApi().search).toHaveBeenLastCalledWith('alpha', true)
  })

  it('suggests local-library tags while typing and fills/runs the query on pick', async () => {
    const view = mountModal()
    const store = useGalleryStore()
    const item = (name: string, tags: string): GalleryFile => ({
      path: name,
      name,
      tags,
      type: 'image',
      width: 1,
      height: 1,
      mtime: 0,
      source_site: null,
      fetched: true,
      rating: null,
    })
    store.$patch({ items: [item('a.png', 'alpha,beta'), item('b.png', 'alps')] })
    await view.vm.$nextTick()

    const input = view.find('[data-testid="upload-search-input"]')
    await input.setValue('al')
    await view.vm.$nextTick()

    const choices = view.findAll('[data-testid="upload-suggestion"]')
    expect(choices.length).toBeGreaterThan(0)
    expect(choices[0]!.text()).toContain('alpha')

    await choices[0]!.trigger('click')
    await flushPromises()
    expect((input.element as HTMLInputElement).value).toBe('alpha')
    expect(searchApi().search).toHaveBeenLastCalledWith('alpha', false)
    expect(view.find('[data-testid="upload-suggestion"]').exists()).toBe(false)
  })

  it('pages results through useSearch currentPage/totalPages/goToPage', async () => {
    const s = searchApi()
    s.query.value = 'alpha'
    s.pageItems.value = [{ id: 1, _source: 'r34', tags: ['alpha'] }]
    s.totalPages.value = 5
    s.currentPage.value = 2
    const view = mountModal()
    await view.vm.$nextTick()

    expect(view.find('[data-testid="upload-page-status"]').text()).toContain('2')
    expect(view.find('[data-testid="upload-page-status"]').text()).toContain('5')

    await view.find('[data-testid="upload-page-next"]').trigger('click')
    expect(s.goToPage).toHaveBeenLastCalledWith(3)
    await view.find('[data-testid="upload-page-prev"]').trigger('click')
    expect(s.goToPage).toHaveBeenLastCalledWith(1)
  })
})

describe('upload dialog · the stylesheet obeys the gallery house rules', () => {
  const css = readFileSync(join(UI_DIR, 'UploadModal.css'), 'utf8')

  it('keeps the phone controls at the 44px floor', () => {
    // The picker, the search field, the go button and the close plate.
    const phone = css.slice(css.indexOf('@media (max-width: 599.98px)'))
    expect(phone).toContain('width: 44px')
    expect(phone).toContain('height: 44px')
  })

  it('spends only ladder numbers on rhythm (no 14/18/28/34)', () => {
    // The project ladder is 4,8,12,16,20,24,32,40,48 (+6). Negative values are
    // the visually-hidden idiom (`margin: -1px`), not rhythm, and borders are
    // not spacing at all — both are excluded rather than retro-allowed.
    const allowed = new Set([0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48])
    const offenders = [...css.matchAll(/(?:gap|padding|margin(?:-[\w-]+)?)\s*:\s*([^;]+)/g)]
      .flatMap((m) => [...String(m[1]).matchAll(/(?<![\d.-])(\d+)px/g)].map((x) => Number(x[1])))
      .filter((n) => !allowed.has(n))
    expect(offenders, 'off-ladder spacing in UploadModal.css').toEqual([])
  })

  it('never sniffs the viewport in JS', () => {
    const vue = readFileSync(join(UI_DIR, 'UploadModal.vue'), 'utf8')
    expect(vue).not.toContain('window.innerWidth')
  })

  it('lays results out as a masonry-like column flow, not fixed 1:1 squares', () => {
    expect(css).toContain('column-count')
    expect(css).not.toContain('aspect-ratio: 1')
    const vue = readFileSync(join(UI_DIR, 'UploadModal.vue'), 'utf8')
    expect(vue).not.toContain('up__result-src')
  })
})
