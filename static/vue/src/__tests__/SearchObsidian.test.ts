/**
 * Obsidian styling contract for the Search route.
 *
 * happy-dom has no layout or cascade, so these are SOURCE-LEVEL assertions about
 * declarations and selectors, plus DOM assertions about the route's own `<html>`
 * attribute lifecycle. They guard three properties:
 *  1. Search carries the same `data-gv-theme='obsidian'` attribute as the gallery
 *     (and removes it on unmount), so the shared header and lightbox agree;
 *  2. the search-only layer is scoped to `html[data-gv-theme='obsidian']` AND
 *     search class names (`.cs-*`, `.ss-*`, `.mv-main:has(.cs-container)`), so
 *     the gallery's `.gv-*` and the comics catalog's `.cc-*` never receive it;
 *  3. the search surface is monochrome Obsidian, not indigo / Tailwind / rainbow,
 *     and every new transition sits under a reduced-motion gate.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import SearchView from '../mediavault/views/search/SearchView.vue'
import { cssBlock, declaration } from './galleryCss'
import { resolveShared, resolvedBlock } from './sharedTheme'

const MV = join(import.meta.dirname, '..', 'mediavault')
const SEARCH_DIR = join(MV, 'views', 'search')
const COMPONENTS_DIR = join(MV, 'components')

const STYLE_CSS = readFileSync(join(MV, 'style.css'), 'utf8')
const SEARCH_CSS = readFileSync(join(SEARCH_DIR, 'search-obsidian.css'), 'utf8')
const SEARCH_VIEW = readFileSync(join(SEARCH_DIR, 'SearchView.vue'), 'utf8')

const SEARCH_COMPONENTS = [
  'ContentSearch.vue',
  'ContentSearchCard.vue',
  'ContentSearchJrDialog.vue',
  'ContentSearchPagination.vue',
  'ContentSearchResults.vue',
  'ContentSearchSearchBar.vue',
  'ContentSearchSourceBar.vue',
].map(name => readFileSync(join(COMPONENTS_DIR, name), 'utf8'))
const SAMPLES_COMPONENT = readFileSync(join(SEARCH_DIR, 'SearchSamplesOverlay.vue'), 'utf8')

/** Comments are documentation, not declarations or JS reads. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.gvTheme
})

describe('SearchView · Obsidian theme scope', () => {
  it('sets data-gv-theme="obsidian" on mount and removes it on unmount', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ results: {}, cat_colors: {}, total: 0 }),
    })))
    expect(document.documentElement.dataset.gvTheme).toBeUndefined()

    const wrapper = mount(SearchView, { attachTo: document.body })
    await flushPromises()

    expect(document.documentElement.dataset.gvTheme).toBe('obsidian')
    wrapper.unmount()
    expect(document.documentElement.dataset.gvTheme).toBeUndefined()
  })
})

describe('Obsidian palette · shared tokens and search-only layer', () => {
  it('declares the five Obsidian ramp colours in the shared token block', () => {
    const block = /html\[data-gv-theme='obsidian'\]\s*\{([^}]*)\}/.exec(STYLE_CSS)?.[1] ?? ''
    const resolved = resolvedBlock(STYLE_CSS, "html[data-gv-theme='obsidian']")
    expect(resolved).toContain('--ob-ground: #050506')
    expect(resolved).toContain('--ob-well: #17191d')
    expect(resolved).toContain('--ob-rule: #3b3f46')
    expect(resolved).toContain('--ob-muted: #8a8f98')
    expect(resolved).toContain('--ob-ink: #d8dbe0')
    expect(resolved).toContain('--ob-accent: #d8dbe0')
    expect(resolved).toContain('--ob-accent-ink: #050506')
    // Generic tokens are remapped too, so the shared header and lightbox follow.
    expect(block).toContain('--bg: var(--ob-ground)')
    expect(block).toContain('--surface: var(--ob-well)')
    expect(block).toContain('--accent: var(--ob-accent)')
    // Search's own layer turns the M3 primary token monochrome for its controls.
    expect(SEARCH_CSS).toContain('--v2c-primary: var(--ob-accent)')
  })

  it('loads search-obsidian.css only from SearchView', () => {
    expect(SEARCH_VIEW).toContain("import './search-obsidian.css'")
    expect(SEARCH_CSS).toContain("html[data-gv-theme='obsidian']")
  })

  it('paints the search ground with the same simple radial gradient as the gallery', () => {
    // The `:has(.cs-container)` guard keeps this off the gallery's own .mv-main.
    expect(SEARCH_CSS).toContain("html[data-gv-theme='obsidian'] .mv-main:has(.cs-container)")
    expect(resolveShared(SEARCH_CSS)).toContain(
      'radial-gradient(130% 95% at 50% -10%, #131519 0%, #0a0b0d 46%, #050506 100%)',
    )
  })

  it('scopes every search rule to the obsidian attribute plus a search class', () => {
    // Every rule prelude (outside comments and @media) must carry the attribute
    // and a search-only class — never a bare .mv-shell / .app-header / .gv-* rule.
    const css = SEARCH_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(m => m[1]!.trim())
      .filter(prelude => !prelude.startsWith('@'))
    expect(rules.length).toBeGreaterThan(20)
    for (const prelude of rules) {
      for (const selector of prelude.split(',').map(s => s.trim())) {
        expect(selector, `unscoped rule: ${selector}`).toContain("html[data-gv-theme='obsidian']")
        expect(selector, `rule escapes search: ${selector}`).toMatch(/\.(cs-|ss-)/)
      }
    }
  })

  it('is monochrome: no indigo accent, no Tailwind utilities, no rainbow skeleton', () => {
    const css = withoutComments(SEARCH_CSS)
    expect(css).not.toContain('#6366f1')
    expect(css).not.toContain('rainbow')
    expect(css).not.toContain('prefers-color-scheme')
    // No backdrop-filter except explicit `none` on the old badge/dialog rules.
    for (const decl of css.matchAll(/backdrop-filter\s*:\s*([^;]+)/g)) {
      expect(decl[1]!.trim()).toBe('none')
    }
    // The one Tailwind utility that used to sit on the error line is gone.
    for (const src of [...SEARCH_COMPONENTS, SAMPLES_COMPONENT]) {
      expect(withoutComments(src)).not.toMatch(/class="[^"]*\btext-red-\d+\b/)
    }
  })

  it('keeps distinct AI degree badge colours under Obsidian (not flattened to scrim)', () => {
    const css = withoutComments(SEARCH_CSS)
    const generic = cssBlock(css, "html[data-gv-theme='obsidian'] .cs-ai-badge")
    // The generic rule must not paint a background that wipes the degree colours.
    expect(declaration(generic, 'background')).toBeNull()

    const generated = cssBlock(css, "html[data-gv-theme='obsidian'] .cs-ai-badge.cs-ai-badge--generated")
    const assisted = cssBlock(css, "html[data-gv-theme='obsidian'] .cs-ai-badge.cs-ai-badge--assisted")
    const both = cssBlock(css, "html[data-gv-theme='obsidian'] .cs-ai-badge.cs-ai-badge--both")

    const backgrounds = [generated, assisted, both].map(rule => declaration(rule, 'background'))
    const borders = [generated, assisted, both].map(rule => declaration(rule, 'border-color'))
    for (const value of backgrounds) expect(value, 'missing degree background').toBeTruthy()
    for (const value of borders) expect(value, 'missing degree border').toBeTruthy()
    expect(new Set(backgrounds).size, 'degree backgrounds must be distinct').toBe(3)
    expect(new Set(borders).size, 'degree borders must be distinct').toBe(3)

    // red = generated, blue = assisted, purple = both
    const [gen, ass, bt] = [generated, assisted, both].map(rule => resolveShared(rule ?? ''))
    expect(gen).toMatch(/rgba\(220,\s*38,\s*38/)
    expect(ass).toMatch(/rgba\(37,\s*99,\s*235/)
    expect(bt).toMatch(/rgba\(126,\s*34,\s*206/)
    expect(resolveShared(declaration(generated, 'color') ?? '')).toBe('#ffffff')
  })

  it('never sniffs window.innerWidth in the search subtree', () => {
    for (const src of [...SEARCH_COMPONENTS, SAMPLES_COMPONENT, SEARCH_VIEW, SEARCH_CSS]) {
      expect(withoutComments(src)).not.toContain('innerWidth')
    }
  })

  it('gates every transition/animation it introduces behind reduced-motion', () => {
    expect(SEARCH_CSS).toContain('@media (prefers-reduced-motion: reduce)')
    const gate = SEARCH_CSS.slice(SEARCH_CSS.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(gate).toContain('transition: none')
    expect(gate).toContain('animation: none')
    // The search components and the inline samples panel all keep their own gate.
    for (const name of [
      'ContentSearch.vue',
      'ContentSearchCard.vue',
      'ContentSearchSearchBar.vue',
      'ContentSearchSourceBar.vue',
      'ContentSearchPagination.vue',
      'ContentSearchJrDialog.vue',
    ]) {
      expect(readFileSync(join(COMPONENTS_DIR, name), 'utf8')).toContain(
        '@media (prefers-reduced-motion: reduce)',
      )
    }
    expect(SAMPLES_COMPONENT).toContain('@media (prefers-reduced-motion: reduce)')
  })
})
