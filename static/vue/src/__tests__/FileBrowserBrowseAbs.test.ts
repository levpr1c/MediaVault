import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import FileBrowser from '../content-mgmt/components/tagfetch/FileBrowser.vue'

/* ═══════════════════════════════════════════════════════════════
 * FileBrowser — /api/browse absolute-path contract (9ca6421 class).
 *
 * /api/browse expects ABSOLUTE paths and silently falls back to '/'
 * on a miss (media.py) — passing rel_path lists the FILESYSTEM ROOT.
 * Regression: openDir + breadcrumbClick must join mediaDir with the
 * relative path (same cure as AutoFolderPicker in 9ca6421); the
 * initial load already passes the absolute mediaDir and is unchanged.
 * ═══════════════════════════════════════════════════════════════ */

const MEDIA_DIR = '/home/user/Media'

let browseUrls: string[] = []

/** Echoes the requested path back as current_path so breadcrumbs render. */
function entriesFor(path: string): Array<Record<string, unknown>> {
  if (path === MEDIA_DIR) {
    return [{ name: 'Sub', path: `${MEDIA_DIR}/Sub`, rel_path: 'Sub', is_dir: true, mtime: 0 }]
  }
  return [{ name: 'Deep', path: `${path}/Deep`, rel_path: 'Deep', is_dir: true, mtime: 0 }]
}

function installFetchMock(): void {
  browseUrls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/browse')) {
      browseUrls.push(u)
      const path = decodeURIComponent(u.split('path=')[1] ?? '')
      // structuredClone: never hand the mock's own objects to the component
      return {
        ok: true,
        json: async () => structuredClone({ entries: entriesFor(path), current_path: path, parent_path: null }),
      } as unknown as Response
    }
    if (u.startsWith('/api/check_status')) {
      return { ok: true, json: async () => ({}) } as unknown as Response
    }
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

let wrapper: VueWrapper | null = null

function mountBrowser(mediaDir: string): void {
  wrapper = mount(FileBrowser, {
    props: { mediaDir },
    global: { plugins: [i18n] },
  })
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

describe('FileBrowser — /api/browse absolute paths', () => {
  it('openDir joins mediaDir with entry.rel_path into an absolute path', async () => {
    mountBrowser(MEDIA_DIR)
    await flushPromises()

    // initial load keeps using the raw absolute mediaDir
    expect(browseUrls).toEqual([`/api/browse?path=${encodeURIComponent(MEDIA_DIR)}`])

    const dirRow = wrapper!.findAll('.fb-entry').find(r => r.text() === 'Sub')
    expect(dirRow).toBeDefined()
    await dirRow!.trigger('click')
    await flushPromises()

    expect(browseUrls[1]).toBe(`/api/browse?path=${encodeURIComponent(`${MEDIA_DIR}/Sub`)}`)
  })

  it('breadcrumbClick joins mediaDir with the crumb segments', async () => {
    mountBrowser(MEDIA_DIR)
    await flushPromises()

    const dirRow = wrapper!.findAll('.fb-entry').find(r => r.text() === 'Sub')
    await dirRow!.trigger('click')
    await flushPromises()
    // current_path echoed → breadcrumb segment ['Sub'] rendered
    const crumbs = wrapper!.findAll('.fb-crumb')
    expect(crumbs.length).toBe(2) // root icon button + 'Sub'
    expect(crumbs[1].text()).toBe('Sub')

    await crumbs[1].trigger('click')
    await flushPromises()

    expect(browseUrls[browseUrls.length - 1]).toBe(
      `/api/browse?path=${encodeURIComponent(`${MEDIA_DIR}/Sub`)}`,
    )
  })

  it('falls back to the raw path when mediaDir is absent', async () => {
    mountBrowser(MEDIA_DIR)
    await flushPromises()

    await wrapper!.setProps({ mediaDir: '' })
    const dirRow = wrapper!.findAll('.fb-entry').find(r => r.text() === 'Sub')
    await dirRow!.trigger('click')
    await flushPromises()

    expect(browseUrls[browseUrls.length - 1]).toBe('/api/browse?path=Sub')
  })
})

/* ═══════════════════════════════════════════════════════════════
 * FileBrowser — newest/oldest sort by MTIME (Phase B fix, Oracle-mandated).
 *
 * Regression anchor: the pre-fix code sorted newest/oldest by FILE SIZE
 * (FileBrowser.vue:112-114), so "newest" meant "biggest file". The fix sorts
 * by mtime. The fixture's SIZE order deliberately differs from its MTIME order
 * so a size-based sort cannot satisfy these assertions.
 * ═══════════════════════════════════════════════════════════════ */

const SORT_MEDIA_DIR = '/home/user/Media'

/** big.jpg  size 200 · mtime 500  |  small.png size 100 · mtime 1000
 *  → size-newest = [big, small]; mtime-newest = [small, big]. */
const SORT_ENTRIES = [
  { name: 'big.jpg', rel_path: 'big.jpg', is_dir: false, size: 200, mtime: 500 },
  { name: 'small.png', rel_path: 'small.png', is_dir: false, size: 100, mtime: 1000 },
]

function installSortFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/browse')) {
      return { ok: true, json: async () => ({ entries: structuredClone(SORT_ENTRIES), current_path: SORT_MEDIA_DIR, parent_path: null }) } as unknown as Response
    }
    if (u.startsWith('/api/check_status')) {
      return { ok: true, json: async () => ({}) } as unknown as Response
    }
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

function fileRowNames(w: VueWrapper): string[] {
  return w.findAll('.fb-entry--file').map(r => r.find('.fb-entry-name').text())
}

describe('FileBrowser — newest/oldest sort by mtime', () => {
  beforeEach(() => {
    installSortFetchMock()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('newest sorts by mtime descending (not size)', async () => {
    wrapper = mount(FileBrowser, {
      props: { mediaDir: SORT_MEDIA_DIR, sort: 'newest' },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    // mtime-newest: small.png (mtime 1000) is NEWER than big.jpg (mtime 500)
    expect(fileRowNames(wrapper)).toEqual(['small.png', 'big.jpg'])
  })

  it('oldest sorts by mtime ascending (not size)', async () => {
    wrapper = mount(FileBrowser, {
      props: { mediaDir: SORT_MEDIA_DIR, sort: 'oldest' },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    // mtime-oldest: big.jpg (mtime 500) is OLDER than small.png (mtime 1000)
    expect(fileRowNames(wrapper)).toEqual(['big.jpg', 'small.png'])
  })

  it('falls back to name order when mtime is missing (malformed input)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (u.startsWith('/api/browse')) {
        return { ok: true, json: async () => ({ entries: structuredClone([
          { name: 'b.png', rel_path: 'b.png', is_dir: false, size: 50 },
          { name: 'a.jpg', rel_path: 'a.jpg', is_dir: false, size: 60 },
        ]), current_path: SORT_MEDIA_DIR, parent_path: null }) } as unknown as Response
      }
      if (u.startsWith('/api/check_status')) {
        return { ok: true, json: async () => ({}) } as unknown as Response
      }
      throw new Error(`unexpected fetch in test: ${u}`)
    }))
    wrapper = mount(FileBrowser, {
      props: { mediaDir: SORT_MEDIA_DIR, sort: 'newest' },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    // both mtime undefined → (0-0) stable → insertion order preserved
    expect(fileRowNames(wrapper)).toEqual(['b.png', 'a.jpg'])
  })
})
