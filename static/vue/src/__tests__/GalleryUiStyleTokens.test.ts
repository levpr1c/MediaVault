/**
 * PORTED 2026-10-11 from `gallery-mockup/src/styles/tokens.spec.ts`.
 *
 * Fidelity baseline for the token layer the ported gallery reads.
 *
 * ── WHAT CHANGED, AND WHY IT IS NOT A COPY ───────────────────────────────────
 * The mockup's spec was a VERBATIM-copy guard: it embedded `tokens.css`'s six
 * `@font-face` blocks, its `:root`, its `[data-theme='light']`, its reset, its
 * scrollbar, its grain and its reduced-motion block as literal strings, and
 * asserted each was byte-identical to a transcription from two reference files.
 *
 * `styles/tokens.css` was DELIBERATELY NOT COPIED into this build. There is no
 * second token layer: `mediavault/style.css` IS the layer, it is per-build and
 * hand-rolled, and `static/vue/AGENTS.md` is explicit that a token NAME is never
 * portable between builds and that the layer is frozen — "ADD tokens, never
 * rename or delete". A copy of the mockup's baselines would therefore assert the
 * existence of a file that must not exist.
 *
 * So the SHAPE of the guard is kept and the SUBJECT is the live layer:
 *  1. every `--v2c-*` token `ui/` reads exists in `:root`;
 *  2. every COLOUR token it reads has a light override, so the gallery reads in
 *     BOTH themes — the property the mockup's `[data-theme='light']` baseline
 *     existed to protect;
 *  3. the light block stays a COLOURS-ONLY override, so it can never fork a
 *     radius, a transition, a font or a status colour;
 *  4. the two families the owner chose (Medeo Sans body, Unbounded headings)
 *     stay bound where the owner bound them.
 *
 * Existence, identity and ORDER are owned by `MediaVaultTokens.test.ts`,
 * contrast by `MediaVaultLightContrast.test.ts`, and the font IMPORTS by
 * `MediaVaultFonts.test.ts`. This file is the gallery's half: what THIS subtree
 * resolves. Overlap is deliberate where the two answers must not disagree.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { cssBlock, readUiDir, stripComments } from './galleryCss'
import { resolvedHex } from './sharedTheme'

const styleCss = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')
const dark = stripComments(cssBlock(styleCss, ':root'))
const light = stripComments(cssBlock(styleCss, '[data-theme="light"]'))

/** Every `--name` declared in a block, in order, duplicates included. */
function declaredIn(block: string): string[] {
  return [...block.matchAll(/(?:^|[;{}\s])(--[\w-]+)\s*:/g)].map((m) => m[1] as string)
}

