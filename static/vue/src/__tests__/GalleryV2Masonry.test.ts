import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import V2MasonryGrid from '../mediavault/views/gallery-v2/V2MasonryGrid.vue'
import V2Card from '../mediavault/views/gallery-v2/V2Card.vue'
import V2MasonryGridSource from '../mediavault/views/gallery-v2/V2MasonryGrid.vue?raw'
import V2CardSource from '../mediavault/views/gallery-v2/V2Card.vue?raw'
import i18n from '../i18n'
import type { GalleryItem } from '../mediavault/stores/useGallery'
import { resetDownloadGatesState } from '../mediavault/utils/shellAuth'
/* Правила оболочки вынесены в gv2Shell.css (нативный <style scoped src>),
 * а Vitest обнуляет css-импорты до ?raw — читаем файл через fs, как уже
 * делает GalleryV2Sidebar.test.ts для V2Sidebar.vue. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)

/* V2Card calls useI18n() — provide the real instance (default locale en). */
config.global.plugins = [i18n]

/** Extract a CSS rule block body by selector (GalleryVueView.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** 10 items with distinct names/paths for the round-robin case. */
function makeItems(n: number, tags = 'cat, photo'): GalleryItem[] {
  return Array.from({ length: n }, (_, i) => ({
    path: `gallery/f${i}.jpg`,
    name: `f${i}.jpg`,
    tags,
    type: 'image',
    width: 100,
    height: 200,
    mtime: 1700000000 + i,
  }))
}

const REAL_ITEM: GalleryItem = {
  path: 'gallery/real.jpg',
  name: 'real.jpg',
  tags: 'anime, girl, photo, 3:4',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000001,
}

/* W1-6 (D-B08): video tile fixture — the <img> thumb must still use the
 * /api/thumbnail builder, never /api/media (reserved for hover <video>). */
const VIDEO_ITEM: GalleryItem = {
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  tags: 'cat, photo',
  type: 'video',
  width: 640,
  height: 360,
  mtime: 1700000003,
}

/* W4-5 (D-PILL-CUT): the pill is gone — the btags row below carries the
 * FULL item tag list (first-K formula retired with v2Pill.ts). */
const FULL_TAGS_ITEM: GalleryItem = {
  path: 'gallery/full.jpg',
  name: 'full.jpg',
  tags: 'sky, kaede, 1girl, solo, cat, dog',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000002,
}

/* Stub the grid container width (jsdom is always 0) and force a recount,
 * mirroring the T13 width-stub idiom. Gap is 14, M width 220:
 * 3 cols need w with round((w+14)/234) === 3 → w = 724. */
function stubWidth(w: VueWrapper, px: number): void {
  const el = w.find('[data-testid="gv2-grid-masonry"]').element as HTMLElement
  Object.defineProperty(el, 'clientWidth', { value: px, configurable: true })
  const exposed = w.vm as unknown as { updateColumnCount: () => void }
  exposed.updateColumnCount()
}

