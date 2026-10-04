import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import i18n from '../i18n'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
import V2MasonryGridSource from '../mediavault/views/gallery-v2/V2MasonryGrid.vue?raw'
import V2CardSource from '../mediavault/views/gallery-v2/V2Card.vue?raw'
import V2BentoGridSource from '../mediavault/views/gallery-v2/V2BentoGrid.vue?raw'
import V2BentoCardSource from '../mediavault/views/gallery-v2/V2BentoCard.vue?raw'
import V2ToolbarSource from '../mediavault/views/gallery-v2/V2Toolbar.vue?raw'
import V2SidebarSource from '../mediavault/views/gallery-v2/V2Sidebar.vue?raw'
/* Правила оболочки вынесены в gv2Shell.css (нативный <style scoped src>),
 * а Vitest обнуляет css-импорты до ?raw — читаем файл через fs, как уже
 * делает GalleryV2Sidebar.test.ts для V2Sidebar.vue. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)

/* Dark v2c anchors (static/vue/src/mediavault/style.css:71-80 :root).
 * ?raw on .css resolves empty under vitest, so the dark side is pinned
 * here as literals with the exact source line for re-sync. */

/* T9 motion/theme/icon audit — gallery-v2 only.
 * Quote: "Settings-driven data-theme (no OS query, no toggle);
 * reduce gate on every new animation; phosphor-only audit".
 * Idioms: cssBlock() raw-string asserts + SFC source-contract scans
 * (GalleryVueView.test.ts / GalleryV2Toolbar.test.ts precedent). */

config.global.plugins = [i18n]

const mockFetch = vi.hoisted(() => vi.fn())

const V2_SOURCES: Record<string, string> = {
  'gv2Shell.css': ShellCss,
  'GalleryV2View.vue': GalleryV2ViewSource,
  'V2MasonryGrid.vue': V2MasonryGridSource,
  'V2Card.vue': V2CardSource,
  'V2BentoGrid.vue': V2BentoGridSource,
  'V2BentoCard.vue': V2BentoCardSource,
  'V2Toolbar.vue': V2ToolbarSource,
  'V2Sidebar.vue': V2SidebarSource,
}

/** Extract a CSS rule block body by selector (GalleryVueView.test.ts idiom). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** Bodies of every `@media (prefers-reduced-motion: reduce)` block (brace-counted). */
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

/** Remove reduce blocks so only LIVE motion declarations remain. */
function withoutReduceBlocks(source: string): string {
  let out = ''
  let rest = source
  const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g
  let m: RegExpExecArray | null
  let last = 0
  while ((m = re.exec(rest)) !== null) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < rest.length && depth > 0) {
      const ch = rest.charAt(i)
      if (ch === '{') depth += 1
      else if (ch === '}') depth -= 1
      i += 1
    }
    out += rest.slice(last, m.index)
    rest = rest.slice(i)
    re.lastIndex = 0
    last = 0
  }
  return out + rest
}

/** LIVE transition/animation declarations outside reduce gates. */
function liveMotionDecls(source: string): string[] {
  const clean = withoutReduceBlocks(stripComments(source))
  return clean.match(/(?:transition|animation)\s*:\s*[^;]+;/g) ?? []
}

/* Mockup light tokens (.lavish/gallery-v3.html:34-45) expected inside the
 * v2-scoped `html[data-theme="light"] .gv2` block. */
const LIGHT_TOKENS: Record<string, string> = {
  '--accent': '#4f46e5',
  '--accent-hover': '#7c3aed',
  '--fg': '#1c1c33',
  '--fg-dim': '#62627f',
  '--glass-bg': 'rgba(255, 255, 255, 0.55)',
  '--glass-border': 'rgba(255, 255, 255, 0.75)',
  '--input-bg': 'rgba(30, 30, 60, 0.05)',
  '--input-border': 'rgba(30, 30, 60, 0.12)',
  '--surface2': 'rgba(18, 18, 36, 0.06)',
  '--surface3': 'rgba(18, 18, 36, 0.10)',
  '--bg': 'linear-gradient(160deg, #eef1fb 0%, #dde2f4 100%)',
  '--v2c-bg': '#f5f5fa',
  '--v2c-surface': '#ffffff',
  '--v2c-surface-container': '#eef0fa',
  '--v2c-surface-container-high': '#e2e5f5',
  '--v2c-on-surface': '#1c1c33',
  '--v2c-on-surface-variant': '#62627f',
  '--v2c-on-primary-container': '#2f31a8',
  '--v2c-shadow': 'rgba(90, 100, 180, 0.25)',
  '--v2c-primary-container': 'rgba(99, 102, 241, 0.12)',
}

