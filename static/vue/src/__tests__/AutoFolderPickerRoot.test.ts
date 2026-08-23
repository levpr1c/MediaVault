import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import AutoFolderPicker from '../content-mgmt/components/tagfetch/AutoFolderPicker.vue'

/* ═══════════════════════════════════════════════════════════════
 * AutoFolderPicker — synthetic media_dir ROOT node.
 *
 * Contract (plan todo #20, cm-restyle-v2):
 *  - loadRoots() UNSHIFTS a synthetic root { name:'/', rel_path:'',
 *    children: undefined } so the ENTIRE media_dir is selectable
 *    with one checkbox;
 *  - checking it adds '' to the emitted modelValue array; unchecking
 *    removes it (UI-only: backend prefix expansion = task 21);
 *  - the root toggle is INDEPENDENT: it must NOT auto-check real
 *    folders or their children;
 *  - real-folder lazy-children behavior is unchanged;
 *  - the mediaDir watch re-loads roots when settings arrive late
 *    (race-condition fix — regression guardrail).
 * ═══════════════════════════════════════════════════════════════ */

const ROOT_LISTING = {
  entries: [
    { name: 'gallery', rel_path: 'gallery', is_dir: true },
    { name: 'downloads', rel_path: 'downloads', is_dir: true },
    { name: 'cover.jpg', rel_path: 'cover.jpg', is_dir: false },
  ],
}

const GALLERY_CHILDREN = {
  entries: [
    { name: 'artist_a', rel_path: 'gallery/artist_a', is_dir: true },
  ],
}

/** Deep-clone per call — fixture-poisoning trap (learnings task 12). */
function jsonResponse(data: unknown): Response {
  return { ok: true, json: async () => structuredClone(data) } as unknown as Response
}

let browseCalls: string[] = []

function installFetchMock(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (!u.startsWith('/api/browse')) throw new Error(`unexpected fetch in test: ${u}`)
    browseCalls.push(u)
    const path = new URLSearchParams(u.split('?')[1]).get('path') ?? ''
    if (path === '/media') return jsonResponse(ROOT_LISTING)
    // Absolute path since 9ca6421 — /api/browse falls back to '/' on relative paths.
    if (path === '/media/gallery') return jsonResponse(GALLERY_CHILDREN)
    return jsonResponse({ entries: [] })
  }))
}

let wrapper: VueWrapper | null = null

function mountPicker(mediaDir = '/media'): VueWrapper {
  return mount(AutoFolderPicker, {
    props: { modelValue: [] as string[], mediaDir },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
}

async function settled(): Promise<VueWrapper> {
  await flushPromises()
  return wrapper as VueWrapper
}

/** The checkbox button of the i-th top-level tree node. */
function rootNodeCheckbox(w: VueWrapper, i: number) {
  return w.findAll('.afp-tree > .afp-node')[i].find('.afp-checkbox')
}

beforeEach(() => {
  browseCalls = []
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('AutoFolderPicker — synthetic media_dir root', () => {
  it('renders «/» as the FIRST tree node with the entire-media_dir caption', async () => {
    wrapper = mountPicker()
    const w = await settled()

    const nodes = w.findAll('.afp-tree > .afp-node')
    expect(nodes.length).toBe(3) // synthetic root + gallery + downloads
    expect(nodes[0].find('.afp-node-name').text()).toBe('/')
    expect(nodes[0].find('.afp-node-caption').text()).toBe('entire media_dir')
    // Real folders follow unchanged.
    expect(nodes[1].find('.afp-node-name').text()).toBe('gallery')
    expect(nodes[2].find('.afp-node-name').text()).toBe('downloads')
  })

  it('checking the root emits modelValue containing "" (rel_path proof)', async () => {
    wrapper = mountPicker()
    const w = await settled()

    await rootNodeCheckbox(w, 0).trigger('click')
    await flushPromises()

    const emissions = w.emitted('update:modelValue') ?? []
    expect(emissions.length).toBeGreaterThan(0)
    expect(emissions[emissions.length - 1]?.[0]).toContain('')
  })

  it('unchecking the root removes "" from modelValue again', async () => {
    wrapper = mountPicker()
    const w = await settled()

    await rootNodeCheckbox(w, 0).trigger('click')
    await flushPromises()
    await rootNodeCheckbox(w, 0).trigger('click')
    await flushPromises()

    const emissions: unknown[][] = w.emitted('update:modelValue') ?? []
    const last = (emissions[emissions.length - 1]?.[0] ?? []) as string[]
    expect(last).not.toContain('')
  })

  it('root toggle is independent: no auto-check of real folders or children', async () => {
    wrapper = mountPicker()
    const w = await settled()

    // Expand the first REAL folder to force lazy children load.
    await w.findAll('.afp-tree > .afp-node')[1].find('.afp-expand').trigger('click')
    await flushPromises()

    // Now check the synthetic root.
    await rootNodeCheckbox(w, 0).trigger('click')
    await flushPromises()

    const emissions: unknown[][] = w.emitted('update:modelValue') ?? []
    const last = (emissions[emissions.length - 1]?.[0] ?? []) as string[]
    expect(last).toEqual(['']) // ONLY the root — no 'gallery', no 'gallery/artist_a'
    // Real folder checkboxes stay visually unchecked.
    expect(rootNodeCheckbox(w, 1).find('svg').exists()).toBe(false)
  })

  it('real-folder lazy children still load on expand (unchanged behavior)', async () => {
    wrapper = mountPicker()
    const w = await settled()

    const rootFetches = browseCalls.length
    await w.findAll('.afp-tree > .afp-node')[1].find('.afp-expand').trigger('click')
    await flushPromises()

    expect(browseCalls.length).toBe(rootFetches + 1)
    expect(browseCalls[browseCalls.length - 1]).toContain(encodeURIComponent('/media/gallery'))
    // Child row rendered from lazy payload.
    const childNames = w.findAll('.afp-node--child .afp-node-name').map(n => n.text())
    expect(childNames).toContain('artist_a')
  })

  it('REGRESSION GUARD: late mediaDir change re-loads roots (race watch intact)', async () => {
    wrapper = mountPicker() // initial fetch for /media happens on setup
    await settled()
    const afterInitial = browseCalls.length

    await wrapper.setProps({ mediaDir: '/media2' })
    await flushPromises()

    expect(browseCalls.length).toBe(afterInitial + 1)
    expect(browseCalls[browseCalls.length - 1]).toContain(encodeURIComponent('/media2'))
    // Tree rebuilt: still leads with the synthetic root.
    const nodes = (wrapper as VueWrapper).findAll('.afp-tree > .afp-node')
    expect(nodes[0].find('.afp-node-name').text()).toBe('/')
  })

  it('synthetic root has NO expand affordance (nothing to expand client-side)', async () => {
    wrapper = mountPicker()
    const w = await settled()

    const rootRow = w.findAll('.afp-tree > .afp-node')[0]
    expect(rootRow.find('button.afp-expand').exists()).toBe(false)
    expect(rootRow.find('.afp-expand--static').exists()).toBe(true)
  })
})