beforeEach(() => {
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('V2MasonryGrid layout (T4) — JS round-robin, row-major', () => {
  it('deals 10 items over 3 columns as 4/3/3 (i % cols)', async () => {
    const w = mount(V2MasonryGrid, {
      props: { items: makeItems(10), density: 'M' },
      attachTo: document.body,
    })
    stubWidth(w, 724)
    await nextTick()
    const exposed = w.vm as unknown as { masonryColumns: GalleryItem[][] }
    expect(exposed.masonryColumns.length).toBe(3)
    expect(exposed.masonryColumns.map((c) => c.length)).toEqual([4, 3, 3])
    expect(exposed.masonryColumns[0]!.map((it) => it.name)).toEqual([
      'f0.jpg',
      'f3.jpg',
      'f6.jpg',
      'f9.jpg',
    ])
    w.unmount()
  })

  it('reads row-major: row-by-row walk of tracks equals items order', async () => {
    const items = makeItems(7)
    const w = mount(V2MasonryGrid, {
      props: { items, density: 'M' },
      attachTo: document.body,
    })
    stubWidth(w, 724)
    await nextTick()
    const exposed = w.vm as unknown as { masonryColumns: GalleryItem[][] }
    const cols = exposed.masonryColumns
    const walked: string[] = []
    for (let row = 0; row < Math.max(...cols.map((c) => c.length)); row++) {
      for (const col of cols) {
        if (col[row]) walked.push(col[row]!.name)
      }
    }
    expect(walked).toEqual(items.map((it) => it.name))
    /* DOM carries every card exactly once. */
    const cards = w.findAll('[data-testid="gv2-card"]')
    expect(cards.length).toBe(7)
    w.unmount()
  })

  it('recounts columns on resize (ResizeObserver path via updateColumnCount)', async () => {
    const w = mount(V2MasonryGrid, {
      props: { items: makeItems(6), density: 'M' },
      attachTo: document.body,
    })
    stubWidth(w, 724)
    await nextTick()
    let exposed = w.vm as unknown as { columnCount: number }
    expect(exposed.columnCount).toBe(3)
    stubWidth(w, 460)
    await nextTick()
    exposed = w.vm as unknown as { columnCount: number }
    expect(exposed.columnCount).toBe(2)
    w.unmount()
  })

  it('maps density to track widths S160/M220/L300 (density.ts contract)', async () => {
    for (const [density, px] of [['S', '160px'], ['M', '220px'], ['L', '300px']] as const) {
      const w = mount(V2MasonryGrid, {
        props: { items: makeItems(2), density },
        attachTo: document.body,
      })
      await nextTick()
      const el = w.find('[data-testid="gv2-grid-masonry"]').element as HTMLElement
      expect(el.style.getPropertyValue('--gv2-col-width')).toBe(px)
      w.unmount()
    }
  })

  it('never uses bare CSS columns: for layout', () => {
    expect(V2MasonryGridSource).not.toMatch(/^\s*columns\s*:/m)
    expect(cssBlock(V2MasonryGridSource, '.gv2-grid-masonry')).not.toContain('columns:')
  })
})

describe('V2Card anatomy (T4) — ph + meta + btags + taglist', () => {
  function mountCard(item: GalleryItem): VueWrapper {
    return mount(V2Card, {
      props: { item, index: 0 },
      attachTo: document.body,
    })
  }

  it('renders fname + thumb via the verbatim /api/thumbnail builder (W0-2 FlowTile.vue:80-82)', async () => {
    const w = mountCard(REAL_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv2-fname"]').text()).toBe('real.jpg')
    const img = w.find('.gv2-ph img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/api/thumbnail?path=' + encodeURIComponent('gallery/real.jpg'))
    expect(img.attributes('alt')).toBe('real.jpg')
    w.unmount()
  })

  it('video thumb is an <img> on /api/thumbnail, never /api/media (D-B08)', async () => {
    const w = mountCard(VIDEO_ITEM)
    await nextTick()
    const img = w.find('.gv2-ph img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/api/thumbnail?path=' + encodeURIComponent('gallery/clip.mp4'))
    /* /api/media stays reserved for hover <video> + download — no <video> here. */
    expect(w.find('video').exists()).toBe(false)
    w.unmount()
  })

  it('broken thumb swaps to the placeholder icon + filename (FlowTile.vue:95-99 idiom)', async () => {
    const w = mountCard(REAL_ITEM)
    await nextTick()
    await w.find('.gv2-ph img').trigger('error')
    await nextTick()
    expect(w.find('.gv2-ph img').exists()).toBe(false)
    const ph = w.find('[data-testid="gv2-placeholder"]')
    expect(ph.exists()).toBe(true)
    expect(ph.text()).toContain('real.jpg')
    w.unmount()
  })

  it('W4-5 pill-cut: no pill node renders (tags live in the btags row)', async () => {
    const w = mountCard(FULL_TAGS_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv2-has-tags"]').exists()).toBe(false)
    expect(w.find('.gv2-has-tags').exists()).toBe(false)
    w.unmount()
  })

  it('W4-5 pill-cut: pill identifiers are gone from the card source', () => {
    for (const id of [
      'gv2-has-tags',
      'pillParts',
      'pillText',
      'buildV2PillParts',
      'formatV2Pill',
      './v2Pill',
      'tileHasTagsNone',
    ]) {
      expect(V2CardSource).not.toContain(id)
    }
  })

  it('btags renders the FULL item tag list (no first-K truncation, no +N)', async () => {
    const w = mountCard(FULL_TAGS_ITEM)
    await nextTick()
    expect(w.findAll('[data-testid="gv2-btags"] .gv2-btag').map((c) => c.text())).toEqual([
      'sky',
      'kaede',
      '1girl',
      'solo',
      'cat',
      'dog',
    ])
    expect(w.find('[data-testid="gv2-btags"]').text()).not.toContain('+')
    expect(w.find('[data-testid="gv2-btags"]').text()).not.toContain('•')
    w.unmount()
  })

  it('empty tags render no btags row and no pill', async () => {
    const w = mountCard({ ...FULL_TAGS_ITEM, path: 'gallery/empty.jpg', name: 'empty.jpg', tags: '' })
    await nextTick()
    expect(w.find('[data-testid="gv2-has-tags"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-btags"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-fname"]').text()).toBe('empty.jpg')
    w.unmount()
  })

  it('card click opens (lightbox entry); no pill node can swallow it', async () => {
    const w = mountCard(FULL_TAGS_ITEM)
    await nextTick()
    await w.find('[data-testid="gv2-card"]').trigger('click')
    await nextTick()
    expect(w.emitted('open')).toHaveLength(1)
    expect(w.find('[data-testid="gv2-taglist"]').exists()).toBe(false)
    expect(V2CardSource).not.toContain('tagsExpanded')
    expect(V2CardSource).not.toContain('onToggleTags')
    expect(V2CardSource).not.toContain('aria-expanded')
    expect(V2CardSource).not.toContain('data-testid="gv2-taglist"')
    w.unmount()
  })

  it('filename stretches into the freed pill space (flex:1 + ellipsis kept)', () => {
    const fname = cssBlock(V2CardSource, '.gv2-fname')
    expect(fname).toContain('flex: 1')
    expect(fname).toContain('white-space: nowrap')
    expect(fname).toContain('overflow: hidden')
    expect(fname).toContain('text-overflow: ellipsis')
    expect(fname).toContain('min-width: 0')
  })

  it('renders no dead span field and carries gv2- testids (pill testid gone)', () => {
    expect(V2CardSource).not.toContain('flow-open')
    expect(V2CardSource).toContain('data-testid="gv2-card"')
    expect(V2CardSource).toContain('data-testid="gv2-fname"')
    expect(V2CardSource).not.toContain('data-testid="gv2-has-tags"')
    expect(V2CardSource).toContain('data-testid="gv2-btags"')
  })
})

describe('V2Card radius token (W1-6, D-B09)', () => {
  it('card root + image wrapper consume one 10px token, zero 16px', () => {
    expect(ShellCss).toContain('--gv2-card-radius: 10px')
    const card = cssBlock(V2CardSource, '.gv2-card')
    expect(card).toContain('var(--gv2-card-radius')
    expect(card).not.toContain('16px')
    const ph = cssBlock(V2CardSource, '.gv2-ph')
    expect(ph).toContain('var(--gv2-card-radius')
    expect(ph).not.toContain('16px')
    expect(V2CardSource).not.toMatch(/border-radius\s*:\s*16px/)
  })
})

describe('V2Card badges, no overlay (D-OVERLAY-CUT — pure viewer; W2-3 overlay deleted, badges kept)', () => {
  const GIF_ITEM: GalleryItem = {
    path: 'gallery/anim.gif',
    name: 'anim.gif',
    tags: 'cat, photo',
    type: 'image',
    width: 100,
    height: 200,
    mtime: 1700000006,
  }

  /* Type-fallback fixtures (v1 decision tree: ext first, item.type fallback). */
  const TYPE_FALLBACK_VIDEO: GalleryItem = {
    path: 'gallery/movie.bin',
    name: 'movie.bin',
    tags: 'cat',
    type: 'video',
    width: 640,
    height: 360,
    mtime: 1700000007,
  }
  const TYPE_FALLBACK_GIF: GalleryItem = {
    path: 'gallery/anim2',
    name: 'anim2',
    tags: 'cat',
    type: 'gif',
    width: 100,
    height: 200,
    mtime: 1700000008,
  }

  function mountCard(item: GalleryItem): VueWrapper {
    return mount(V2Card, { props: { item, index: 0 }, attachTo: document.body })
  }

  /* canDownloadContentSearch reads #app live: absent role = allowed (shellAuth
   * front-gate; backend still enforces). Present-but-denied = hidden. */
  function setShellApp(role: string | null, permissions: string | null): void {
    document.body.innerHTML = ''
    if (role === null) return
    const app = document.createElement('div')
    app.id = 'app'
    app.dataset.role = role
    if (permissions !== null) app.dataset.permissions = permissions
    document.body.appendChild(app)
  }

  it('video badge shows PLAY + EXT top-right (mp4 ext hit)', async () => {
    const w = mountCard(VIDEO_ITEM)
    await nextTick()
    const badge = w.find('[data-testid="gv2-badge-video"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('MP4')
    expect(w.find('[data-testid="gv2-badge-gif"]').exists()).toBe(false)
    w.unmount()
  })

  it('video badge appears via type fallback when ext is not a video ext', async () => {
    const w = mountCard(TYPE_FALLBACK_VIDEO)
    await nextTick()
    expect(w.find('[data-testid="gv2-badge-video"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-badge-gif"]').exists()).toBe(false)
    w.unmount()
  })

  it('GIF badge shows bottom-right (ext hit + type fallback)', async () => {
    for (const item of [GIF_ITEM, TYPE_FALLBACK_GIF]) {
      const w = mountCard(item)
      await nextTick()
      expect(w.find('[data-testid="gv2-badge-video"]').exists()).toBe(false)
      const gif = w.find('[data-testid="gv2-badge-gif"]')
      expect(gif.exists()).toBe(true)
      expect(gif.text()).toContain('GIF')
      w.unmount()
    }
  })

  it('plain image carries neither badge', async () => {
    const w = mountCard(REAL_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv2-badge-video"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-badge-gif"]').exists()).toBe(false)
    w.unmount()
  })

  /* D-OVERLAY-CUT: the card is a pure viewer — badges + pill + thumb stay,
   * overlay/Open/retag nodes must NOT exist under any perm. W5-7 adds ONE
   * minimal corner device icon (gv2-download): it is not an overlay
   * resurrection (no Open, no panel, no focus layer). */

  it('card renders badges + fname + thumb + device icon AND has no overlay/open/retag/pill nodes', async () => {
    resetDownloadGatesState()
    const w = mountCard(REAL_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv2-overlay"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-open"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-retag"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-has-tags"]').exists()).toBe(false)
    expect(V2CardSource).not.toContain('gv2-overlay')
    expect(V2CardSource).not.toContain('gv2-open')
    expect(V2CardSource).toContain('gv2-download')
    expect(V2CardSource).not.toMatch(/retag/i)
    /* Kept surface still renders: thumb, fname, btags. */
    expect(w.find('[data-testid="gv2-fname"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-btags"]').exists()).toBe(true)
    expect(w.find('img').exists()).toBe(true)
    w.unmount()
  })

  it('card click opens (lightbox entry)', async () => {
    const w = mountCard(REAL_ITEM)
    await nextTick()
    await w.find('[data-testid="gv2-card"]').trigger('click')
    await nextTick()
    expect(w.emitted('open')).toHaveLength(1)
    w.unmount()
  })

  it('device icon present when the download perm is granted (preset ON)', async () => {
    setShellApp('user', '{"view":true,"download":true}')
    resetDownloadGatesState()
    const w = mountCard(REAL_ITEM)
    await nextTick()
    await flushPromises()
    const dl = w.find('[data-testid="gv2-download"]')
    expect(dl.exists()).toBe(true)
    expect(dl.attributes('href')).toBe('/api/media?path=' + encodeURIComponent(REAL_ITEM.path))
    expect(w.find('[data-testid="gv2-overlay"]').exists()).toBe(false)
    w.unmount()
    setShellApp(null, null)
  })

  it('device icon present even when the download perm is denied (preset governs, not the perm)', async () => {
    setShellApp('user', '{"view":true,"download":false}')
    resetDownloadGatesState()
    const w = mountCard(REAL_ITEM)
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="gv2-overlay"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-open"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(true)
    w.unmount()
    setShellApp(null, null)
  })

  it('device icon hidden when the preset is OFF for the role (both surfaces)', async () => {
    setShellApp('user', null)
    resetDownloadGatesState()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          download_device_preset: { user: false, moderator: true, admin: true, god: true },
          download_server_roles: ['moderator', 'admin', 'god'],
        }),
      })),
    )
    const w = mountCard(REAL_ITEM)
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-overlay"]').exists()).toBe(false)
    w.unmount()
    vi.unstubAllGlobals()
    resetDownloadGatesState()
    setShellApp(null, null)
  })

  it('no overlay CSS hooks remain (no hover pin, no focus pin, no pin state)', () => {
    expect(V2CardSource).not.toContain('gv2-overlay')
    expect(V2CardSource).not.toContain('gv2-action')
    expect(V2CardSource).not.toContain(':focus-within')
    expect(V2CardSource).not.toContain('matchMedia')
    expect(V2CardSource).not.toContain('overlayPinned')
    expect(V2CardSource).not.toContain('hover: none')
  })

  it('card keeps the radius token with no overlay riding it', () => {
    const card = cssBlock(V2CardSource, '.gv2-card')
    expect(card).toContain('var(--gv2-card-radius')
    expect(V2CardSource).not.toContain('16px')
  })
})

