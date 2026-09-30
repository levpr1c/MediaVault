import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV4View from '../mediavault/views/gallery-v4/GalleryV4View.vue'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'

/* gallery-v4 = THIRD Vue generation. Data/search/sort/lightbox come from the
 * SAME read-only shared store as v1/v2; only the visual layer is new, so this
 * suite is a STATE + SOURCE-CONTRACT suite: mount shapes, the four states,
 * and the design-doc guards (desing-v2.md §8/§9/§13/§14). */
config.global.plugins = [i18n]

const V4_DIR = join(process.cwd(), 'src/mediavault/views/gallery-v4')

/** Every new file, keyed by name (dir missing -> empty, guards still assert). */
function v4Sources(): Record<string, string> {
  let names: string[] = []
  try {
    names = readdirSync(V4_DIR)
  } catch {
    return {}
  }
  const out: Record<string, string> = {}
  for (const n of names) out[n] = readFileSync(join(V4_DIR, n), 'utf8')
  return out
}

const mockFetch = vi.hoisted(() => vi.fn())

const ITEMS: GalleryItem[] = [
  { path: 'gallery/g4-a.jpg', name: 'g4-a.jpg', tags: 'cat, photo', type: 'image', width: 100, height: 200, mtime: 1700000001 },
  { path: 'gallery/g4-b.jpg', name: 'g4-b.jpg', tags: 'bird, photo', type: 'image', width: 300, height: 150, mtime: 1700000002 },
  { path: 'gallery/g4-c.mp4', name: 'g4-c.mp4', tags: '', type: 'video', width: 10, height: 10, mtime: 1700000003 },
]

function stubFetch(payload: { files: GalleryItem[]; total: number }): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: payload.files, total: payload.total, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function stubFetchError(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/api/gallery')) {
      return { ok: false, status: 500, json: async () => ({ error: 'internal_error' }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
}

function mountView(): VueWrapper {
  return mount(GalleryV4View, { attachTo: document.body })
}

async function mountWith(items: GalleryItem[]): Promise<VueWrapper> {
  const w = mountView()
  await flushPromises()
  const store = useGallery()
  store.items = [...items]
  store.total = items.length
  store.pages = 1
  await nextTick()
  return w
}

/** Bodies of every `@media (prefers-reduced-motion: reduce)` block. */
function reduceBodies(source: string): string[] {
  const out: string[] = []
  const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < source.length && depth > 0) {
      const ch = source.charAt(i)
      if (ch === '{') depth += 1
      else if (ch === '}') depth -= 1
      i += 1
    }
    out.push(source.slice(m.index + m[0].length, i - 1))
  }
  return out
}

function stripComments(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Source with every reduce block removed — leaves LIVE motion only. */
function withoutReduceBlocks(source: string): string {
  let out = source
  const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(out)) !== null) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < out.length && depth > 0) {
      const ch = out.charAt(i)
      if (ch === '{') depth += 1
      else if (ch === '}') depth -= 1
      i += 1
    }
    out = out.slice(0, m.index) + out.slice(i)
    re.lastIndex = 0
  }
  return out
}

interface MotionDecl {
  selector: string
  decl: string
}

/** LIVE `transition:` / `animation:` declarations outside reduce gates. */
function liveMotionDecls(source: string): MotionDecl[] {
  const clean = withoutReduceBlocks(stripComments(source))
  const out: MotionDecl[] = []
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2]!
    for (const d of body.match(/(?:transition|animation)\s*:[^;}]+/g) ?? []) {
      out.push({ selector: m[1]!.trim(), decl: d.trim() })
    }
  }
  return out
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  stubFetch({ files: [], total: 0 })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/* ── States ───────────────────────────────────────────────────────────────── */

