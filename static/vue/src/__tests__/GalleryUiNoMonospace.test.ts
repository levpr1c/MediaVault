import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * GUARD B — there is no monospace face in this build, and the
 * gallery therefore has no monospace surface.
 *
 * THE DEFECT. `ui/GalleryEmptyState.css` transcribed the mockup's
 * `.gv-empty__query { font-family: ui-monospace, monospace }`. It
 * was the ONE hardcoded stack in the ported gallery with no token
 * behind it, and the owner named it: «сделай чтобы они ставили ibm
 * plex шрифты» (2026-10-11).
 *
 * WHY IT WAS WRONG, in three measured steps rather than taste:
 *
 *   1. NO SURFACE. `ui-monospace` was the mockup's way of saying
 *      "this is a literal, not prose". There is no code view in
 *      this gallery — no file ID, no byte string, no diff. The one
 *      rule that used it renders a SEARCH QUERY the reader typed
 *      (`GalleryEmptyState.vue:95-101`).
 *
 *   2. NO FONT. MediaVault loads exactly two families:
 *      `@ibm/plex-sans` (`style.css:7`) and `@fontsource/unbounded`
 *      at 400/600/700 (`:15-17`). NO monospace face at all, and no
 *      `@font-face` in any build that would supply one. `ui-monospace`
 *      is a UA keyword, not a family name, so that single line
 *      rendered in whatever font the operating system happened to
 *      pick — a THIRD family, on ONE line of ONE state, that no
 *      other screen in the app shows.
 *
 *   3. REDUNDANT. The distinction `mono` was carrying is already
 *      carried by that rule's own `color: var(--v2c-primary)` — it
 *      is the only coloured element in the empty-state body.
 *
 * This suite asserts the DECLARATION is gone. The literal string
 * survives in the file, inside the WHY paragraph that records the
 * removal — the same house pattern `GalleryPortTokensAndBackground
 * .test.ts:98-101` exists to handle, and for the same reason: these
 * files are comment-dense by rule, and a rule can only be asserted
 * on once the prose describing it is out of the way.
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')
const MV_DIR = join(__dirname, '..', 'mediavault')

/** Block comments removed, LINE COUNT PRESERVED — see Guard A for why. */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

const files = readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
const sources = new Map(files.map((f) => [f, declarationsOnly(readFileSync(join(UI_DIR, f), 'utf8'))]))

/**
 * Every family name this build can actually ask the browser for.
 *
 * Read from the DECLARED FONT TOKENS rather than from `@import` lines or
 * `@font-face`. Both of those were tried and both are wrong here: this build has
 * no `@font-face` rule of its own (Vite inlines the `@fontsource` CSS at build
 * time), and an npm PACKAGE STEM is not a FAMILY NAME — `@ibm/plex-sans` stems to
 * `plex-sans`, not to the `IBM Plex Sans` that `style.css:66` actually declares.
 * Matching on stems would have reported a set of names the browser has never heard
 * of and passed every assertion over it vacuously.
 *
 * `--font` and `--font-display` are the only two stacks in the layer, so the
 * families a reader can be shown are exactly the ones named in them.
 */
function declaredFamilies(): Set<string> {
  const out = new Set<string>()
  const style = readFileSync(join(MV_DIR, 'style.css'), 'utf8')
  for (const token of ['font', 'font-display']) {
    const decl = style.match(new RegExp(`--${token}:([^;]*);`))
    expect(decl, `--${token} is not declared in mediavault/style.css`).not.toBeNull()
    for (const part of decl![1]!.split(',')) {
      const name = part.trim().replace(/^['"]|['"]$/g, '')
      if (name && !/^(sans-serif|serif|system-ui|monospace|ui-monospace)$/.test(name)) {
        out.add(name.toLowerCase())
      }
    }
  }
  return out
}

describe('gallery ui/: no monospace surface (Guard B)', () => {
  it('reads the whole ported gallery (guards the node:fs read)', () => {
    expect(files.length).toBeGreaterThan(10)
  })

  it('no `font-family` declaration in the ported gallery names a monospace family', () => {
    // Asserted against DECLARATIONS, so the explanatory WHY that quotes
    // `ui-monospace, monospace` cannot mask a live rule that still ships it.
    const offenders: string[] = []
    for (const [file, src] of sources) {
      src.split('\n').forEach((line, i) => {
        const m = line.match(/font-family\s*:\s*([^;]+)/i)
        if (m && /mono|ui-monospace|courier|menlo|consolas/i.test(m[1]!)) {
          offenders.push(`${file}:${i + 1}  ${m[1]!.trim()}`)
        }
      })
    }
    expect(
      offenders,
      'a monospace font-family is still declared in the ported gallery.\n' +
        'There is no code view here to serve, and MediaVault loads no monospace\n' +
        'face at all, so the line renders in a UA-dependent third family.\n' +
        offenders.join('\n'),
    ).toEqual([])
  })

  it('no CSS anywhere in ui/ reaches for a monospace GENERIC either', () => {
    // The declaration check above only sees `font-family:`. `font:` is the shorthand
    // and would carry a family just as effectively, so it is checked on its own.
    const offenders: string[] = []
    for (const [file, src] of sources) {
      src.split('\n').forEach((line, i) => {
        if (/^\s*font\s*:/.test(line) && /mono|courier|menlo|consolas/i.test(line)) {
          offenders.push(`${file}:${i + 1}  ${line.trim()}`)
        }
      })
    }
    expect(offenders, 'monospace reached through the `font:` shorthand').toEqual([])
  })

  it('PROVES the claim the removal rests on: the layer declares no monospace family', () => {
    // One-directional on purpose. If this ever finds a third family, the removal in
    // `GalleryEmptyState.css` is still correct — but it would mean the gallery now
    // leaves a real monospace surface on the UA default, and THAT is what this
    // suite is here to make visible. Asserting the count is currently 0 would fail
    // on the very day someone adds the dependency that makes the port defensible.
    const families = declaredFamilies()
    expect([...families].sort(), 'the owner-ratified two-family system').toEqual([
      'ibm plex sans',
      'unbounded',
    ])
    expect(
      [...families].filter((f) => /mono|courier/i.test(f)),
      'mediavault now declares a monospace family — reconsider whether the gallery has a code surface',
    ).toEqual([])
  })

  it('the query rule now takes the body token, so it did not simply lose its family', () => {
    // The removal must not have become a deletion. `GalleryEmptyState.css`'s
    // `.gv-empty__query` still declares a family — it is the owner's `--font` —
    // because "stop using mono" and "render in nothing" are different outcomes.
    const block = sources.get('GalleryEmptyState.css')!.match(/\.gv-empty__query\s*\{([^}]*)\}/)
    expect(block, '.gv-empty__query rule not found').not.toBeNull()
    expect(block![1]).toMatch(/font-family:\s*var\(--font,\s*'IBM Plex Sans',\s*sans-serif\)/)
    expect(block![1], 'the accent that made mono redundant must stay').toMatch(/color:\s*var\(--v2c-primary/)
  })
})