describe('V2MasonryGrid states (W2-4 — v1 FlowGrid.vue:170-171,199-206,280-303 port)', () => {
  function mountGrid(extra: Record<string, unknown> = {}) {
    return mount(V2MasonryGrid, {
      props: { items: [], density: 'M', ...extra },
      attachTo: document.body,
    })
  }

  it('loading + empty renders 6 pulsing skeletons, each role=status', async () => {
    const w = mountGrid({ loading: true })
    await nextTick()
    const skels = w.findAll('[data-testid="gv2-skeleton"]')
    expect(skels).toHaveLength(6)
    for (const s of skels) {
      expect(s.attributes('role')).toBe('status')
    }
    w.unmount()
  })

  it('loading + items renders cards, zero skeletons', async () => {
    const w = mountGrid({ items: makeItems(3), loading: true })
    await nextTick()
    expect(w.findAll('[data-testid="gv2-skeleton"]')).toHaveLength(0)
    expect(w.findAll('[data-testid="gv2-card"]')).toHaveLength(3)
    w.unmount()
  })

  it('idle + empty renders neither skeletons nor error', async () => {
    const w = mountGrid({})
    await nextTick()
    expect(w.findAll('[data-testid="gv2-skeleton"]')).toHaveLength(0)
    expect(w.find('[data-testid="gv2-error"]').exists()).toBe(false)
    w.unmount()
  })

  it('error renders the amber banner role=alert with message + Retry', async () => {
    const w = mountGrid({ error: 'HTTP 500' })
    await nextTick()
    const banner = w.find('[data-testid="gv2-error"]')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain('HTTP 500')
    expect(banner.find('[data-testid="gv2-retry"]').exists()).toBe(true)
    w.unmount()
  })

  it('Retry emits retry (view re-requests the same page, no bump)', async () => {
    const w = mountGrid({ error: 'HTTP 500' })
    await nextTick()
    await w.find('[data-testid="gv2-retry"]').trigger('click')
    await nextTick()
    expect(w.emitted('retry')).toHaveLength(1)
    w.unmount()
  })

  it('skeleton pulses with a reduce-gated animation (T9 contract)', () => {
    const skel = cssBlock(V2MasonryGridSource, '.gv2-skeleton')
    expect(skel).toContain('animation')
    expect(V2MasonryGridSource).toContain('@keyframes gv2-skeleton-pulse')
    expect(V2MasonryGridSource).toContain('@media (prefers-reduced-motion: reduce)')
    expect(V2MasonryGridSource).toContain('.gv2-skeleton')
  })
})

describe('V2MasonryGrid + V2Card source contract (T4)', () => {
  it('mounts into the T3 gv2-grid-slot anatomy', async () => {
    const w = mount(V2MasonryGrid, {
      props: { items: makeItems(3), density: 'M' },
      attachTo: document.body,
    })
    await nextTick()
    expect(w.find('[data-testid="gv2-grid-masonry"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="gv2-card"]').length).toBe(3)
    expect(w.findAll('[data-testid="gv2-fname"]').length).toBe(3)
    await flushPromises()
    w.unmount()
  })
})