/* Dark v2c anchors (style.css:71-80) — every light token above must flip
 * vs these, except --v2c-primary-container which the mockup keeps. */
const DARK_TOKENS: Record<string, string> = {
  '--v2c-bg': '#0f1119',
  '--v2c-surface': '#1a1c26',
  '--v2c-surface-container': '#1e2030',
  '--v2c-surface-container-high': '#262836',
  '--v2c-on-surface': '#e2e3ee',
  '--v2c-on-surface-variant': '#9395a6',
  '--v2c-on-primary-container': '#d6d7ff',
  '--v2c-shadow': 'rgba(0,0,0,0.45)',
  '--v2c-primary-container': 'rgba(99,102,241,0.12)',
}
const MOCKUP_GLYPHS = ['▦', '⬒', '☼', '⌂', '←', '→', '✕']

const EMOJI_RE =
  /[←-⇿⌀-⏿■-◿☀-➿⬁-⯿]|\p{Extended_Pictographic}/u

const FORBIDDEN_ICON_LIBS = [
  'primeicons',
  'primevue',
  'lucide',
  'heroicons',
  '@mdi',
  'feather-icons',
  'boxicons',
]

function mountView(): VueWrapper {
  return mount(GalleryV2View, { attachTo: document.body })
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
  vi.stubGlobal('fetch', mockFetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
})

describe('GalleryV2Motion — reduce gate on every new animation', () => {
  it('the view shell owns ONE reduce-gate block setting animation + transition to none', () => {
    const bodies = reduceBodies(ShellCss)
    expect(bodies.length).toBe(1)
    const gate = bodies[0]!
    expect(gate).toContain('animation: none')
    expect(gate).toContain('transition: none')
  })

  it('the ONE gate names every animated selector shipped in T3–T5/T7 + W2-4', () => {
    const gate = reduceBodies(ShellCss).join('\n')
    for (const sel of [
      '.gv2-side-search',
      '.gv2-tagrow',
      '.gv2-seg',
      '.gv2-pill',
      '.gv2-card',
      '.gv2-bento-bg',
      '.gv2-grid-masonry',
      '.gv2-grid-bento',
      /* W2-4: the skeleton pulse lives in the grids (per-file gated too),
       * and the ONE view gate covers it for the composed tree. */
      '.gv2-skeleton',
      '.gv2-empty-cta',
    ]) {
      expect(gate).toContain(sel)
    }
  })

  it('V2Sidebar reduce gate covers both shipped transitions with none', () => {
    const gate = reduceBodies(V2SidebarSource).join('\n')
    expect(gate).toContain('.gv2-tagrow')
    expect(gate).toContain('.gv2-side-search')
    expect(gate).toContain('transition: none')
    expect(gate).toContain('animation: none')
  })

  it('V2Toolbar reduce gate sets both animation and transition to none', () => {
    const gate = reduceBodies(V2ToolbarSource).join('\n')
    expect(gate).toContain('animation: none')
    expect(gate).toContain('transition: none')
  })

  /* W2-4: the skeleton pulse is the second allowed live motion family
   * (besides the two sidebar transitions). T9 still holds: a pulse decl is
   * allowed ONLY where its own file reduce-gates .gv2-skeleton to none.
   * W5-sidebar-anim: GalleryV2View owns the sidebar open/close slide — the
   * grid column collapse + the panel fade/slide — both named in the ONE
   * view reduce gate, so reduced-motion toggles instantly. */
  it('exhaustive sweep: sidebar open/close transitions + gated skeleton pulse live outside reduce gates', () => {
    const perFile: Record<string, string[]> = {}
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      perFile[name] = liveMotionDecls(src)
    }
    /* V2Sidebar keeps its two hover transitions; GalleryV2View owns the
     * sidebar open/close slide (grid column collapse + panel fade/slide). */
    expect(perFile['V2Sidebar.vue']!.length).toBe(2)
    const viewDecls = perFile['gv2Shell.css']!
    expect(viewDecls.length).toBe(2)
    expect(viewDecls.join(' | ')).toContain('grid-template-columns')
    expect(viewDecls.join(' | ')).toContain('opacity')
    for (const [name, decls] of Object.entries(perFile)) {
      if (name === 'V2Sidebar.vue' || name === 'gv2Shell.css') continue
      const pulse = decls.filter((d) => d.includes('gv2-skeleton-pulse'))
      const rest = decls.filter((d) => !d.includes('gv2-skeleton-pulse'))
      expect(`${name}: ${rest.join(' | ')}`).toBe(`${name}: `)
      if (pulse.length > 0) {
        const gate = reduceBodies(V2_SOURCES[name]!).join('\n')
        expect(gate).toContain('.gv2-skeleton')
        expect(gate).toContain('animation: none')
      }
    }
    /* Pulse ships in exactly the two grids (masonry fan-out + bento flat),
     * one live decl each — nowhere else. */
    expect(perFile['V2MasonryGrid.vue']!.filter((d) => d.includes('gv2-skeleton-pulse'))).toHaveLength(1)
    expect(perFile['V2BentoGrid.vue']!.filter((d) => d.includes('gv2-skeleton-pulse'))).toHaveLength(1)
  })
})

