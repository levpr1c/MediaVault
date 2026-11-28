import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import i18n from '../i18n'
import DuplicatesModal from '../admin/components/DuplicatesModal.vue'

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

interface DupFileFixture {
  path: string
  name: string
  size: number
  type: string
  folder_type: string
  tags: string
  is_sample?: boolean
  keeper?: boolean
}

function file(over: Partial<DupFileFixture> & { path: string }): DupFileFixture {
  return {
    name: over.path.split('/').pop() ?? over.path,
    size: 1_000_000,
    type: 'image',
    folder_type: 'gallery',
    tags: '',
    is_sample: false,
    keeper: false,
    ...over,
  }
}

/** Group 1 has a backend keeper + a real losing duplicate; group 2 has NO tags at all. */
const groups = [
  {
    key: 'phash:aaaa1111',
    files: [
      file({ path: 'Gallery/a.jpg', size: 3_000_000, tags: 'tag1,tag2', keeper: true }),
      file({ path: 'Downloads/b.jpg', size: 1_000_000, tags: 'photo', folder_type: 'downloads' }),
    ],
  },
  {
    key: 'phash:bbbb2222',
    files: [
      file({ path: 'Gallery/c.jpg' }),
      file({ path: 'Gallery/d.jpg', type: 'video' }),
    ],
  },
]

function stubFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/find-duplicates') return Promise.resolve(okJson({ ok: true, groups }))
    if (url === '/api/remove-duplicates') return Promise.resolve(okJson({ ok: true, removed: 2 }))
    return Promise.resolve(okJson({ ok: true }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function openModal() {
  const wrapper = mount(DuplicatesModal, { global: { plugins: [i18n] } })
  ;(wrapper.vm as unknown as { open: () => void }).open()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DuplicatesModal', () => {
  it('(a) renders every group side by side with a fixed image box', async () => {
    stubFetch()
    const wrapper = await openModal()

    const rendered = wrapper.findAll('.dp-group')
    expect(rendered).toHaveLength(2)
    expect(rendered[0].findAll('.dp-file')).toHaveLength(2)
    expect(rendered[0].findAll('.dp-box img')).toHaveLength(2)
    // A video cannot have a thumbnail: it falls back to a labelled placeholder.
    expect(rendered[1].findAll('.dp-box img')).toHaveLength(1)
    expect(rendered[1].find('.dp-placeholder').text()).toBe('video')
  })

  it('(b) shows size, tags and the full path on title (left-truncated in CSS)', async () => {
    stubFetch()
    const wrapper = await openModal()

    const first = wrapper.findAll('.dp-file')[0]
    expect(first.text()).toContain('Size')
    expect(first.text()).toContain('2.9 MiB')
    expect(first.findAll('.dp-chip').map((c) => c.text())).toEqual(['tag1', 'tag2'])
    expect(first.find('.dp-path').attributes('title')).toBe('Gallery/a.jpg')
    expect(first.find('.dp-path').text()).toBe('Gallery/a.jpg')
  })

  it('(c) defaults to the backend keeper, removes the rest, and falls back to the first file when nothing is suggested', async () => {
    stubFetch()
    const wrapper = await openModal()

    const first = wrapper.findAll('.dp-group')[0]
    const radios = first.findAll('input[type="radio"]')
    const boxes = first.findAll('input[type="checkbox"]')
    expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    expect((radios[1].element as HTMLInputElement).checked).toBe(false)
    // The per-file «в корзину» checkbox is GONE (owner, 2026-11-28): the trash set is
    // derived from the keeper, so there is no second source of truth to disagree with.
    expect(boxes).toHaveLength(0)
    expect(first.find('.dp-group-summary').text()).toContain('keep 1')
    // One keeper per group of two ⇒ exactly one file per group goes to trash.
    expect(wrapper.find('.db-modal-actions .db-btn-danger').text()).toBe('Move to trash (2)')

    // No tag anywhere ⇒ the backend suggests nobody; the first file is pre-selected
    // so the default can never mean "trash the whole group".
    const second = wrapper.findAll('.dp-group')[1]
    const radios2 = second.findAll('input[type="radio"]')
    expect(second.findAll('input[type="checkbox"]')).toHaveLength(0)
    expect((radios2[0].element as HTMLInputElement).checked).toBe(true)

    expect(wrapper.find('.db-modal-actions .db-btn-danger').text()).toBe('Move to trash (2)')
  })

  it('(d) choosing another keeper moves the whole trash set with it', async () => {
    stubFetch()
    const wrapper = await openModal()

    const first = wrapper.findAll('.dp-group')[0]
    await first.findAll('input[type="radio"]')[1].setValue(true)
    await flushPromises()

    // The count cannot change — one keeper per group — but WHICH file leaves must
    // follow the radio. That is the property the deleted checkboxes used to express
    // by hand, and the one that could drift from the keeper.
    const confirm = wrapper.find('.db-modal-actions .db-btn-danger')
    expect(confirm.text()).toBe('Move to trash (2)')
    expect(confirm.attributes('disabled')).toBeUndefined()

    const fetchMock = vi.mocked(fetch as unknown as ReturnType<typeof vi.fn>)
    await confirm.trigger('click')
    await flushPromises()
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/remove-duplicates')
    expect(call).toBeTruthy()
    const body = JSON.parse(String((call![1] as RequestInit).body)) as { paths: string[] }
    // a.jpg was the backend keeper; after choosing b.jpg it is a.jpg that leaves.
    expect(body.paths).toContain('Gallery/a.jpg')
    expect(body.paths).not.toContain('Downloads/b.jpg')
  })

  it('(e) the request carries exactly the non-keepers, and nothing else', async () => {
    const fetchMock = stubFetch()
    const wrapper = await openModal()

    // «Uncheck everything» no longer exists as a state: with the checkboxes gone the
    // trash set IS the complement of the keeper, so what leaves is decided in one
    // place. This pins that the payload matches it file for file.
    const confirm = wrapper.find('.db-modal-actions .db-btn-danger')
    expect(confirm.text()).toBe('Move to trash (2)')
    await confirm.trigger('click')
    await flushPromises()

    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/remove-duplicates')
    const body = JSON.parse(String((call![1] as RequestInit).body)) as { paths: string[] }
    expect(body.paths.sort()).toEqual(['Downloads/b.jpg', 'Gallery/d.jpg'])
    expect(body.paths).not.toContain('Gallery/a.jpg')
    expect(body.paths).not.toContain('Gallery/c.jpg')
  })

  it('(f) confirms one batch across groups and reports that files went to the trash', async () => {
    const fetchMock = stubFetch()
    const wrapper = await openModal()

    await wrapper.find('.db-modal-actions .db-btn-danger').trigger('click')
    await flushPromises()

    const post = fetchMock.mock.calls.find((c) => c[0] === '/api/remove-duplicates')
    expect(post).toBeDefined()
    expect(post![1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(post![1].body)).toEqual({
      paths: ['Downloads/b.jpg', 'Gallery/d.jpg'],
    })
    // Success closes the modal (existing behaviour, kept).
    expect(wrapper.find('.db-modal').exists()).toBe(false)
  })

  it('(g) keeps the loading state while the search runs', async () => {
    let release: (value: MockResponse) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<MockResponse>((resolve) => { release = resolve })),
    )
    const wrapper = mount(DuplicatesModal, { global: { plugins: [i18n] } })
    ;(wrapper.vm as unknown as { open: () => void }).open()
    await flushPromises()

    expect(wrapper.find('.db-empty').text()).toBe('Loading...')

    release(okJson({ ok: true, groups: [] }))
    await flushPromises()
    // Empty result keeps the old behaviour: the modal closes.
    expect(wrapper.find('.db-modal').exists()).toBe(false)
  })
})
