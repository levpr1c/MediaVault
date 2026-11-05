/**
 * SFW mode in the ADMIN SPA.
 *
 * ── WHAT THIS SUITE IS FOR ──────────────────────────────────────────────────
 * Admin has no settings toggle and must not grow one: it READS the one flag the
 * gallery writes (`localStorage['mediavault_sfw_mode']`, via `setSfwEnabled`).
 * Every test below writes through the shared module — never through admin's own
 * state — because that is the whole contract: same browser, same storage key,
 * same live ref.
 *
 * ── THE INTERACTION RULE (COPIED, NOT INVENTED) ─────────────────────────────
 * A masked surface reveals on its FIRST activation and does not open what it
 * guards: the dashboard card must not hand over the full-size viewer, a duplicate
 * box must not open anything, and no surface nests a second confirm button inside
 * a control it already has. The box gets `role="button"` + Enter/Space instead,
 * which keeps the element identity — and therefore the focus — intact when the
 * mask lifts.
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * There is no layout and no paint, so nothing here proves a blurred pixel. The
 * blur is asserted as a DECLARATION in the stylesheet plus the `data-sfw-mask`
 * attribute that makes the selector match; the visual check is the browser pass
 * recorded with the change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia } from 'pinia'

import i18n from '../i18n'
import DashboardView from '../admin/views/DashboardView.vue'
import DuplicatesModal from '../admin/components/DuplicatesModal.vue'
import FileViewerModal from '../admin/components/FileViewerModal.vue'
import { isSfwMasked, resetSfwForTests, setSfwEnabled, sfwEnabled } from '../shared/sfw'
import { cssBlock, declaration, stripSfcComments } from './galleryCss'

vi.mock('echarts', () => ({
  init: () => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }),
}))

function readAdmin(rel: string): string {
  try {
    return readFileSync(join(process.cwd(), 'src', 'admin', rel), 'utf8')
  } catch {
    return ''
  }
}

const DASHBOARD_CSS = stripSfcComments(readAdmin('views/DashboardView.vue'))
const DUP_CSS = stripSfcComments(readAdmin('components/DuplicatesModal.vue'))
const SAMPLES_CSS = stripSfcComments(readAdmin('components/SamplesModal.vue'))

const PIC = '/media/pic1.jpg'
const VID = '/media/vid2.mp4'

/* ── Dashboard fixtures (the shapes its own suites already use) ──────────── */

interface MockResponse {
  ok: boolean
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const snapshot = {
  files_total: 10,
  comics_total: 1,
  db_size_bytes: 1024 * 1024,
  untagged_files_total: 2,
  users_total: 1,
  source_status: {},
  logins_by_device: {},
  downloads_by_site: {},
  latency_buckets: [],
}

const activity = [
  {
    id: 1,
    filename: 'pic1.jpg',
    path: PIC,
    filetype: 'image/jpeg',
    file_mtime: '2026-01-01 10:00',
    width: 800,
    height: 600,
    added_at: '2026-01-01 12:00',
  },
  {
    id: 2,
    filename: 'vid2.mp4',
    path: VID,
    filetype: 'video/mp4',
    file_mtime: '2026-01-01 11:00',
    width: 1920,
    height: 1080,
    added_at: '2026-01-01 12:30',
  },
]

function stubDashboardFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.startsWith('/api/admin/metrics/history')) return Promise.resolve(okJson({ points: [] }))
      if (url === '/api/admin/metrics') return Promise.resolve(okJson(snapshot))
      if (url === '/api/admin/dashboard') return Promise.resolve(okJson({ recent_activity: activity }))
      return Promise.resolve(okJson({}))
    }),
  )
}

/** Same stubs the dashboard's own suites use: counters settle in one frame. */
function stubVisibilityApis(): void {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean; target: null }>) => void) {
        cb([{ isIntersecting: true, target: null }])
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(performance.now() + 2000)
    return 1
  })
}

let mounted: VueWrapper[] = []

function track(wrapper: VueWrapper): VueWrapper {
  mounted.push(wrapper)
  return wrapper
}

async function mountDashboard(): Promise<VueWrapper> {
  const wrapper = track(
    mount(DashboardView, { global: { plugins: [createPinia(), i18n] } }),
  )
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  document.documentElement.lang = 'en'
  i18n.global.locale.value = 'en'
  resetSfwForTests()
  stubVisibilityApis()
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  resetSfwForTests()
})

/* ── 1 · ONE FLAG, WRITTEN BY THE GALLERY, READ HERE ─────────────────────── */