describe('GalleryV4View — shell + data states', () => {
  it('mounts <main data-testid="gv4-root" class="gv4"> and fetches one page', async () => {
    const w = mountView()
    await flushPromises()
    const root = w.find('[data-testid="gv4-root"]')
    expect(root.exists()).toBe(true)
    expect(root.element.tagName).toBe('MAIN')
    expect(root.classes()).toContain('gv4')
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/gallery'),
      expect.anything(),
    )
    w.unmount()
  })

  it('renders N tiles with data-path + keyboard tabindex for N items', async () => {
    const w = await mountWith(ITEMS)
    const tiles = w.findAll('[data-testid="gv4-tile"]')
    expect(tiles).toHaveLength(ITEMS.length)
    expect(tiles[1]!.attributes('data-path')).toBe('gallery/g4-b.jpg')
    for (const t of tiles) expect(t.attributes('tabindex')).toBe('-1')
    w.unmount()
  })

  it('loading + empty items shows the skeleton fan', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = []
    store.total = 0
    store.loading = true
    await nextTick()
    expect(w.findAll('[data-testid="gv4-skeleton"]').length).toBeGreaterThan(0)
    w.unmount()
  })

  it('loading WITH items shows NO skeleton (desing-v2 §13 — pulse over the grid flickers)', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    store.items = [...ITEMS]
    store.total = ITEMS.length
    store.loading = true
    await nextTick()
    expect(w.findAll('[data-testid="gv4-skeleton"]')).toHaveLength(0)
    expect(w.findAll('[data-testid="gv4-tile"]')).toHaveLength(ITEMS.length)
    w.unmount()
  })

  it('empty {files:[],total:0} shows the empty state and no tiles', async () => {
    const w = mountView()
    await flushPromises()
    const store = useGallery()
    expect(store.items).toHaveLength(0)
    expect(store.total).toBe(0)
    expect(w.find('[data-testid="gv4-empty"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="gv4-tile"]')).toHaveLength(0)
    w.unmount()
  })

  it('error shows the error banner + a retry button', async () => {
    stubFetchError()
    const w = mountView()
    await flushPromises()
    expect(w.find('[data-testid="gv4-error"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv4-retry"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv4-empty"]').exists()).toBe(false)
    w.unmount()
  })

  it('retry re-requests the SAME page (no page bump) and clears the error', async () => {
    stubFetchError()
    const w = mountView()
    await flushPromises()
    const pageBefore = useGallery().page
    const before = mockFetch.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('/api/gallery'),
    ).length
    await w.find('[data-testid="gv4-retry"]').trigger('click')
    await flushPromises()
    const after = mockFetch.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('/api/gallery'),
    )
    expect(after.length).toBe(before + 1)
    expect(String(after[after.length - 1]![0])).toContain(`page=${pageBefore}`)
    expect(useGallery().page).toBe(pageBefore)
    w.unmount()
  })

  it('statusbar interpolates the mv.galleryV4.status line', async () => {
    const w = await mountWith(ITEMS)
    const status = w.find('[data-testid="gv4-status"]')
    expect(status.exists()).toBe(true)
    expect(status.text()).toContain('3')
    w.unmount()
  })
})

/* ── Source guards (desing-v2.md §8 / §9 / §13 / §14) ─────────────────────── */

describe('GalleryV4View — no width sniffing anywhere', () => {
  it('window.innerWidth is absent from the rendered html', async () => {
    const w = await mountWith(ITEMS)
    expect(w.html()).not.toContain('window.innerWidth')
    w.unmount()
  })

  it('window.innerWidth is absent from EVERY new file', () => {
    const sources = v4Sources()
    expect(Object.keys(sources).length).toBeGreaterThan(0)
    for (const [name, src] of Object.entries(sources)) {
      expect(src, `${name} reads window.innerWidth`).not.toContain('window.innerWidth')
    }
  })
})

