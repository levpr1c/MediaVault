import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config } from '@vue/test-utils'
import V2BentoGrid from '../mediavault/views/gallery-v2/V2BentoGrid.vue'
import V2BentoGridSource from '../mediavault/views/gallery-v2/V2BentoGrid.vue?raw'
import V2BentoCardSource from '../mediavault/views/gallery-v2/V2BentoCard.vue?raw'
import { BENTO_DENSITY, type Density } from '../mediavault/components/gallery/density'
import type { GalleryItem } from '../mediavault/stores/useGallery'
import { resetDownloadGatesState } from '../mediavault/utils/shellAuth'
import i18n from '../i18n'

/* V2BentoGrid/Card call useI18n() — provide the real instance
 * (GalleryV2View.test.ts idiom; default locale en). */
config.global.plugins = [i18n]

/** Extract a CSS rule block body by selector (GalleryV2View.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

const MANY_TAGS: GalleryItem = {
  path: 'gallery/many.jpg',
  name: 'many.jpg',
  tags: 'cat, dog, bird, fish, tree, photo, 3:4',
  type: 'image',
  width: 800,
  height: 600,
  mtime: 1700000001,
}

const FEW_TAGS: GalleryItem = {
  path: 'gallery/few.jpg',
  name: 'few.jpg',
  tags: 'cat, photo',
  type: 'image',
  width: 800,
  height: 600,
  mtime: 1700000002,
}

const VIDEO_ITEM: GalleryItem = {
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  tags: 'cat, photo',
  type: 'video',
  width: 640,
  height: 360,
  mtime: 1700000005,
}

const LONG_TAGLIST: GalleryItem = {
  path: 'gallery/long.jpg',
  name: 'long.jpg',
  tags: 't01, t02, t03, t04, t05, t06, t07, t08, t09, t10, t11, t12, t13, t14, t15, t16, t17, t18, t19, t20, photo, 16:9',
  type: 'image',
  width: 800,
  height: 600,
  mtime: 1700000003,
}

/* W4-5 (D-PILL-CUT): pill deleted — btags keeps the FULL item tag list.
 * FORMULA fixtures retired with v2Pill.ts; MANY_TAGS pins the full list. */

function mountGrid(items: GalleryItem[], density: Density = 'M', extra: Record<string, unknown> = {}) {
  return mount(V2BentoGrid, { props: { items, density, ...extra }, attachTo: document.body })
}

beforeEach(() => {
  resetDownloadGatesState()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetDownloadGatesState()
  document.body.innerHTML = ''
})

