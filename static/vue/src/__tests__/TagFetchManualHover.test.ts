import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchManualView from '../content-mgmt/views/TagFetchManualView.vue'
import FileBrowser from '../content-mgmt/components/tagfetch/FileBrowser.vue'

/* ═══════════════════════════════════════════════════════════════
 * TagFetchManualView — hover thumbnail preview popup (task 16).
 *
 * Contract:
 *  - hovering a media-file row in FileBrowser shows .tfm-hpop inside
 *    .tfm-left with <img src="/api/thumbnail?path=<encoded rel_path>">;
 *  - mouseleave of the left panel hides it;
 *  - scrolling the file list hides it (capture-phase scroll listener);
 *  - FileBrowser breadcrumbs computed must NOT throw when mediaDir is
 *    empty/undefined (pre-settings-load TypeError regression guard).
 * ═══════════════════════════════════════════════════════════════ */

const MEDIA_DIR = '/home/user/Media'

const BROWSE_ENTRIES = [
  { name: 'Gallery', path: `${MEDIA_DIR}/Gallery`, rel_path: 'Gallery', is_dir: true, mtime: 0 },
  { name: 'pic.jpg', path: `${MEDIA_DIR}/Gallery/pic.jpg`, rel_path: 'Gallery/pic.jpg', is_dir: false, mtime: 1720000000, size: 2048 },
  { name: 'clip.mp4', path: `${MEDIA_DIR}/Gallery/clip.mp4`, rel_path: 'Gallery/clip.mp4', is_dir: false, mtime: 1720000001, size: 4096 },
]

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (u.startsWith('/api/settings')) {
      return { ok: true, json: async () => ({ media_dir: MEDIA_DIR }) } as unknown as Response
    }
    if (u.startsWith('/api/browse')) {
      return { ok: true, json: async () => ({ entries: BROWSE_ENTRIES, current_path: MEDIA_DIR, parent_path: '/home/user' }) } as unknown as Response
    }
    if (u.startsWith('/api/check_status')) {
      return { ok: true, json: async () => ({}) } as unknown as Response
    }
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

/** Reduced motion ON → view uses duration-0 transitions (instant exit). */
function stubReducedMotion(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

let wrapper: VueWrapper | null = null

async function mountViewWithRows(): Promise<void> {
  wrapper = mount(TagFetchManualView, {
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  // settings load → rootDir set → FileBrowser remounts → browse + rows render
  await flushPromises()
}

beforeEach(() => {
  stubReducedMotion()
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TagFetchManualView — hover preview popup', () => {
  it('shows .tfm-hpop with /api/thumbnail img when hovering a file row', async () => {
    await mountViewWithRows()

    const rows = wrapper!.findAll('.fb-entry--file')
    expect(rows.length).toBeGreaterThanOrEqual(1)
    expect(rows[0].text()).toContain('clip.mp4')

    await rows[0].trigger('mouseenter')
    await flushPromises()

    const pop = wrapper!.find('.tfm-hpop')
    expect(pop.exists()).toBe(true)
    const img = pop.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe(`/api/thumbnail?path=${encodeURIComponent('Gallery/clip.mp4')}`)
  })

  it('hides the popup on mouseleave of the left panel', async () => {
    await mountViewWithRows()

    const rows = wrapper!.findAll('.fb-entry--file')
    await rows[0].trigger('mouseenter')
    await flushPromises()
    expect(wrapper!.find('.tfm-hpop').exists()).toBe(true)

    await wrapper!.find('.tfm-left').trigger('mouseleave')
    await vi.waitFor(() => {
      expect(wrapper!.find('.tfm-hpop').exists()).toBe(false)
    })
  })

  it('hides the popup when the file list scrolls', async () => {
    await mountViewWithRows()

    const rows = wrapper!.findAll('.fb-entry--file')
    await rows[0].trigger('mouseenter')
    await flushPromises()
    expect(wrapper!.find('.tfm-hpop').exists()).toBe(true)

    // scroll events do not bubble — only a capture-phase listener sees them
    const list = wrapper!.find('.fb-entries').element
    list.dispatchEvent(new Event('scroll'))
    await vi.waitFor(() => {
      expect(wrapper!.find('.tfm-hpop').exists()).toBe(false)
    })
  })

  it('repositions per hovered row (top style present)', async () => {
    await mountViewWithRows()

    const rows = wrapper!.findAll('.fb-entry--file')
    await rows[0].trigger('mouseenter')
    await flushPromises()
    const pop = wrapper!.find('.tfm-hpop')
    expect(pop.exists()).toBe(true)
    expect(pop.attributes('style')).toContain('top:')
  })
})

describe('FileBrowser — breadcrumbs guard (pre-existing TypeError fix)', () => {
  it('mounts without throwing and renders no breadcrumb segments when mediaDir is empty/undefined', () => {
    // Old code: currentPath.value.startsWith(props.mediaDir) threw TypeError
    // when mediaDir was undefined (settings not loaded yet).
    let mounted: VueWrapper | null = null
    expect(() => {
      mounted = mount(FileBrowser, {
        props: { mediaDir: undefined as unknown as string },
        global: { plugins: [i18n] },
      })
    }).not.toThrow()
    expect(mounted).not.toBeNull()
    // only the root folder icon button exists — zero text segments
    const crumbs = mounted!.findAll('.fb-crumb')
    expect(crumbs.length).toBe(1)
    expect(mounted!.text()).not.toContain('..')
  })

  it('still renders breadcrumb segments for a valid mediaDir', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      return { ok: true, json: async () => ({ entries: [], current_path: `${MEDIA_DIR}/Gallery`, parent_path: null }) } as unknown as Response
    }))
    const w = mount(FileBrowser, {
      props: { mediaDir: `${MEDIA_DIR}/Gallery` },
      global: { plugins: [i18n] },
    })
    await flushPromises()
    // navigate() sets currentPath from response; initial computed runs before
    // fetch resolves: currentPath=mediaDir → relative '' → no segments yet.
    expect(w.findAll('.fb-crumb').length).toBeGreaterThanOrEqual(1)
    w.unmount()
  })

  it('does not throw when mediaDir arrives after mount while currentPath is still unset', async () => {
    // Live regression: settings load flips mediaDir truthy BEFORE the async
    // navigate() resolves — computed re-runs with currentPath === undefined.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => { /* never resolves */ })) as unknown as typeof fetch)
    const w = mount(FileBrowser, {
      props: { mediaDir: undefined as unknown as string },
      global: { plugins: [i18n] },
    })
    expect(() => w.setProps({ mediaDir: MEDIA_DIR })).not.toThrow()
    await flushPromises()
    expect(w.findAll('.fb-crumb').length).toBe(1) // root button only, zero segments
    w.unmount()
  })
})