describe('GalleryV2Motion — settings-driven data-theme, no OS query, no toggle', () => {
  it('data-theme="light" block carries the mockup light token values', () => {
    const block = cssBlock(ShellCss, 'html[data-theme="light"] .gv2')
    expect(block.length).toBeGreaterThan(0)
    for (const [name, value] of Object.entries(LIGHT_TOKENS)) {
      expect(block).toContain(`${name}: ${value}`)
    }
  })

  it('light tokens flip vs dark :root values (primary-container stays put per mockup)', () => {
    for (const [name, light] of Object.entries(LIGHT_TOKENS)) {
      const dark = DARK_TOKENS[name]
      if (dark === undefined) continue
      const norm = (v: string): string => v.replace(/\s+/g, '')
      if (name === '--v2c-primary-container') {
        expect(norm(light)).toBe(norm(dark))
      } else {
        expect(norm(light)).not.toBe(norm(dark))
      }
    }
  })

  it('no prefers-color-scheme / color-scheme / matchMedia in any new source', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      expect(src, name).not.toContain('prefers-color-scheme')
      expect(src, name).not.toContain('color-scheme')
      expect(src, name).not.toContain('matchMedia')
    }
  })

  it('no theme toggle button or theme-writer API in any new source', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      expect(src, name).not.toContain('gv2-theme')
      expect(src, name).not.toContain('toggleTheme')
      expect(src, name).not.toContain('setTheme')
      expect(src, name).not.toContain('themeBtn')
    }
  })

  it('theme follows documentElement.dataset.theme toggles without reload', async () => {
    document.documentElement.dataset.theme = 'dark'
    const w = mountView()
    await flushPromises()
    const root = w.find('[data-testid="gv2-root"]').element
    document.documentElement.dataset.theme = 'light'
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(w.find('[data-testid="gv2-root"]').element).toBe(root)
    document.documentElement.dataset.theme = 'dark'
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(w.find('[data-testid="gv2-root"]').element).toBe(root)
    w.unmount()
  })
})

describe('GalleryV2Motion — phosphor-only icon audit', () => {
  it('zero emoji in every new source', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      expect(EMOJI_RE.test(src), name).toBe(false)
    }
  })

  it('mockup demo glyphs are gone (phosphor components instead)', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      for (const glyph of MOCKUP_GLYPHS) {
        expect(src, `${name} contains ${glyph}`).not.toContain(glyph)
      }
    }
  })

  it('no non-phosphor icon library imports in any new source', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      for (const lib of FORBIDDEN_ICON_LIBS) {
        expect(src, `${name} imports ${lib}`).not.toContain(lib)
      }
    }
  })

  it('every Ph* component resolves to @phosphor-icons/vue', () => {
    for (const [name, src] of Object.entries(V2_SOURCES)) {
      const usesPhosphor = /<Ph[A-Z]\w*/.test(src)
      expect(usesPhosphor, name).toBe(src.includes("from '@phosphor-icons/vue'"))
    }
    // W1-1 (B-01): shell search box deleted with its magnifier — the view
    // keeps only the empty-state icon; canonical search lives in V2Sidebar.
    expect(GalleryV2ViewSource).not.toContain('PhMagnifyingGlass')
    expect(GalleryV2ViewSource).toContain('PhImageBroken')
  })
})
