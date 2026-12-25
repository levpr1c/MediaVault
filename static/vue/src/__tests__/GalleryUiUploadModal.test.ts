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

/* The REAL Lightbox is a heavy shared component with its own suites; this modal
 * suite stubs it to assert the integration contract: inline prop, isOpen, data,
 * mediaUrlFn/nameFn/category fns and the close callback. */
vi.mock('../components/Lightbox.vue', async () => {
  const { defineComponent, h, onMounted, onBeforeUnmount } = await import('vue')
  return {
    default: defineComponent({
      name: 'LightboxStub',
      props: {
        inline: Boolean,
        isOpen: Boolean,
        currentIndex: Number,
        data: { type: Array, default: () => [] },
        prefix: String,
        tagPanel: Boolean,
        readonly: Boolean,
        arrowNav: Boolean,
        mediaUrlFn: Function,
        nameFn: Function,
        getCatListFn: Function,
        getTagCategoryNameFn: Function,
        onClose: Function,
      },
      emits: ['update:isOpen', 'update:currentIndex', 'close'],
      setup(props, { emit }) {
        // Mirror LightboxShell: Escape is consumed by the Lightbox when open.
        const onKey = (event: KeyboardEvent): void => {
          if (!props.isOpen || event.key !== 'Escape') return
          event.preventDefault()
          emit('update:isOpen', false)
          emit('close')
          ;(props.onClose as (() => void) | undefined)?.()
        }
        onMounted(() => document.addEventListener('keydown', onKey))
        onBeforeUnmount(() => document.removeEventListener('keydown', onKey))
        return () => {
          const data = (props.data ?? []) as Record<string, any>[]
          const index = typeof props.currentIndex === 'number' ? props.currentIndex : 0
          const first = (data[index] ?? null) as Record<string, any> | null
          const url = props.mediaUrlFn as ((p: string) => string) | undefined
          const cats = props.getCatListFn as (() => unknown[]) | undefined
          const tagCat = props.getTagCategoryNameFn as ((t: string) => string) | undefined
          const close = props.onClose as (() => void) | undefined
          const tags = first && typeof first['tags'] === 'string' ? (first['tags'] as string) : ''
          const firstTag = tags.split(',')[0] ?? ''
          return h(
            'div',
            {
              class: 'lb-stub',
              'data-open': props.isOpen ? 'true' : 'false',
              'data-inline': props.inline ? 'true' : 'false',
              'data-prefix': props.prefix ?? '',
              'data-count': data.length,
              'data-index': index,
              'data-path': first?.['path'] ?? '',
              'data-src': first && url ? url(String(first['path'])) : '',
              'data-tags': tags,
              'data-tbc': JSON.stringify(first?.['_tagsByCategory'] ?? {}),
              'data-cats': JSON.stringify(cats ? cats() : []),
              'data-tagcat': firstTag && tagCat ? tagCat(firstTag) : '',
              'data-width': first?.['width'] ?? '',
              'data-height': first?.['height'] ?? '',
              'data-tag-panel': props.tagPanel ? 'true' : 'false',
              'data-readonly': props.readonly ? 'true' : 'false',
              'data-arrow-nav': props.arrowNav ? 'true' : 'false',
            },
            [
              h(
                'button',
                {
                  class: 'lb-stub-next',
                  type: 'button',
                  onClick: () => emit('update:currentIndex', index + 1),
                },
                'next',
              ),
              h(
                'button',
                {
                  class: 'lb-stub-close',
                  type: 'button',
                  onClick: () => {
                    emit('update:isOpen', false)
                    emit('close')
                    if (close) close()
                  },
                },
                'close',
              ),
            ],
          )
        }
      },
    }),
  }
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
const originalImage = globalThis.Image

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
  globalThis.Image = originalImage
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

  it('uses the circular PhXCircle close icon inside a ghost round button', () => {
    const view = mountModal()
    const close = view.find('[data-testid="upload-close"]')
    expect(close.exists()).toBe(true)
    expect(close.attributes('aria-label')).toBeTruthy()
    expect(close.find('svg').exists()).toBe(true)
    const vue = readFileSync(join(UI_DIR, 'UploadModal.vue'), 'utf8')
    expect(vue).toContain('PhXCircle')
    expect(vue).not.toMatch(/\bPhX\b/)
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
    await flushPromises()
    // The clicked tile opened the inline Lightbox; close it to reach the modal.
    await view.find('.lb-stub-close').trigger('click')
    await flushPromises()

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

  it('opens the local preview through the inline real Lightbox with the picked tags and dims', async () => {
    class MockImage {
      naturalWidth = 640
      naturalHeight = 480
      width = 640
      height = 480
      onload: (() => void) | null = null
      set src(_value: string) {
        this.onload?.()
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image
    const view = mountModal()
    await pickFile(view)

    // Pick a source row first so the preview can show the tags to be copied.
    const s = useSearch() as unknown as { pageItems: { value: unknown[] } }
    s.pageItems.value = [
      {
        id: 7,
        _source: 'r34',
        tags: ['alpha', 'beta'],
        tags_by_category: { artist: ['alpha'], general: ['beta'] },
      },
    ]
    await view.vm.$nextTick()
    await view.find('.up__result').trigger('click')
    await flushPromises()
    await view.find('.lb-stub-close').trigger('click')
    await flushPromises()

    await view.find('[data-testid="upload-preview"]').trigger('click')
    await flushPromises()

    const lb = view.find('.lb-stub')
    expect(lb.exists()).toBe(true)
    expect(lb.attributes('data-open')).toBe('true')
    expect(lb.attributes('data-inline')).toBe('true')
    expect(lb.attributes('data-prefix')).toBe('up')
    expect(lb.attributes('data-tag-panel')).toBe('true')
    expect(lb.attributes('data-readonly')).toBe('true')
    expect(lb.attributes('data-arrow-nav')).toBe('false')
    expect(lb.attributes('data-path')).toContain('__upload_local__/pic.png')
    expect(lb.attributes('data-src')).toBe('data:image/png;base64,eA==')
    expect(lb.attributes('data-width')).toBe('640')
    expect(lb.attributes('data-height')).toBe('480')
    expect(lb.attributes('data-tags')).toBe('alpha,beta')
    expect(JSON.parse(lb.attributes('data-tbc') ?? '{}')).toEqual({
      artist: ['alpha'],
      general: ['beta'],
    })
    expect(JSON.parse(lb.attributes('data-cats') ?? '[]')).toEqual([
      { name: 'artist', color: '#ff4444' },
      { name: 'general', color: '#cccccc' },
    ])
    expect(lb.attributes('data-tagcat')).toBe('artist')

    await view.find('.lb-stub-close').trigger('click')
    await flushPromises()
    expect(lb.attributes('data-open')).toBe('false')
  })

  it('clicking a result tile selects it, badges the source, opens the inline Lightbox and moves tags left', async () => {
    const view = mountModal()
    const s = useSearch() as unknown as {
      query: { value: string }
      pageItems: { value: unknown[] }
    }
    s.query.value = 'alpha'
    s.pageItems.value = [
      {
        id: 9,
        _source: 'dan',
        file_url: 'https://cdn.donmai.us/original/x.jpg',
        preview_url: 'https://cdn.donmai.us/preview/x.jpg',
        tags: ['alpha', 'beta'],
        tags_by_category: { artist: ['alpha'], general: ['beta'] },
      },
    ]
    await view.vm.$nextTick()

    const row = view.find('.up__result')
    expect(row.exists()).toBe(true)
    // Source badge is visible on the tile; the accessible title still names it.
    expect(view.find('[data-testid="upload-result-badge"]').text()).toBe('Dan')
    expect(row.attributes('aria-label')).toContain('Danbooru')

    await row.trigger('click')
    await flushPromises()

    expect(row.attributes('aria-pressed')).toBe('true')
    const lb = view.find('.lb-stub')
    expect(lb.attributes('data-open')).toBe('true')
    expect(lb.attributes('data-inline')).toBe('true')
    expect(lb.attributes('data-prefix')).toBe('up')
    expect(lb.attributes('data-arrow-nav')).toBe('true')
    expect(lb.attributes('data-path')).toBe('/api/cdn?url=' + encodeURIComponent('https://cdn.donmai.us/original/x.jpg'))
    expect(lb.attributes('data-src')).toBe(lb.attributes('data-path'))
    expect(JSON.parse(lb.attributes('data-tbc') ?? '{}')).toEqual({
      artist: ['alpha'],
      general: ['beta'],
    })
    expect(lb.attributes('data-tagcat')).toBe('artist')

    // The tag hand-off lives in the LEFT pane, not the right search pane.
    expect(view.find('.up__left [data-testid="upload-handoff"]').exists()).toBe(true)
    expect(view.find('.up__right [data-testid="upload-handoff"]').exists()).toBe(false)
    expect(view.find('.up__left [data-testid="upload-copy-tags"]').exists()).toBe(true)
    expect(view.find('.up__left .up__tags').text()).toContain('alpha')

    // Closing the Lightbox keeps the selection and the left-hand tags.
    await view.find('.lb-stub-close').trigger('click')
    await flushPromises()
    expect(lb.attributes('data-open')).toBe('false')
    expect(row.attributes('aria-pressed')).toBe('true')
    expect(view.find('.up__left [data-testid="upload-handoff"]').exists()).toBe(true)
  })

  it('moves through all current-page results inside the result Lightbox and updates picked', async () => {
    const view = mountModal()
    const s = useSearch() as unknown as {
      query: { value: string }
      pageItems: { value: unknown[] }
    }
    s.query.value = 'alpha'
    s.pageItems.value = [
      {
        id: 10,
        _source: 'r34',
        preview_url: 'https://api-cdn.rule34.xxx/a.jpg',
        tags: ['one'],
        tags_by_category: { general: ['one'] },
        width: 1200,
        height: 800,
      },
      {
        id: 11,
        _source: 'r34',
        preview_url: 'https://api-cdn.rule34.xxx/b.jpg',
        tags: ['two'],
        tags_by_category: { artist: ['two'] },
        width: 900,
        height: 600,
      },
    ]
    await view.vm.$nextTick()

    const rows = view.findAll('.up__result')
    expect(rows).toHaveLength(2)
    await rows[0]!.trigger('click')
    await flushPromises()

    const lb = view.find('.lb-stub')
    // All page results are passed; index points at the picked row.
    expect(lb.attributes('data-count')).toBe('2')
    expect(lb.attributes('data-index')).toBe('0')
    expect(lb.attributes('data-path')).toBe('https://api-cdn.rule34.xxx/a.jpg')
    expect(lb.attributes('data-width')).toBe('1200')
    expect(lb.attributes('data-height')).toBe('800')
    expect(lb.attributes('data-arrow-nav')).toBe('true')

    // The Lightbox arrow emits update:currentIndex -> selection and left tags follow.
    await view.find('.lb-stub-next').trigger('click')
    await flushPromises()
    expect(lb.attributes('data-index')).toBe('1')
    expect(lb.attributes('data-path')).toBe('https://api-cdn.rule34.xxx/b.jpg')
    expect(view.find('.up__left .up__tags').text()).toContain('two')
    expect(view.find('.up__left .up__tags').text()).not.toContain('one')
    const updated = view.findAll('.up__result')
    expect(updated[0]!.attributes('aria-pressed')).toBe('false')
    expect(updated[1]!.attributes('aria-pressed')).toBe('true')

    // Closing keeps the last navigated selection.
    await view.find('.lb-stub-close').trigger('click')
    await flushPromises()
    expect(view.findAll('.up__result')[1]!.attributes('aria-pressed')).toBe('true')
  })

  it('Escape closes ONLY the inline Lightbox first, then the upload modal', async () => {
    // Open through the real path (closed -> open) so `useModalSurface` binds
    // its document listeners against an already-mounted dialog.
    const view = mountModal(false)
    await view.setProps({ open: true })
    await flushPromises()
    await pickFile(view)
    await view.find('[data-testid="upload-preview"]').trigger('click')
    await flushPromises()
    expect(view.find('.lb-stub').attributes('data-open')).toBe('true')

    // Focus inside the inline Lightbox must be accepted by the outer focusin guard.
    const lbClose = view.find('.lb-stub-close')
    ;(lbClose.element as HTMLElement).focus()
    expect(document.activeElement).toBe(lbClose.element)

    // Tab is left to the nested surface while it is open.
    const tabEv = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    document.dispatchEvent(tabEv)
    expect(tabEv.defaultPrevented).toBe(false)

    // Escape while Lightbox open: ONLY the Lightbox closes, the modal stays open.
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.dispatchEvent(esc)
    await flushPromises()
    expect(esc.defaultPrevented).toBe(true)
    expect(view.find('.lb-stub').attributes('data-open')).toBe('false')
    expect(view.emitted('close')).toBeUndefined()
    expect(view.find('dialog.up').exists()).toBe(true)

    // Escape again, with the Lightbox closed, closes the upload modal.
    const esc2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.dispatchEvent(esc2)
    await flushPromises()
    expect(view.emitted('close')).toHaveLength(1)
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

  it('sizes the dialog large enough for both panes (1480px / 1100px caps)', () => {
    expect(css).toContain('width: min(1480px, 96vw)')
    expect(css).toContain('max-height: min(94dvh, 1100px)')
    expect(css).toContain('height: min(94dvh, 1100px)')
  })

  it('gives «Добавить» and «Выбрать другой файл» identical geometry', () => {
    expect(css).toContain('.up__actions .up__add')
    expect(css).toContain('.up__actions .up__replace')
    expect(css).toContain('flex: 1 1 0')
    // The old compact-only `.up__replace` override must not shrink it again.
    expect(css).not.toMatch(/(?:^|\n)\.up__replace\s*\{/)
    expect(css).toMatch(/\.up__actions \.up__add,\s*\n\.up__actions \.up__replace\s*\{[\s\S]*?min-height: 44px/)
  })
})