describe('sfw · admin reads the flag the gallery writes', () => {
  it('setSfwEnabled() — the gallery’s own writer — lights up the dashboard', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    // The one byte the gallery persists; admin never writes it itself.
    expect(localStorage.getItem('mediavault_sfw_mode')).toBe('1')
    expect(sfwEnabled.value).toBe(true)

    const wrapper = await mountDashboard()
    expect(wrapper.findAll('.dash-recent-item')[0]!.attributes('data-sfw-mask')).toBe('true')
  })

  it('lifts every admin mask when the gallery switches the mode off', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    const wrapper = await mountDashboard()
    expect(wrapper.find('.dash-recent-sfw').exists()).toBe(true)

    setSfwEnabled(false)
    await nextTick()
    expect(wrapper.find('.dash-recent-sfw').exists()).toBe(false)
    expect(wrapper.findAll('[data-sfw-mask="true"]')).toHaveLength(0)
  })
})

/* ── 2 · DASHBOARD THUMBNAILS: MASK, THEN REVEAL ─────────────────────────── */

describe('sfw · dashboard recent-activity thumbnails', () => {
  it('masks the picture and not the box, and only where a picture is painted', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    const wrapper = await mountDashboard()

    const items = wrapper.findAll('.dash-recent-item')
    expect(items).toHaveLength(2)
    expect(items[0]!.attributes('data-sfw-mask'), 'the image row is masked').toBe('true')
    expect(items[1]!.attributes('data-sfw-mask'), 'a video renders an icon, not media').toBe('false')
    // The fixed 4:3 box is untouched: only the <img> inside it is blurred.
    expect(wrapper.findAll('.dash-recent-thumb img')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="sfw-plate"]')).toHaveLength(1)
  })

  it('first activation reveals and does NOT open the full-size viewer', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    const wrapper = await mountDashboard()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()

    expect(isSfwMasked(PIC)).toBe(false)
    expect(wrapper.find('.dash-recent-sfw').exists()).toBe(false)
    expect(document.body.querySelector('.fvm-panel'), 'no viewer on the reveal click').toBeNull()
  })

  it('the second activation opens the viewer exactly as before', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    const wrapper = await mountDashboard()

    const card = wrapper.findAll('.dash-recent-item')[0]!
    await card.trigger('click')
    await card.trigger('click')
    await flushPromises()

    expect(document.body.querySelector('.fvm-panel')).not.toBeNull()
  })

  it('keyboard activation reveals: role=button + Enter, no nested confirm button', async () => {
    stubDashboardFetch()
    setSfwEnabled(true)
    const wrapper = await mountDashboard()

    const card = wrapper.findAll('.dash-recent-item')[0]!
    expect(card.attributes('role')).toBe('button')
    expect(card.attributes('tabindex')).toBe('0')
    // The plate is a hint only — the card is the control.
    const plate = wrapper.get('[data-testid="sfw-plate"]')
    expect(plate.attributes('data-interactive')).toBe('false')
    expect(plate.find('button').exists()).toBe(false)

    await card.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(isSfwMasked(PIC)).toBe(false)
    expect(document.body.querySelector('.fvm-panel')).toBeNull()
  })

  it('with the mode off the first click opens the viewer', async () => {
    stubDashboardFetch()
    const wrapper = await mountDashboard()

    await wrapper.findAll('.dash-recent-item')[0]!.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.fvm-panel')).not.toBeNull()
  })
})

/* ── 3 · A MODAL'S THUMBNAILS: BOTH SIDES OF THE COMPARISON ──────────────── */

function file(path: string, tags = '', type = 'image') {
  return {
    path,
    name: path.split('/').pop() ?? path,
    size: 1_000_000,
    type,
    folder_type: 'gallery',
    tags,
    is_sample: false,
    keeper: false,
  }
}

const groups = [
  {
    key: 'phash:aaa',
    files: [file('Gallery/a.jpg', 'tag1,tag2', 'image'), file('Downloads/b.jpg', 'photo', 'image')],
  },
  {
    key: 'phash:bbb',
    files: [file('Gallery/c.jpg', '', 'image'), file('Gallery/d.mp4', '', 'video')],
  },
]

function stubDupFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/find-duplicates') return Promise.resolve(okJson({ ok: true, groups }))
      return Promise.resolve(okJson({ ok: true, removed: 0 }))
    }),
  )
}

async function openDuplicates(): Promise<VueWrapper> {
  const wrapper = track(mount(DuplicatesModal, { global: { plugins: [i18n] } }))
  ;(wrapper.vm as unknown as { open: () => void }).open()
  await flushPromises()
  return wrapper
}

