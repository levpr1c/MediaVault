import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import i18n from '../i18n'
import ComicsWizardView from '../content-mgmt/views/ComicsWizardView.vue'

/* ═══════════════════════════════════════════════════════════════
 * ComicsWizardView — пошаговый мастер создания комикса.
 * Store замокан целиком (useComicsStore), api-клиент тоже:
 * проверяем ПОТОК ШАГОВ 1→2→3, валидацию next и сборку payload
 * для store.create (+ setComicTags при заполненных тегах).
 * ═══════════════════════════════════════════════════════════════ */

const storeMock = {
  comics: [],
  loading: false,
  error: null,
  load: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  split: vi.fn(),
  merge: vi.fn(),
  uploadFile: vi.fn(),
  importCbz: vi.fn(),
}

const setComicTagsMock = vi.fn()
const routerPushMock = vi.fn()

vi.mock('../content-mgmt/stores/useComicsStore', () => ({
  useComicsStore: () => storeMock,
}))

vi.mock('../content-mgmt/api/comics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../content-mgmt/api/comics')>()
  return {
    ...actual,
    setComicTags: (...args: unknown[]) => setComicTagsMock(...args),
  }
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPushMock }),
}))

const galleryFiles = {
  files: [
    { path: 'Gallery/a.png', name: 'a.png' },
    { path: 'Gallery/b.jpg', name: 'b.jpg' },
    { path: 'Gallery/c.webm', name: 'c.webm' }, // video — must be filtered out
  ],
  total: 3,
}

function okJson(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function mountWizard(): ReturnType<typeof mount> {
  return mount(ComicsWizardView, {
    global: {
      plugins: [i18n],
    },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  // Force prefers-reduced-motion ON → motion-v springs collapse to instant
  // transitions; steps switch deterministically in happy-dom.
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
  storeMock.create.mockReset()
  storeMock.uploadFile.mockReset()
  storeMock.importCbz.mockReset()
  setComicTagsMock.mockReset()
  routerPushMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ComicsWizardView — step flow', () => {
  it('step 1 renders four source cards; Next without pages is blocked with an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(galleryFiles)))
    const wrapper = mountWizard()
    await flushPromises()

    const cards = wrapper.findAll('.cwiz-card')
    expect(cards).toHaveLength(4)

    // No pages yet → forward nav must surface the validation error
    const nextBtn = wrapper.findAll('.cwiz-footer .action-btn')[1]!
    await nextBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('.cwiz-error').exists()).toBe(true)
    expect(wrapper.text()).toContain('Collect at least one page')

    wrapper.unmount()
  })

  it('library picker collects image pages (videos filtered) and Next reaches step 2', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(galleryFiles)))
    const wrapper = mountWizard()
    await flushPromises()

    // Only the two images are offered
    const cells = wrapper.findAll('.cwiz-cell')
    expect(cells).toHaveLength(2)

    await cells[0]!.trigger('click')
    await cells[1]!.trigger('click')
    // Both images picked (check marks), video never offered
    expect(wrapper.findAll('.cwiz-cell-check')).toHaveLength(2)

    const nextBtn = wrapper.findAll('.cwiz-footer .action-btn')[1]!
    await nextBtn.trigger('click')
    await nextTick()
    await flushPromises()

    // Step 2: vertical filmstrip with one row per page + count pill
    expect(wrapper.findAll('.pfs-row')).toHaveLength(2)
    expect(wrapper.find('.cwiz-count-pill').text()).toContain('2')
    // COVER badge falls back to the first row when nothing is picked
    expect(wrapper.find('.pfs-cover-badge').exists()).toBe(true)

    wrapper.unmount()
  })

  it('full flow: pick page → preview → metadata → store.create payload + tags + redirect', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(galleryFiles)))
    storeMock.create.mockResolvedValue(42)
    const wrapper = mountWizard()
    await flushPromises()

    // ── step 1: collect one library page
    await wrapper.findAll('.cwiz-cell')[0]!.trigger('click')
    const nextBtn = wrapper.findAll('.cwiz-footer .action-btn')[1]!
    await nextBtn.trigger('click')
    await flushPromises()

    // ── step 2: promote cover via thumb click, go forward
    await wrapper.find('.pfs-thumb').trigger('click')
    await nextBtn.trigger('click')
    await flushPromises()

    // ── step 3: fill metadata and create
    expect(wrapper.text()).toContain('Metadata')
    const inputs = wrapper.findAll('.cwiz-meta-form .cwiz-input')
    await inputs[0]!.setValue('My Comic')
    await inputs[1]!.setValue('tag1, tag2')
    await nextBtn.trigger('click')
    await flushPromises()

    expect(storeMock.create).toHaveBeenCalledTimes(1)
    expect(storeMock.create).toHaveBeenCalledWith({
      title: 'My Comic',
      paths: ['Gallery/a.png'],
      cover_path: 'Gallery/a.png',
    })
    expect(setComicTagsMock).toHaveBeenCalledWith(42, 'tag1, tag2')
    expect(routerPushMock).toHaveBeenCalledWith('/comics')

    wrapper.unmount()
  })

  it('back navigation returns from metadata to preview keeping collected pages', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(galleryFiles)))
    const wrapper = mountWizard()
    await flushPromises()

    await wrapper.findAll('.cwiz-cell')[0]!.trigger('click')
    const footerBtns = () => wrapper.findAll('.cwiz-footer .action-btn')
    await footerBtns()[1]!.trigger('click') // next
    await flushPromises()
    await footerBtns()[1]!.trigger('click') // next
    await flushPromises()
    expect(wrapper.text()).toContain('Metadata')

    await footerBtns()[0]!.trigger('click') // back
    await flushPromises()
    expect(wrapper.findAll('.pfs-row')).toHaveLength(1)

    wrapper.unmount()
  })
})
