import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagFetchManualView from '../content-mgmt/views/TagFetchManualView.vue'

/* ═══════════════════════════════════════════════════════════════
 * TagFetchManualView — spring micro-animations (task 19).
 *
 * Contract:
 *  - site-preview cards (.tfm-source) are motion-managed enter-staggered
 *    elements (fade + y-offset, ~8ms stagger via cardTransition(i));
 *  - DB tags panel (.tfm-dbtags) re-keys when a fetch completes → slide-up
 *    entrance plays AFTER data arrives (idle mounts skip via :initial=false);
 *  - every new animation is gated by prefers-reduced-motion
 *    (useReducedMotion → { duration: 0 } + CSS media-query fallbacks);
 *  - the selected file row gets a .tfm-row-selected highlight in the left
 *    list (rows belong to FileBrowser — mirrored from the view).
 * ═══════════════════════════════════════════════════════════════ */

const MEDIA_DIR = '/home/user/Media'

const BROWSE_ENTRIES = [
  { name: 'pic.jpg', path: `${MEDIA_DIR}/pic.jpg`, rel_path: 'pic.jpg', is_dir: false, mtime: 1720000000, size: 2048 },
  { name: 'other.png', path: `${MEDIA_DIR}/other.png`, rel_path: 'other.png', is_dir: false, mtime: 1720000001, size: 4096 },
]

const FETCH_PAYLOAD = {
  r34: ['tag_a'],
  r34_image: '',
  r34_preview: '',
  dan: ['tag_b'],
  dan_general: ['tag_b'],
  dan_artist: [],
  dan_character: [],
  dan_copyright: [],
  dan_meta: [],
  dan_image: '',
  dan_preview: '',
  db_tags: 'tag_a, tag_b',
  tag_categories: { tag_a: 'general', tag_b: 'general' },
  md5: 'abc123',
}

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
    if (u.startsWith('/api/fetch_file')) {
      // deep-clone per call — shared-identity mutation trap (task-12 learning)
      return { ok: true, json: async () => structuredClone(FETCH_PAYLOAD) } as unknown as Response
    }
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

function stubMatchMedia(reduced: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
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
  expect(rows.length).toBeGreaterThanOrEqual(2)
  await rows[0].trigger('click')
  await flushPromises()
}

beforeEach(() => {
  stubMatchMedia(false)
  installFetchMock()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TagFetchManualView — micro-animations', () => {
  it('highlights the clicked file row and moves the highlight on reselect', async () => {
    await mountWithSelectedFile()

    let rows = wrapper!.findAll('.fb-entry--file')
    expect(rows[0].classes()).toContain('tfm-row-selected')
    expect(rows[1].classes()).not.toContain('tfm-row-selected')

    await rows[1].trigger('click')
    await flushPromises()

    rows = wrapper!.findAll('.fb-entry--file')
    expect(rows[1].classes()).toContain('tfm-row-selected')
    expect(rows[0].classes()).not.toContain('tfm-row-selected')
  })

  it('renders both site-preview cards as motion-managed .tfm-source elements', async () => {
    await mountWithSelectedFile()
    const sources = wrapper!.findAll('.tfm-source')
    expect(sources.length).toBe(2)
  })

  it('keeps the dbtags panel rendered with chips after a completed fetch (key-flip regression)', async () => {
    await mountWithSelectedFile()
    expect(wrapper!.find('.tfm-dbtags').exists()).toBe(true)

    // first button in .tfm-card-actions = Fetch Tags (structure contract)
    await wrapper!.find('.tfm-card-actions button').trigger('click')
    await flushPromises()

    const panel = wrapper!.find('.tfm-dbtags')
    expect(panel.exists()).toBe(true)
    expect(panel.findAll('.tfm-chip').length).toBe(2)
  })

  it('wires every new animation behind the prefers-reduced-motion gate', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/content-mgmt/views/TagFetchManualView.vue'),
      'utf8',
    )

    // reactive motion-v gate drives both transition factories
    expect(src).toContain('useReducedMotion')
    expect(src).toMatch(/if \(reduceMotion\.value\) return \{ duration: 0 \}/)
    expect(src).toMatch(/reduceMotion\.value\s*\?\s*\{\s*duration: 0\s*\}/)

    // preview cards: fade + y-offset enter, ~8ms stagger per index;
    // initial state itself is skipped under reduced motion (instant render)
    expect(src).toMatch(/delay: index \* 0\.008/)
    expect((src.match(/:transition="cardTransition\(\d\)"/g) ?? []).length).toBe(2)
    expect(src).toMatch(/const cardInitial = computed\(\(\) => \(reduceMotion\.value \? false : \{ opacity: 0, y: 14 \}\)\)/)
    expect((src.match(/:initial="cardInitial"/g) ?? []).length).toBe(2)

    // dbtags panel: animates only when data exists at mount (fetch completed)
    expect(src).toMatch(/fetchedData\.value && !reduceMotion\.value \? \{ opacity: 0, y: 16 \} : false/)
    expect(src).toContain(':initial="dbtagsInitial"')
    expect(src).toContain(':key="dbtagsKey"')

    // CSS fallback gate covers buttons + file rows (last block in <style>)
    const css = src.slice(src.indexOf('<style scoped>'))
    const gateCss = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(gateCss).toContain('.tfm-header .action-btn')
    expect(gateCss).toContain('.tfm-card-actions .action-btn')
    expect(gateCss).toContain('.tfm-left :deep(.fb-entry--file)')
    expect(gateCss).toContain('transition: none !important')

    // disabled-state opacity transition explicitly covers opacity
    expect(css).toMatch(/\.tfm-card-actions \.action-btn \{[^}]*opacity var\(--transition\)/s)
  })
})
