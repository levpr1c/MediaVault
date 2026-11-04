import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory } from 'vue-router'
import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'
import TrashView from '../admin/views/TrashView.vue'
import { createAdminRouter } from '../admin/router'

interface MockResponse {
  ok: boolean
  status?: number
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const ENTRIES = [
  {
    id: 7,
    path: '.mv-trash/2026-10-30/Photos/a.jpg',
    original_path: 'Photos/a.jpg',
    size: 2048,
    sha256: 'a'.repeat(64),
    deleted_at: '2026-10-30T10:00:00+00:00',
    restored_at: null,
    reason: 'remove_duplicates',
  },
  {
    id: 9,
    path: '.mv-trash/2026-10-31/b.png',
    original_path: 'b.png',
    size: null,
    sha256: null,
    deleted_at: '2026-10-31T12:30:00+00:00',
    restored_at: null,
    reason: null,
  },
]

function mountView() {
  return mount(TrashView, {
    global: {
      plugins: [i18n],
    },
  })
}

function stubFetch(entries: unknown = ENTRIES): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/trash') {
      const list = entries as unknown[]
      return Promise.resolve(okJson({ ok: true, entries: list, total: list.length }))
    }
    if (url.startsWith('/api/trash/') && url.endsWith('/restore')) {
      return Promise.resolve(okJson({ ok: true, id: 7, path: 'Photos/a.jpg' }))
    }
    if (url === '/api/trash/purge') {
      return Promise.resolve(okJson({ ok: true, removed: 3 }))
    }
    return Promise.resolve(okJson({ ok: true }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function postCalls(fetchMock: ReturnType<typeof vi.fn>, url: string): unknown[][] {
  return fetchMock.mock.calls.filter(
    (call) => call[0] === url && (call[1] as RequestInit | undefined)?.method === 'POST',
  )
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TrashView', () => {
  it('(a) renders a row per entry from GET /api/trash', async () => {
    stubFetch()
    const wrapper = mountView()
    await flushPromises()

    const rows = wrapper.findAll('.trash-row')
    expect(rows).toHaveLength(2)

    expect(rows[0].find('.trash-path').text()).toBe('Photos/a.jpg')
    expect(rows[0].find('.trash-size').text()).toBe('2.0 KB')
    // known reason code → human label, unknown/absent → explicit placeholder
    expect(rows[0].find('.trash-reason').text()).toBe('removed as a duplicate')
    expect(rows[1].find('.trash-reason').text()).toBe('not recorded')
    expect(rows[1].find('.trash-size').text()).toBe('—')
    // deleted_at is formatted, not printed raw
    expect(rows[0].find('.trash-deleted').text()).not.toBe('2026-10-30T10:00:00+00:00')

    expect(wrapper.find('[data-role="trash-total"]').text()).toBe('In trash: 2')
  })

  it('(b) restore POSTs /api/trash/{id}/restore and re-reads the list', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.trash-restore-btn')[0].trigger('click')
    await flushPromises()

    const posts = postCalls(fetchMock, '/api/trash/7/restore')
    expect(posts).toHaveLength(1)
    expect(posts[0][1]).toMatchObject({ method: 'POST' })

    const listReads = fetchMock.mock.calls.filter((call) => call[0] === '/api/trash')
    expect(listReads).toHaveLength(2) // initial load + refresh after restore
  })

  it('(c) purge asks for confirmation first, then POSTs /api/trash/purge', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.trash-purge-confirm').exists()).toBe(false)

    await wrapper.find('.trash-purge-btn').trigger('click')
    await flushPromises()

    // Nothing has been purged yet: the dialog is open, the endpoint untouched.
    expect(wrapper.find('.trash-purge-confirm').exists()).toBe(true)
    expect(postCalls(fetchMock, '/api/trash/purge')).toHaveLength(0)

    // The confirmation states exactly what it does, retention included.
    const text = wrapper.find('.trash-purge-text').text()
    expect(text).toContain('30')
    expect(text).toContain('cannot be restored')

    await wrapper.find('.trash-purge-confirm').trigger('click')
    await flushPromises()

    expect(postCalls(fetchMock, '/api/trash/purge')).toHaveLength(1)
    expect(wrapper.find('.trash-purge-confirm').exists()).toBe(false)
  })

  it('(d) cancelling the confirmation never calls the purge endpoint', async () => {
    const fetchMock = stubFetch()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('.trash-purge-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.db-modal-actions .db-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.trash-purge-confirm').exists()).toBe(false)
    expect(postCalls(fetchMock, '/api/trash/purge')).toHaveLength(0)
  })

  it('(e) shows the empty state instead of a table when nothing is in the trash', async () => {
    stubFetch([])
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll('.trash-row')).toHaveLength(0)
    expect(wrapper.find('.trash-table').exists()).toBe(false)
    expect(wrapper.find('.trash-empty').text()).toContain('The trash is empty')
    expect(wrapper.find('[data-role="trash-total"]').text()).toBe('In trash: 0')
  })

  it('(f) both locales carry the same admin.trash key set', () => {
    const flatten = (tree: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(tree).flatMap(([key, value]) => {
        const path = prefix ? `${prefix}.${key}` : key
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          return flatten(value as Record<string, unknown>, path)
        }
        return [path]
      })

    const enKeys = flatten(en.admin.trash).sort()
    const ruKeys = flatten(ru.admin.trash).sort()

    expect(enKeys.length).toBeGreaterThan(0)
    expect(ruKeys).toEqual(enKeys)
  })
})

describe('admin router — trash route', () => {
  it('resolves /trash to the trash view', async () => {
    const router = createAdminRouter(createMemoryHistory('/admin/'))
    await router.push('/trash')
    expect(router.currentRoute.value.name).toBe('trash')
    expect(router.currentRoute.value.path).toBe('/trash')
  })
})