describe('GalleryV2Bento (T5) — grid mount + fixed-height rows', () => {
  it('mounts <div data-testid="gv2-grid-bento"> rendering one bento card per item', async () => {
    const w = mountGrid([MANY_TAGS, FEW_TAGS])
    await flushPromises()
    const root = w.find('[data-testid="gv2-grid-bento"]')
    expect(root.exists()).toBe(true)
    expect(root.element.tagName).toBe('DIV')
    expect(w.findAll('[data-testid="gv2-bento-card"]')).toHaveLength(2)
    w.unmount()
  })

  it('grid is display:grid with minmax rows (never dense, never a bare-var track)', () => {
    const grid = cssBlock(V2BentoGridSource, '.gv2-grid-bento')
    expect(grid).toContain('display: grid')
    /* Q2 bento lock: dense reorders visual vs DOM order and breaks j/k. */
    expect(grid).not.toContain('dense')
    expect(grid).toContain('minmax')
    const rows = grid.match(/grid-auto-rows\s*:[^;]+/)?.[0] ?? ''
    expect(rows).toContain('minmax')
    expect(rows).toContain('auto')
    /* T19-fix lesson: fixed px rows clip expanded taglists — the TRACK is
     * never fixed in px; the tile height is pinned on the CARD instead. */
    expect(rows).not.toContain('230px')
    expect(rows).not.toContain('175px')
    expect(rows).not.toContain('310px')
    /* FlowGrid.vue:398-404 lesson: the bare-var TRACK (no minmax at all)
     * overflowed tall tiles — minmax(X, auto) is the required form. */
    expect(rows).not.toMatch(/grid-auto-rows\s*:\s*var\(--bento-row/)
  })

  it('row/col sizes come from BENTO_DENSITY via CSS vars (no px redefine in grid CSS)', () => {
    const grid = cssBlock(V2BentoGridSource, '.gv2-grid-bento')
    expect(grid).toContain('var(--bento-col)')
    expect(grid).toContain('var(--bento-row)')
    for (const px of ['130px', '175px', '180px', '230px', '260px', '310px']) {
      expect(grid).not.toContain(px)
    }
  })
})

describe('GalleryV2Bento (T5) — fixed tile height + cover, blur deleted', () => {
  it('card root is FIXED height from the density var, never content-sized', () => {
    const card = cssBlock(V2BentoCardSource, '.gv2-bento-card')
    /* «Плитка рвётся» WAS the bug: the tile root had no height at all, so
     * every row was as tall as its tallest contain-sized preview. */
    expect(card).toMatch(/(?<!min-)(?<!max-)height\s*:\s*var\(--bento-row,\s*230px\)/)
    expect(card).not.toContain('min-height')
    expect(card).not.toContain('max-height')
    expect(card).not.toContain('aspect-ratio')
  })

  it('main preview fills the zone with object-fit: cover, never contain', () => {
    const main = cssBlock(V2BentoCardSource, '.gv2-bento-main')
    /* /api/thumbnail centre-crops outside AR [9/21, 21/9] (config.py:148 +
     * thumbnail.py:78-87): the SERVED preview ratio can differ from the
     * payload one, so cover is mandatory and contain is the defect. */
    expect(main).toContain('object-fit: cover')
    expect(main).not.toContain('contain')
    expect(main).toContain('width: 100%')
    expect(main).toContain('height: 100%')
    expect(main).not.toContain('max-width')
    expect(main).not.toContain('max-height')
  })

  it('the blurred fill layer is gone from markup and CSS', () => {
    expect(V2BentoCardSource).not.toContain('gv2-bento-bg')
    expect(V2BentoCardSource).not.toMatch(/filter\s*:\s*blur/)
    expect(V2BentoCardSource).not.toMatch(/brightness\(/)
    expect(V2BentoCardSource).not.toMatch(/scale\(\s*1\.15\s*\)/)
  })

  it('no backdrop-filter / backdrop-blur on the tile or grid surface', () => {
    /* Same idiom as FlowGrid.test.ts:72 / :284 (DESIGN.md §6), asserted on
     * the bare surfaces too so a future rule cannot hide behind a compound
     * selector. */
    for (const src of [V2BentoGridSource, V2BentoCardSource]) {
      expect(src).not.toMatch(/backdrop-filter|backdrop-blur/)
    }
    for (const sel of ['.gv2-bento-card', '.gv2-bento-ph', '.gv2-grid-bento']) {
      for (const src of [V2BentoGridSource, V2BentoCardSource]) {
        expect(cssBlock(src, sel), sel).not.toMatch(/backdrop|filter\s*:/)
      }
    }
  })

  it('the photo zone is the flexible remainder; the meta column is fixed-size', () => {
    const ph = cssBlock(V2BentoCardSource, '.gv2-bento-ph')
    expect(ph).toContain('flex: 1 1 auto')
    expect(ph).toContain('min-height: 0')
    const meta = cssBlock(V2BentoCardSource, '.gv2-bento-meta')
    expect(meta).toContain('flex: none')
  })

  it('photo zone has no separate frame border; the preview fills it edge-to-edge', () => {
    const ph = cssBlock(V2BentoCardSource, '.gv2-bento-ph')
    expect(ph).not.toContain('border')
    const main = cssBlock(V2BentoCardSource, '.gv2-bento-main')
    expect(main).toContain('width: 100%')
    expect(main).toContain('height: 100%')
  })

  it('bento meta is a column (mrow + btags stack)', () => {
    const meta = cssBlock(V2BentoCardSource, '.gv2-bento-meta')
    expect(meta).toContain('flex-direction: column')
  })

  it('each card renders exactly ONE preview img + a meta column', async () => {
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    const card = w.find('[data-testid="gv2-bento-card"]')
    expect(card.findAll('img')).toHaveLength(1)
    expect(card.find('[data-testid="gv2-bento-main"]').exists()).toBe(true)
    expect(card.find('[data-testid="gv2-bento-bg"]').exists()).toBe(false)
    expect(card.find('[data-testid="gv2-bento-fname"]').text()).toBe('few.jpg')
    w.unmount()
  })

  it('the single preview uses the verbatim /api/thumbnail builder, even for video', async () => {
    const w = mountGrid([VIDEO_ITEM])
    await flushPromises()
    const card = w.find('[data-testid="gv2-bento-card"]')
    const thumb = '/api/thumbnail?path=' + encodeURIComponent('gallery/clip.mp4')
    expect(card.find('[data-testid="gv2-bento-main"]').attributes('src')).toBe(thumb)
    expect(card.find('video').exists()).toBe(false)
    w.unmount()
  })

  it('broken thumb swaps the preview to the placeholder icon + filename', async () => {
    const w = mountGrid([VIDEO_ITEM])
    await flushPromises()
    const card = w.find('[data-testid="gv2-bento-card"]')
    await card.find('[data-testid="gv2-bento-main"]').trigger('error')
    await flushPromises()
    expect(card.find('[data-testid="gv2-bento-main"]').exists()).toBe(false)
    const ph = card.find('[data-testid="gv2-placeholder"]')
    expect(ph.exists()).toBe(true)
    expect(ph.text()).toContain('clip.mp4')
    w.unmount()
  })
})

describe('GalleryV2Bento (T5) — pill-cut (W4-5, D-PILL-CUT)', () => {
  it('btags renders every CONTENT tag as chips, META excluded, no +N and no taglist node', async () => {
    /* META-теги (`photo`, `3:4`) в чипы не идут: 2728 из 2832 строк живого
     корпуса не содержат содержательных тегов, поэтому пилюль `photo` висел
     бы под именем почти у каждой карточки. Порядок и группировка по
     категориям при этом сохраняются. */
    const w = mountGrid([MANY_TAGS])
    await flushPromises()
    const chips = w.findAll('[data-testid="gv2-bento-btags"] .gv2-bento-chip')
    expect(chips.map((c) => c.text())).toEqual(['cat', 'dog', 'bird', 'fish', 'tree'])
    expect(w.find('[data-testid="gv2-bento-btags"]').text()).not.toContain('+')
    expect(w.find('[data-testid="gv2-bento-taglist"]').exists()).toBe(false)
    w.unmount()
  })

  it('карточка, у которой все теги META, не рисует строку чипов вовсе', async () => {
    const w = mountGrid([{ ...FEW_TAGS, tags: 'photo,3:4' }])
    await flushPromises()
    expect(w.find('[data-testid="gv2-bento-btags"]').exists()).toBe(false)
    w.unmount()
  })

  it('no has-tags pill node renders; pill identifiers are gone from the card source', async () => {
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    expect(w.find('[data-testid="gv2-bento-has-tags"]').exists()).toBe(false)
    for (const id of [
      'gv2-bento-has-tags',
      'pillParts',
      'pillText',
      'buildV2PillParts',
      'formatV2Pill',
      './v2Pill',
      'tileHasTagsYes',
      'tileHasTagsNone',
    ]) {
      expect(V2BentoCardSource).not.toContain(id)
    }
    expect(V2BentoCardSource).not.toContain('tagsOpen')
    expect(V2BentoCardSource).not.toContain('overflowCount')
    expect(V2BentoCardSource).not.toContain('data-testid="gv2-bento-taglist"')
    w.unmount()
  })

  it('bento filename keeps flex:1 + ellipsis (stretches into the freed pill space)', () => {
    const fname = cssBlock(V2BentoCardSource, '.gv2-bento-fname')
    expect(fname).toContain('flex: 1')
    expect(fname).toContain('white-space: nowrap')
    expect(fname).toContain('overflow: hidden')
    expect(fname).toContain('text-overflow: ellipsis')
    expect(fname).toContain('min-width: 0')
  })
})

describe('GalleryV2Bento (T5) — Preview S/M/L mapping (verbatim BENTO_DENSITY)', () => {
  it.each([['S'], ['M'], ['L']] as Array<[Density]>)(
    'density %s writes the verbatim BENTO_DENSITY pair to --bento-col/--bento-row',
    async (density) => {
      const w = mountGrid([FEW_TAGS], density)
      await flushPromises()
      const root = w.find('[data-testid="gv2-grid-bento"]')
      const el = root.element as HTMLElement
      expect(el.style.getPropertyValue('--bento-col').trim()).toBe(BENTO_DENSITY[density].cols)
      expect(el.style.getPropertyValue('--bento-row').trim()).toBe(BENTO_DENSITY[density].rows)
      /* L-04: dead sz-* binding deleted — density rides vars only. */
      expect(root.classes().join(' ')).not.toContain('sz-')
      w.unmount()
    },
  )

  it('S/M/L pairs are exactly S130/175 M180/230 L260/310', () => {
    expect(BENTO_DENSITY.S).toEqual({ cols: '130px', rows: '175px' })
    expect(BENTO_DENSITY.M).toEqual({ cols: '180px', rows: '230px' })
    expect(BENTO_DENSITY.L).toEqual({ cols: '260px', rows: '310px' })
  })
})

describe('GalleryV2Bento (T5) — expanded-taglist overflow (T19-fix guard)', () => {
  it('.gv2-bento-ph never clips: overflow must not be hidden', () => {
    const ph = cssBlock(V2BentoCardSource, '.gv2-bento-ph')
    const overflow = ph.match(/overflow\s*:[^;]+/)?.[0] ?? ''
    expect(overflow).not.toContain('hidden')
  })
})

describe('GalleryV2Bento (T5) — radius token (W1-6, D-B09)', () => {
  it('card root consumes one 10px token; photo zone has zero 16px radius', () => {
    const card = cssBlock(V2BentoCardSource, '.gv2-bento-card')
    expect(card).toContain('var(--gv2-card-radius')
    expect(card).not.toContain('16px')
    /* Photo zone inherits the rounding via the root overflow clip (it owns
     * no corner itself per the no-frame-border contract above). */
    const ph = cssBlock(V2BentoCardSource, '.gv2-bento-ph')
    expect(ph).not.toContain('16px')
    expect(V2BentoCardSource).not.toMatch(/border-radius\s*:\s*16px/)
  })
})

describe('GalleryV2Bento (T5) — card click opens', () => {
  it('card click emits open with the item', async () => {
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    await w.find('[data-testid="gv2-bento-card"]').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
    expect(w.emitted('open')![0]![0]).toMatchObject({ path: 'gallery/few.jpg' })
    w.unmount()
  })
})

describe('GalleryV2Bento (T5) — badges, no overlay (D-OVERLAY-CUT — pure viewer; W2-3 overlay deleted)', () => {
  const GIF_ITEM: GalleryItem = {
    path: 'gallery/anim.gif',
    name: 'anim.gif',
    tags: 'cat, photo',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1700000006,
  }
  const TYPE_FALLBACK_VIDEO: GalleryItem = {
    path: 'gallery/movie.bin',
    name: 'movie.bin',
    tags: 'cat',
    type: 'video',
    width: 640,
    height: 360,
    mtime: 1700000007,
  }

  function setShellApp(role: string | null, permissions: string | null): void {
    document.body.innerHTML = ''
    if (role === null) return
    const app = document.createElement('div')
    app.id = 'app'
    app.dataset.role = role
    if (permissions !== null) app.dataset.permissions = permissions
    document.body.appendChild(app)
  }

  it('video badge shows PLAY + EXT; GIF badge shows GIF; image shows neither', async () => {
    for (const [item, video, gif] of [
      [VIDEO_ITEM, true, false],
      [TYPE_FALLBACK_VIDEO, true, false],
      [GIF_ITEM, false, true],
      [FEW_TAGS, false, false],
    ] as const) {
      const w = mountGrid([item as GalleryItem])
      await flushPromises()
      const card = w.find('[data-testid="gv2-bento-card"]')
      expect(card.find('[data-testid="gv2-bento-badge-video"]').exists()).toBe(video)
      expect(card.find('[data-testid="gv2-bento-badge-gif"]').exists()).toBe(gif)
      if (item === VIDEO_ITEM) expect(card.find('[data-testid="gv2-bento-badge-video"]').text()).toContain('MP4')
      w.unmount()
    }
  })

  /* D-OVERLAY-CUT + D-PILL-CUT regression guard: pure viewer — badges +
   * fname + thumb stay, overlay/open/pill nodes must NOT exist under any
   * perm. W5-7 adds ONE minimal corner device icon (gv2-download): not an
   * overlay resurrection (no Open, no panel, no focus layer). */

  it('card renders badges + fname + thumb + device icon AND has no overlay/open/pill nodes', async () => {
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    const card = w.find('[data-testid="gv2-bento-card"]')
    expect(card.find('[data-testid="gv2-bento-overlay"]').exists()).toBe(false)
    expect(card.find('[data-testid="gv2-bento-open"]').exists()).toBe(false)
    expect(card.find('[data-testid="gv2-bento-download"]').exists()).toBe(false)
    expect(card.find('[data-testid="gv2-download"]').exists()).toBe(true)
    expect(card.find('[data-testid="gv2-download"]').attributes('href')).toBe(
      '/api/media?path=' + encodeURIComponent(FEW_TAGS.path),
    )
    expect(card.find('[data-testid="gv2-bento-retag"]').exists()).toBe(false)
    expect(card.find('[data-testid="gv2-bento-has-tags"]').exists()).toBe(false)
    expect(V2BentoCardSource).not.toContain('gv2-bento-overlay')
    expect(V2BentoCardSource).not.toContain('gv2-bento-open')
    expect(V2BentoCardSource).not.toContain('gv2-bento-download')
    expect(V2BentoCardSource).toContain('gv2-download')
    expect(V2BentoCardSource).not.toMatch(/retag/i)
    expect(card.find('[data-testid="gv2-bento-main"]').exists()).toBe(true)
    expect(card.find('[data-testid="gv2-bento-fname"]').exists()).toBe(true)
    w.unmount()
  })

  it('card click opens once', async () => {
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    await w.find('[data-testid="gv2-bento-card"]').trigger('click')
    await flushPromises()
    expect(w.emitted('open')).toHaveLength(1)
    w.unmount()
  })

  it('device icon present when the download perm is granted (preset ON)', async () => {
    setShellApp('user', '{"view":true,"download":true}')
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv2-bento-overlay"]').exists()).toBe(false)
    w.unmount()
    setShellApp(null, null)
  })

  it('device icon present when the download perm is denied (preset governs, not the perm)', async () => {
    setShellApp('user', '{"view":true,"download":false}')
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    expect(w.find('[data-testid="gv2-bento-overlay"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-bento-open"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(true)
    w.unmount()
    setShellApp(null, null)
  })

  it('device icon hidden when the preset is OFF for the role', async () => {
    setShellApp('user', null)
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
    const w = mountGrid([FEW_TAGS])
    await flushPromises()
    expect(w.find('[data-testid="gv2-download"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv2-bento-overlay"]').exists()).toBe(false)
    w.unmount()
    setShellApp(null, null)
  })

  it('no overlay CSS hooks remain (no hover pin, no focus pin, no pin state)', () => {
    expect(V2BentoCardSource).not.toContain('gv2-bento-overlay')
    expect(V2BentoCardSource).not.toContain('gv2-bento-action')
    expect(V2BentoCardSource).not.toContain(':focus-within')
    expect(V2BentoCardSource).not.toContain('matchMedia')
    expect(V2BentoCardSource).not.toContain('overlayPinned')
    expect(V2BentoCardSource).not.toContain('hover: none')
  })

  it('card keeps the radius token with no overlay riding it', () => {
    const card = cssBlock(V2BentoCardSource, '.gv2-bento-card')
    expect(card).toContain('var(--gv2-card-radius')
    expect(V2BentoCardSource).not.toMatch(/border-radius\s*:\s*16px/)
  })
})

describe('GalleryV2Bento (T5) — states (W2-4 — v1 FlowGrid.vue:322-330,280-303 port)', () => {
  function mountStates(items: GalleryItem[], extra: Record<string, unknown> = {}) {
    return mount(V2BentoGrid, { props: { items, density: 'M', ...extra }, attachTo: document.body })
  }

  it('loading + empty renders 6 flat skeletons, each role=status', async () => {
    const w = mountStates([], { loading: true })
    await flushPromises()
    const skels = w.findAll('[data-testid="gv2-skeleton"]')
    expect(skels).toHaveLength(6)
    for (const s of skels) {
      expect(s.attributes('role')).toBe('status')
    }
    w.unmount()
  })

  it('loading + items renders cards, zero skeletons', async () => {
    const w = mountStates([FEW_TAGS], { loading: true })
    await flushPromises()
    expect(w.findAll('[data-testid="gv2-skeleton"]')).toHaveLength(0)
    expect(w.findAll('[data-testid="gv2-bento-card"]')).toHaveLength(1)
    w.unmount()
  })

  it('idle + empty renders neither skeletons nor error', async () => {
    const w = mountStates([])
    await flushPromises()
    expect(w.findAll('[data-testid="gv2-skeleton"]')).toHaveLength(0)
    expect(w.find('[data-testid="gv2-error"]').exists()).toBe(false)
    w.unmount()
  })

  it('error renders the amber banner role=alert with message + Retry', async () => {
    const w = mountStates([], { error: 'HTTP 500' })
    await flushPromises()
    const banner = w.find('[data-testid="gv2-error"]')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain('HTTP 500')
    expect(banner.find('[data-testid="gv2-retry"]').exists()).toBe(true)
    w.unmount()
  })

  it('Retry emits retry (view re-requests the same page, no bump)', async () => {
    const w = mountStates([], { error: 'HTTP 500' })
    await flushPromises()
    await w.find('[data-testid="gv2-retry"]').trigger('click')
    await flushPromises()
    expect(w.emitted('retry')).toHaveLength(1)
    w.unmount()
  })

  it('skeleton pulses with a reduce-gated animation (T9 contract)', () => {
    const skel = cssBlock(V2BentoGridSource, '.gv2-skeleton')
    expect(skel).toContain('animation')
    expect(V2BentoGridSource).toContain('@keyframes gv2-skeleton-pulse')
    expect(V2BentoGridSource).toContain('@media (prefers-reduced-motion: reduce)')
    expect(V2BentoGridSource).toContain('.gv2-skeleton')
  })
})

describe('GalleryV2Bento (T5) — source contract', () => {
  it('banned identifiers are absent from both new sources', () => {
    for (const src of [V2BentoGridSource, V2BentoCardSource]) {
      expect(src).not.toContain('grid-strict')
      expect(src).not.toMatch(/\bstrict\b/i)
      expect(src).not.toContain('window.innerWidth')
      expect(src).not.toContain('Tailwind')
    }
  })

  it('all testids/classes carry the gv2- prefix (never gv-, never generic)', () => {
    for (const src of [V2BentoGridSource, V2BentoCardSource]) {
      const testids = [...src.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!)
      expect(testids.length).toBeGreaterThan(0)
      for (const id of testids) {
        expect(id.startsWith('gv2-')).toBe(true)
      }
    }
  })
})
