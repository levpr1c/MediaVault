import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchManualView from '../content-mgmt/views/TagFetchManualView.vue'

/* ═══════════════════════════════════════════════════════════════
 * TagFetchManualView — two-column layout restructure (task 17).
 *
 * Contract (mockup Screen 2):
 *  - NO right actions column (.tfm-right deleted);
 *  - action buttons live INSIDE the selected-file card
 *    (.tfm-card-actions: Fetch Tags primary + 3 saves + Clear Cache danger);
 *  - Database Tags panel (.tfm-dbtags) sits directly AFTER the site
 *    previews inside the center stack (not at page bottom);
 *  - main columns grid has exactly 2 tracks: 280px | 1fr.
 * ═══════════════════════════════════════════════════════════════ */

const MEDIA_DIR = '/home/user/Media'

const BROWSE_ENTRIES = [
  { name: 'Gallery', path: `${MEDIA_DIR}/Gallery`, rel_path: 'Gallery', is_dir: true, mtime: 0 },
  { name: 'pic.jpg', path: `${MEDIA_DIR}/Gallery/pic.jpg`, rel_path: 'Gallery/pic.jpg', is_dir: false, mtime: 1720000000, size: 2048 },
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

/** Mount the view and select the first file row so the center card renders. */
async function mountWithSelectedFile(): Promise<void> {
  wrapper = mount(TagFetchManualView, {
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  await flushPromises()
  const rows = wrapper.findAll('.fb-entry--file')
  expect(rows.length).toBeGreaterThanOrEqual(1)
  await rows[0].trigger('click')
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

describe('TagFetchManualView — two-column restructure', () => {
  it('has no right actions column (.tfm-right removed)', async () => {
    await mountWithSelectedFile()
    expect(wrapper!.find('.tfm-right').exists()).toBe(false)
  })

  it('renders the five action buttons inside the selected-file card', async () => {
    await mountWithSelectedFile()

    const card = wrapper!.find('.tfm-file-card')
    expect(card.exists()).toBe(true)

    const actions = card.find('.tfm-card-actions')
    expect(actions.exists()).toBe(true)

    const btns = actions.findAll('button')
    expect(btns.length).toBe(5)
    // Fetch Tags = primary lead; Save R34/Dan/Both = tonal; Clear Cache = danger last
    expect(btns[0].classes()).toContain('action-btn-primary')
    expect(btns[1].classes()).not.toContain('action-btn-primary')
    expect(btns[2].classes()).not.toContain('action-btn-primary')
    expect(btns[3].classes()).not.toContain('action-btn-primary')
    expect(btns[4].classes()).toContain('danger')
  })

  it('positions Database Tags panel directly after site previews in DOM order', async () => {
    await mountWithSelectedFile()

    const previews = wrapper!.find('.tfm-previews')
    const dbtags = wrapper!.find('.tfm-dbtags')
    expect(previews.exists()).toBe(true)
    expect(dbtags.exists()).toBe(true)

    // dbtags FOLLOWS previews in document order…
    const following = !!(previews.element.compareDocumentPosition(dbtags.element) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(following).toBe(true)
    // …and both live inside the center stack (dbtags no longer a page-bottom sibling of .tfm-columns)
    expect(wrapper!.find('.tfm-center .tfm-dbtags').exists()).toBe(true)
  })

  it('declares a two-track grid (280px | 1fr) for the main columns', () => {
    // vitest runs with cwd = static/vue; import.meta.url is not file-scheme here
    const src = readFileSync(resolve(process.cwd(), 'src/content-mgmt/views/TagFetchManualView.vue'), 'utf8')
    const columnsBlock = src.match(/\.tfm-columns\s*{[^}]*}/s)
    expect(columnsBlock).not.toBeNull()
    expect(columnsBlock![0]).toMatch(/display:\s*grid/)
    expect(columnsBlock![0]).toMatch(/grid-template-columns:\s*280px\s+minmax\(0,\s*1fr\)/)
  })
})
