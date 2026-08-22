import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import i18n from '../i18n'
import FolderPicker from '../content-mgmt/components/tagfetch/FolderPicker.vue'

/* ═══════════════════════════════════════════════════════════════
 * FolderPicker — dropdown must list REAL media_dir subfolders.
 *
 * Contract (task 15 / cm-restyle-v2):
 *  - options come from GET /api/browse?path=<mediaDir> (is_dir only),
 *    NOT from mediaDir.split('/') path segments;
 *  - first option is media_dir itself, labelled `/ <basename>`;
 *  - selecting an option emits update:modelValue with the FULL
 *    absolute path;
 *  - browse failure → disabled picker + error text (existing i18n keys).
 * ═══════════════════════════════════════════════════════════════ */

const MEDIA_DIR = '/home/user/Media'

const BROWSE_ENTRIES = [
  { name: 'Gallery', path: '/home/user/Media/Gallery', rel_path: 'Gallery', is_dir: true, mtime: 0 },
  { name: 'Downloads', path: '/home/user/Media/Downloads', rel_path: 'Downloads', is_dir: true, mtime: 0 },
  { name: 'cover.jpg', path: '/home/user/Media/cover.jpg', rel_path: 'cover.jpg', is_dir: false, mtime: 1720000000 },
]

function browseResponse(entries = BROWSE_ENTRIES): Response {
  return {
    ok: true,
    json: async () => ({ path: MEDIA_DIR, parent: '/home/user', entries }),
  } as unknown as Response
}

function installFetchMock(handler?: (url: string) => Response | Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (handler) return handler(u)
    if (u.startsWith('/api/browse')) return browseResponse()
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

let wrapper: VueWrapper | null = null

function mountPicker(): VueWrapper {
  return mount(FolderPicker, {
    props: { modelValue: MEDIA_DIR, mediaDir: MEDIA_DIR },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
}

async function openDropdown(w: VueWrapper): Promise<void> {
  await w.find('.fp-root-btn').trigger('click')
  await nextTick()
}

beforeEach(() => {
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('FolderPicker — real subfolder options via /api/browse', () => {
  it('fetches browse API for mediaDir and lists root + dir entries (no path segments)', async () => {
    wrapper = mountPicker()
    await flushPromises()

    // Query param contract: GET /api/browse?path=<encoded mediaDir>
    const fetchMock = vi.mocked(globalThis.fetch)
    const calledUrls = fetchMock.mock.calls.map(c => String(c[0]))
    expect(calledUrls.some(u => u === `/api/browse?path=${encodeURIComponent(MEDIA_DIR)}`)).toBe(true)

    await openDropdown(wrapper)
    const texts = wrapper.findAll('.fp-dd-item').map(b => b.text().trim())

    // First option = media_dir itself (`/ <basename>`), then REAL subdirs.
    // Files filtered out; bare split('/') segments ('home','user') absent.
    expect(texts).toEqual(['/ Media', 'Gallery', 'Downloads'])
  })

  it('selecting a subdir emits FULL absolute path; first option emits media_dir', async () => {
    wrapper = mountPicker()
    await flushPromises()
    await openDropdown(wrapper)

    const items = wrapper.findAll('.fp-dd-item')
    expect(items.length).toBe(3)

    await items[1].trigger('click') // Gallery
    let events = wrapper.emitted('update:modelValue') ?? []
    expect(events[events.length - 1]).toEqual(['/home/user/Media/Gallery'])

    await openDropdown(wrapper)
    await wrapper.findAll('.fp-dd-item')[0].trigger('click') // media_dir itself
    events = wrapper.emitted('update:modelValue') ?? []
    expect(events[events.length - 1]).toEqual([MEDIA_DIR])
  })

  it('shows loading state while browse request is in flight', async () => {
    let resolve!: (r: Response) => void
    installFetchMock(() => new Promise<Response>(res => { resolve = res }))
    wrapper = mountPicker()
    await openDropdown(wrapper)

    expect(wrapper.find('.fp-dd-loading').exists()).toBe(true)
    expect(wrapper.find('.fp-dd-loading').text()).toContain('Loading directories')

    resolve(browseResponse())
    await flushPromises()
    expect(wrapper.find('.fp-dd-loading').exists()).toBe(false)
    const texts = wrapper.findAll('.fp-dd-item').map(b => b.text().trim())
    expect(texts).toEqual(['/ Media', 'Gallery', 'Downloads'])
  })

  it('disables picker + shows error text when browse request throws', async () => {
    installFetchMock(() => { throw new Error('network down') })
    wrapper = mountPicker()
    await flushPromises()

    expect(wrapper.find('.fp-root-btn').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.fp-error').exists()).toBe(true)
    expect(wrapper.find('.fp-error').text()).toContain('Load failed')
  })

  it('treats non-ok browse response as error too', async () => {
    installFetchMock(() => ({ ok: false, status: 400 } as unknown as Response))
    wrapper = mountPicker()
    await flushPromises()

    expect(wrapper.find('.fp-root-btn').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.fp-error').text()).toContain('Load failed')
  })
})