/** Every `var(--name)` read by the ported `ui/` tree, comments stripped. */
function readByUi(): Set<string> {
  const reads = new Set<string>()
  for (const src of readUiDir().values()) {
    for (const m of stripComments(src).matchAll(/var\(\s*(--[\w-]+)/g)) reads.add(m[1] as string)
  }
  return reads
}

const UI_READS = readByUi()

/**
 * `--name` reads that `ui/` resolves from the APP layer rather than from itself.
 *
 * The three view-owned tokens are excluded because they deliberately are NOT in
 * the app layer — including them here would fail the very rule the last describe
 * states, so they are named in one place and shared by both halves.
 */
const VIEW_OWNED = new Set(['--v2c-state-hover', '--ease-out', '--focus-ring'])

function appLayerReads(prefix = '--v2c-'): string[] {
  return [...UI_READS].filter((name) => name.startsWith(prefix) && !VIEW_OWNED.has(name)).sort()
}

describe('mediavault style.css · the dark block is the base', () => {
  it('declares every --v2c-* token ui/ reads', () => {
    const declared = new Set(declaredIn(dark))
    const missing = appLayerReads().filter((name) => !declared.has(name))
    expect(missing, `ui/ reads these and :root declares none: ${missing.join(', ')}`).toEqual([])
  })

  it('ships exactly the ten-token M3 scale plus its light counterparts', () => {
    // MEASURED, not a wish list: the scale is frozen and this pins its SIZE, so a
    // ninth `--v2c-*` family appearing is a deliberate edit rather than a typo.
    const v2c = declaredIn(dark).filter((n) => n.startsWith('--v2c-'))
    expect(new Set(v2c).size).toBe(10)
    expect(new Set(declaredIn(light).filter((n) => n.startsWith('--v2c-'))).size).toBe(10)
  })

  it('dark is the DEFAULT: the light block is declared after :root, not gated on a media query', () => {
    // `prefers-color-scheme` is banned in every build of this project. The light
    // theme is opt-in via `[data-theme="light"]` and persisted by `POST /api/theme`.
    expect(styleCss).not.toMatch(/prefers-color-scheme/)
    expect(styleCss.indexOf(':root')).toBeLessThan(styleCss.indexOf('[data-theme="light"]'))
  })
})

describe('mediavault style.css · every colour the gallery reads follows the theme', () => {
  it('every --v2c-* the gallery reads has a light override', () => {
    const inLight = new Set(declaredIn(light))
    const missing = appLayerReads().filter((name) => !inLight.has(name))
    expect(
      missing,
      `these resolve in dark and NOTHING in light, so the gallery half-disappears: ${missing.join(', ')}`,
    ).toEqual([])
  })

  it('--v2c-primary is the one that carries the light value, and it is indigo in both', () => {
    // `static/vue/AGENTS.md`: `--v2c-primary` is the ONE `--v2c-*` with a light
    // override (`style.css:151-163`), chosen so the gallery's hairline follows the
    // theme instead of drifting. Reversing the pair silently kills that.
    expect(resolvedHex(styleCss, ':root', '--v2c-primary', 'dark')).toBe('#6366f1')
    expect(resolvedHex(styleCss, '[data-theme="light"]', '--v2c-primary', 'light')).toBe('#4338ca')
  })
})

describe('mediavault style.css · the light block stays a COLOURS-ONLY override', () => {
  it('overrides no radius, transition, font or status colour', () => {
    // The mockup's equivalent row named the four app accents, `--radius-*` and
    // `--ease-*`. Here the families are this build's, and the reason is the same:
    // a light block that restates a radius or an easing is a second answer to a
    // question the dark block already answered.
    const families = ['radius', 'transition', 'theme-transition', 'font', 'pt-']
    const offenders = declaredIn(light).filter((name) =>
      families.some((family) => name === family || name.startsWith(`--${family}`)),
    )
    expect(offenders, `light must not restyle: ${offenders.join(', ')}`).toEqual([])
  })

  it('records the tokens that deliberately have NO light override', () => {
    // A SNAPSHOT, and saying so is the point: the list is long, it is known, and
    // it is the honest state of a theme-neutral layer. A change here is a
    // decision somebody makes, not drift nobody notices.
    //
    // 2026-11-09: the five `--pt-*` status colours left the dark block — their
    // ONLY reader in the tree is `admin/components/SourceTestBar.vue`, which is
    // another bundle, so in this build they were declared and never read (see
    // the note where they used to sit in `mediavault/style.css`).
    const inLight = new Set(declaredIn(light))
    const themeNeutral = declaredIn(dark).filter((name) => !inLight.has(name))
    expect(themeNeutral).toEqual([
      '--transition',
      '--theme-transition',
      '--danger',
      '--success',
      '--warning',
      '--radius',
      '--font',
      '--font-display',
      '--radius-chip',
      '--radius-sm',
      '--radius-md',
      '--radius-lg',
      '--radius-xl',
    ])
  })
})

describe('mediavault style.css · the owner\'s two-family decision', () => {
  it('body is Medeo Sans and display is Unbounded FIRST', () => {
    // Owner decision 2026-10-08, ratified and pinned by `MediaVaultFonts.test.ts`.
    // Asserted here as well because the gallery is the one subtree that must NOT
    // carry its own stack: reversing the display order silently kills the heading
    // hierarchy everywhere at once.
    const font = /--font\s*:\s*([^;]+)/.exec(dark)?.[1]?.trim() ?? ''
    expect(font).toContain('Medeo Sans')
    expect(font).not.toMatch(/unbounded/i)

    const display = /--font-display\s*:\s*([^;]+)/.exec(dark)?.[1]?.trim() ?? ''
    const stack = display.split(',').map((p) => p.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
    expect(stack[0]).toBe('Unbounded')
    expect(stack.indexOf('Medeo Sans')).toBeGreaterThan(stack.indexOf('Unbounded'))
  })

  it('the gallery reads both tokens through the fallback-literal contract', () => {
    // A bare `var(--x)` is CYCLIC if `--x` is ever removed from `:root`, which is
    // guaranteed-invalid, and the browser drops the whole declaration. Every read
    // of a font token in `ui/` therefore carries its own literal.
    for (const src of readUiDir().values()) {
      for (const m of stripComments(src).matchAll(/var\(--font(?:-display)?\s*,\s*([^)]+)\)/g)) {
        expect(m[1].trim(), `a font read with no fallback literal: var(--font, )`).not.toBe('')
      }
    }
    // …and the view binds the body stack once, for the whole subtree, rather than
    // eighteen files each writing their own.
    const view = stripComments(readUiDir().get('GalleryView.vue') ?? '')
    expect(view).toMatch(/font-family:\s*var\(--font\s*,/)
  })
})

describe('mediavault style.css · the layer is frozen for the gallery', () => {
  it('ui/ declares no token of its own except the three the layer does not own', () => {
    // The sanctioned escape hatch, and only this one: `ui/GalleryView.vue` supplies
    // `--v2c-state-hover`, `--ease-out` and `--focus-ring`, because a grep for all
    // three in `style.css` returns nothing. Any FOURTH view-local declaration is a
    // token this build's layer should own instead.
    const view = stripComments(readUiDir().get('GalleryView.vue') ?? '')
    const viewDeclares = new Set(
      [...view.matchAll(/(?:^|[;{}\s])(--[\w-]+)\s*:/g)].map((m) => m[1] as string),
    )
    const extra = [...viewDeclares].filter((name) => !VIEW_OWNED.has(name))
    expect(extra, `ui/GalleryView.vue declares tokens it should not: ${extra.join(', ')}`).toEqual([])
  })

  it('and none of the three has quietly landed in the app layer', () => {
    // Two answers to the same question is the defect `--v2c-accent` was removed for.
    const declared = new Set(declaredIn(dark))
    for (const name of ['--v2c-state-hover', '--ease-out', '--focus-ring']) {
      expect(declared.has(name), `${name} must stay view-local`).toBe(false)
    }
  })
})