describe('sfw · duplicates comparison thumbnails', () => {
  it('masks every rendered comparison picture, on both sides of the group', async () => {
    stubDupFetch()
    setSfwEnabled(true)
    const wrapper = await openDuplicates()

    const boxes = wrapper.findAll('.dp-box')
    expect(boxes).toHaveLength(4)
    // group 1: two pictures; group 2: one picture + one video placeholder.
    expect(boxes[0]!.attributes('data-sfw-mask')).toBe('true')
    expect(boxes[1]!.attributes('data-sfw-mask')).toBe('true')
    expect(boxes[2]!.attributes('data-sfw-mask')).toBe('true')
    expect(boxes[3]!.attributes('data-sfw-mask'), 'a video has no thumbnail to hide').toBe('false')
    expect(wrapper.findAll('[data-testid="sfw-plate"]')).toHaveLength(3)
  })

  it('first activation reveals that file only — no nested button, keyboard included', async () => {
    stubDupFetch()
    setSfwEnabled(true)
    const wrapper = await openDuplicates()

    const box = wrapper.findAll('.dp-box')[0]!
    expect(box.attributes('role')).toBe('button')
    expect(box.attributes('tabindex')).toBe('0')
    expect(box.find('button').exists()).toBe(false)

    await box.trigger('keydown', { key: 'Enter' })
    await nextTick()

    expect(isSfwMasked('Gallery/a.jpg')).toBe(false)
    expect(isSfwMasked('Downloads/b.jpg'), 'the duplicate stays masked').toBe(true)
    expect(wrapper.findAll('.dp-box')[0]!.attributes('data-sfw-mask')).toBe('false')
    expect(wrapper.findAll('.dp-box')[1]!.attributes('data-sfw-mask')).toBe('true')
  })

  it('the tag chips are blurred per file, keeping their labels in the DOM', async () => {
    stubDupFetch()
    setSfwEnabled(true)
    const wrapper = await openDuplicates()

    const chips = wrapper.findAll('.dp-chip')
    expect(chips.map((chip) => chip.text())).toEqual(['tag1', 'tag2', 'photo'])
    expect(chips.every((chip) => chip.attributes('data-sfw-mask') === 'true')).toBe(true)
  })
})

/* ── 4 · THE FULL-SIZE PREVIEW (FileViewerModal → shared ComicViewer) ────── */

describe('sfw · the file viewer preview', () => {
  it('opens masked and lifts on the plate’s confirm', async () => {
    setSfwEnabled(true)
    const wrapper = track(
      mount(FileViewerModal, {
        props: { files: [{ path: PIC, filename: 'pic1.jpg' }], initialIndex: 0 },
        global: { plugins: [i18n] },
      }),
    )
    await flushPromises()

    expect(document.body.querySelector('.cv-root')?.getAttribute('data-sfw-mask')).toBe('true')
    const layer = document.body.querySelector('[data-testid="cv-sfw"]')
    expect(layer).not.toBeNull()

    const ok = document.body.querySelector('[data-testid="sfw-plate-ok"]') as HTMLButtonElement
    expect(ok).not.toBeNull()
    ok.click()
    await nextTick()

    expect(isSfwMasked(PIC)).toBe(false)
    expect(document.body.querySelector('.cv-root')?.getAttribute('data-sfw-mask')).toBe('false')
    expect(document.body.querySelector('[data-testid="cv-sfw"]')).toBeNull()

    wrapper.unmount()
    mounted = mounted.filter((w) => w !== wrapper)
  })
})

/* ── 5 · THE BLUR IS A `filter` DECLARATION, NOT A REMOVAL ──────────────── */

describe('sfw · the masked surfaces are blurred, not deleted', () => {
  it('dashboard blurs the <img>, not the fixed 4:3 box', () => {
    const rule = cssBlock(DASHBOARD_CSS, ".dash-recent-item[data-sfw-mask='true'] .dash-recent-thumb img")
    expect(rule, 'no masked-thumbnail rule in DashboardView.vue').not.toBe('')
    expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
    expect(declaration(rule, 'display')).toBeNull()
    expect(declaration(rule, 'visibility')).toBeNull()
  })

  it('modal comparison boxes blur their pictures', () => {
    const dup = cssBlock(DUP_CSS, ".dp-box[data-sfw-mask='true'] img")
    const sm = cssBlock(SAMPLES_CSS, ".sm-box[data-sfw-mask='true'] img")
    expect(declaration(dup, 'filter') ?? '').toMatch(/blur\(/)
    expect(declaration(sm, 'filter') ?? '').toMatch(/blur\(/)
  })

  it('tag chips in both modals get the gallery treatment: blur + no selection', () => {
    for (const [name, css] of [
      ['DuplicatesModal.vue', DUP_CSS],
      ['SamplesModal.vue', SAMPLES_CSS],
    ] as const) {
      const cls = name === 'DuplicatesModal.vue' ? '.dp-chip' : '.sm-chip'
      const rule = cssBlock(css, `${cls}[data-sfw-mask='true']`)
      expect(rule, `no masked-chip rule in ${name}`).not.toBe('')
      expect(declaration(rule, 'filter') ?? '').toMatch(/blur\(/)
      expect(declaration(rule, 'user-select')).toBe('none')
    }
  })
})