describe('GalleryV4View — exactly ONE width breakpoint', () => {
  it('every new file together declares exactly one @media (max-width: 900px)', () => {
    const sources = v4Sources()
    let total = 0
    for (const src of Object.values(sources)) {
      total += (src.match(/@media\s*\(max-width/g) ?? []).length
    }
    expect(total).toBe(1)
  })

  it('that single breakpoint is 900px (media query only, never a JS width read)', () => {
    const all = Object.values(v4Sources()).join('\n')
    expect(all).toContain('@media (max-width: 900px)')
  })
})

describe('GalleryV4View — every animation is reduce-gated (desing-v2 §9)', () => {
  it('at least one reduce block neutralises BOTH transition: and animation:', () => {
    const bodies = Object.values(v4Sources()).flatMap((s) => reduceBodies(s))
    expect(bodies.length).toBeGreaterThan(0)
    const both = bodies.filter(
      (b) => b.includes('transition: none') && b.includes('animation: none'),
    )
    expect(both.length).toBeGreaterThan(0)
  })

  it('zero UNGUARDED transition:/animation: lines outside reduce blocks', () => {
    const sources = v4Sources()
    const offenders: string[] = []
    for (const [name, src] of Object.entries(sources)) {
      const gate = reduceBodies(src).join('\n')
      for (const { selector, decl } of liveMotionDecls(src)) {
        // A live motion declaration is guarded iff its own selector is
        // named inside a reduce block of the SAME file.
        if (!gate.includes(selector.split('\n').pop()!.trim())) {
          offenders.push(`${name}: ${selector} { ${decl} }`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('GalleryV4View — gv4- prefix is exclusive', () => {
  it('no gv2- class and no bare gv- class in any new file', () => {
    for (const [name, src] of Object.entries(v4Sources())) {
      expect(src, `${name} uses gv2-`).not.toContain('gv2-')
      expect(src, `${name} uses bare gv-`).not.toContain('gv-')
    }
  })

  it('every rendered class name carries the gv4- prefix (or is the gv4 root)', async () => {
    const w = await mountWith(ITEMS)
    const classes = [...w.html().matchAll(/class="([^"]*)"/g)].flatMap((m) =>
      m[1]!.split(/\s+/).filter(Boolean),
    )
    expect(classes.length).toBeGreaterThan(0)
    for (const c of classes) {
      expect(c === 'gv4' || c.startsWith('gv4-'), `class "${c}" escapes the gv4- namespace`).toBe(true)
    }
    w.unmount()
  })
})

/* Original `:root` declarations of static/vue/src/mediavault/style.css:29-71,
 * pinned name→value BEFORE gallery-v4 (the 30 legacy + --font-display + the
 * 10 --v2c-* the galleries eat + 4 --glass/--input). gallery-v4 is ADDITIVE:
 * every one of these survives byte-identical (desing-v2.md §14 DON'T). */
const ROOT_BEFORE: Record<string, string> = {
  '--bg': '#121212',
  '--surface': '#1e1e1e',
  '--surface2': '#2a2a2a',
  '--surface3': '#383838',
  '--text': '#e0e0e0',
  '--text2': '#999',
  '--accent': '#64b5f6',
  '--accent-hover': '#42a5f5',
  '--border': '#333',
  '--border-light': '#555',
  '--accent-glow': 'rgba(100,181,246,0.12)',
  '--brand': '#34d399',
  '--transition': '0.2s ease',
  '--theme-transition': '.35s ease',
  '--danger': '#ef5350',
  '--success': '#66bb6a',
  '--warning': '#ffc107',
  '--pt-ok': '#22c55e',
  '--pt-err': '#ef4444',
  '--pt-run': '#3b82f6',
  '--pt-idle': '#4b5563',
  '--pt-track': '#374151',
  '--radius': '8px',
  '--font': "'IBM Plex Sans',sans-serif",
  '--font-display': "'Unbounded','IBM Plex Sans',sans-serif",
  '--v2c-primary': '#6366f1',
  '--v2c-primary-container': 'rgba(99,102,241,0.12)',
  '--v2c-bg': '#0f1119',
  '--v2c-surface': '#1a1c26',
  '--v2c-surface-container': '#1e2030',
  '--v2c-surface-container-high': '#262836',
  '--v2c-on-surface': '#e2e3ee',
  '--v2c-on-surface-variant': '#9395a6',
  '--v2c-on-primary-container': '#d6d7ff',
  '--v2c-shadow': 'rgba(0,0,0,0.45)',
  '--glass-bg': 'rgba(24,24,44,0.42)',
  '--glass-border': 'rgba(255,255,255,0.12)',
  '--input-bg': 'rgba(255,255,255,0.06)',
  '--input-border': 'rgba(255,255,255,0.14)',
}

describe('mediavault :root — gallery-v4 is additive only', () => {
  const css = readFileSync(join(process.cwd(), 'src/mediavault/style.css'), 'utf8')

  function rootBlock(): string {
    const m = css.match(/:root\s*\{([^}]*)\}/)
    return m ? m[1]! : ''
  }

  function decls(block: string): Map<string, string> {
    const out = new Map<string, string>()
    for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      out.set(m[1]!, m[2]!.trim())
    }
    return out
  }

  it('every pre-gallery-v4 :root token survives byte-identical', () => {
    const now = decls(rootBlock())
    for (const [name, value] of Object.entries(ROOT_BEFORE)) {
      expect(now.get(name), `${name} was removed or renamed`).toBe(value)
    }
  })

  it('the :root declaration count grew, and only --gv4-* names were added', () => {
    const now = decls(rootBlock())
    expect(now.size).toBeGreaterThan(Object.keys(ROOT_BEFORE).length)
    for (const name of now.keys()) {
      if (name in ROOT_BEFORE) continue
      expect(name, `non-gv4 token ${name} added to :root`).toMatch(/^--gv4-/)
    }
  })

  it('every added --gv4-* token from the design doc exists in :root', () => {
    const now = decls(rootBlock())
    for (const name of [
      '--gv4-bg',
      '--gv4-bg-decor',
      '--gv4-surface',
      '--gv4-surface-2',
      '--gv4-surface-3',
      '--gv4-text',
      '--gv4-text-2',
      '--gv4-border',
      '--gv4-border-light',
      '--gv4-accent',
      '--gv4-accent-hover',
      '--gv4-danger',
      '--gv4-radius-tile',
      '--gv4-radius-control',
      '--gv4-radius-chip',
      '--gv4-shadow-color',
      '--gv4-shadow-sm',
      '--gv4-shadow-md',
      '--gv4-shadow-lg',
      '--gv4-ease-out',
      '--gv4-ease-pop',
      '--gv4-transition',
      '--gv4-theme-transition',
    ]) {
      expect(now.get(name), `${name} missing from :root`).toBeTruthy()
    }
  })

  it('the light block overrides COLOUR only — no radius/shadow/easing/duration', () => {
    const m = css.match(/\[data-theme="light"\]\s*\{([^}]*)\}/g)
    expect(m, 'mediavault style.css lost its light theme block').not.toBeNull()
    const light = m![m!.length - 1]!
    for (const forbidden of [
      '--gv4-radius-tile',
      '--gv4-radius-control',
      '--gv4-radius-chip',
      '--gv4-shadow-sm',
      '--gv4-shadow-md',
      '--gv4-shadow-lg',
      '--gv4-ease-out',
      '--gv4-ease-pop',
      '--gv4-transition',
      '--gv4-theme-transition',
    ]) {
      expect(light, `light block must not override ${forbidden}`).not.toContain(forbidden)
    }
    for (const colour of [
      '--gv4-bg:',
      '--gv4-surface:',
      '--gv4-surface-2:',
      '--gv4-surface-3:',
      '--gv4-text:',
      '--gv4-text-2:',
      '--gv4-border:',
      '--gv4-border-light:',
      '--gv4-accent:',
      '--gv4-accent-hover:',
      '--gv4-danger:',
      '--gv4-shadow-color:',
    ]) {
      expect(light, `light block must override ${colour}`).toContain(colour)
    }
  })

  it('light theme is declared AFTER :root (same specificity, source order wins)', () => {
    expect(css.indexOf(':root {')).toBeGreaterThan(-1)
    expect(css.indexOf('[data-theme="light"] {')).toBeGreaterThan(css.indexOf(':root {'))
  })

  it('every --gv4-* token the design doc mandates is CONSUMED by a v4 file', () => {
    /* A defined-but-unreferenced token is exactly the name drift the design
     * doc closes: --gv4-bg-decor shipped in :root with no consumer. */
    const all = Object.values(v4Sources()).join('\n')
    for (const name of [
      '--gv4-bg',
      '--gv4-bg-decor',
      '--gv4-surface-2',
      '--gv4-surface-3',
      '--gv4-text',
      '--gv4-text-2',
      '--gv4-border-light',
      '--gv4-accent-hover',
      '--gv4-danger',
      '--gv4-radius-tile',
      '--gv4-radius-control',
      '--gv4-radius-chip',
      '--gv4-shadow-sm',
      '--gv4-shadow-md',
      '--gv4-shadow-lg',
      '--gv4-ease-out',
      '--gv4-ease-pop',
      '--gv4-transition',
      '--gv4-theme-transition',
    ]) {
      expect(all, `${name} is defined in :root but consumed nowhere`).toContain(`var(${name})`)
    }
  })

  it('no prefers-color-scheme and no Tailwind directive in the v4 token layer', () => {
    const added = [...decls(rootBlock()).keys()].filter((n) => n.startsWith('--gv4-'))
    expect(added.length).toBeGreaterThan(0)
    expect(css).not.toContain('prefers-color-scheme')
    expect(css).not.toContain('@tailwind')
    expect(css).not.toContain('@import "tailwindcss"')
  })
})
