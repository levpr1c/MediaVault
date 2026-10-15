import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * GUARD C — the CYCLIC `var()` TRAP. The one rule in this project
 * that looks like style and is actually correctness.
 *
 * `mediavault/style.css:37-41` and `:69-76` say it, and
 * `MediaVaultFonts.test.ts:31-39` says it harder:
 *
 *   "Do not remove" IS TECHNICAL. Views reference their own token as
 *   `var(--x, <fallback>)` — a SELF-reference. Delete or rename `--x`
 *   in `:root` and that reference becomes a CYCLIC `var()`, which is
 *   guaranteed-invalid at computed-value time. The browser does not
 *   warn, does not fall back, and does not paint the fallback: it
 *   DROPS THE WHOLE DECLARATION.
 *
 * For `--font-display` the dropped declaration is a heading that
 * silently renders in the UA serif. For `--font` it is the whole
 * gallery's body face. Neither raises anything in the console, and
 * neither is visible to `type-check`, to `vitest`, or to any test
 * that renders — happy-dom has no CSS cascade at all.
 *
 * The bug is therefore INVISIBLE TO EVERY EXISTING CHECK, and it is
 * a one-character edit: `var(--font-display, 'Unbounded', …)` →
 * `var(--font-display)`. The mockup could safely write the bare form
 * because its `tokens.css` shipped in the same bundle as the
 * component; MediaVault's `:root` is a separate, shared, per-build
 * layer, so it cannot.
 *
 * This suite reads every `font-family` declaration in the ported
 * gallery and requires that a `--font` or `--font-display` read
 * ALWAYS carries a fallback. It is deliberately a POSITIVE rule
 * ("the read must be followed by a comma and a literal") rather than
 * a regex for `var(--font)`, because the bare form is a perfectly
 * legal string to mention — three of these files discuss it by name
 * in their WHY paragraphs, and a denylist would fire on the prose
 * that explains the rule.
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')

/** Block comments removed, LINE COUNT PRESERVED — see Guard A for why. */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

const files = readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
const sources = new Map(files.map((f) => [f, declarationsOnly(readFileSync(join(UI_DIR, f), 'utf8'))]))

interface TokenRead {
  readonly file: string
  readonly line: number
  readonly value: string
  readonly hasFallback: boolean
}

/** Every `font-family` declaration in `ui/`, with its fallback state resolved. */
function tokenReads(): TokenRead[] {
  const out: TokenRead[] = []
  for (const [file, src] of sources) {
    src.split('\n').forEach((line, i) => {
      const m = line.match(/font-family\s*:\s*([^;]+)/)
      if (!m) return
      const value = m[1]!.trim()
      // `var(--font)` / `var(--font-display)` with nothing after the name is the
      // cyclic form. `--font` must be matched before `--font-display` is considered,
      // or the longer name is swallowed: `--font-display` starts with `--font`.
      const cyclic = /var\(\s*--(?:font-display|font)\s*\)/.test(value)
      out.push({ file, line: i + 1, value, hasFallback: !cyclic && /var\(\s*--(?:font-display|font)\s*,/.test(value) })
    })
  }
  return out
}

describe('gallery ui/: no var(--font…) without a fallback literal (Guard C)', () => {
  const reads = tokenReads()

  it('reads the whole ported gallery (guards the node:fs read)', () => {
    expect(files.length).toBeGreaterThan(10)
    expect(reads.length).toBeGreaterThan(0)
  })

  it('every --font / --font-display read carries a fallback literal', () => {
    // The trap itself. `var(--font)` is CYCLIC if the token is ever removed from
    // `mediavault/style.css:42-131`, and the browser then drops the declaration
    // rather than substituting anything — so the gallery would render in the UA
    // font with nothing logged and nothing failing.
    const cyclic = reads.filter((r) => !r.hasFallback && /var\(\s*--(?:font-display|font)\s*[,)]/.test(r.value))
    expect(
      cyclic,
      'a self-referencing var(--font…) with NO fallback literal.\n' +
        'style.css:37-41 — an undefined --x makes this CYCLIC, which is\n' +
        'guaranteed-invalid, and the browser drops the whole declaration.\n' +
        cyclic.map((c) => `  ${c.file}:${c.line}  ${c.value}`).join('\n'),
    ).toEqual([])
  })

  it('the fallback literals match the token values they stand in for', () => {
    // The literal is only useful if it equals the token's own value. A stale copy is
    // worse than no fallback: it renders, so nothing looks wrong, and it disagrees
    // with `:root` the moment either side is edited. Read the REAL values out of the
    // layer rather than restating them, which is what `MediaVaultFonts.test.ts:63-66`
    // does and why the two suites cannot drift.
    //
    // Compared FAMILY BY FAMILY, not as a string. `style.css:76` writes
    // `'Unbounded','IBM Plex Sans',…` with no space after the comma while every
    // consumer writes `'Unbounded', 'IBM Plex Sans',…`; a raw string compare would
    // make the suite red for formatting and train everyone to ignore it.
    const style = readFileSync(join(__dirname, '..', 'mediavault', 'style.css'), 'utf8')
    const families = (name: string): string[] =>
      style
        .match(new RegExp(`--${name}:([^;]*);`))![1]!
        .split(',')
        .map((f) => f.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)

    for (const r of reads.filter((x) => /var\(\s*--font/.test(x.value))) {
      const isDisplay = /--font-display/.test(r.value)
      const tokenName = isDisplay ? 'font-display' : 'font'
      const literal = r.value
        .replace(/var\(\s*--(?:font-display|font)\s*,/, '')
        .replace(/\)\s*$/, '')
        .split(',')
        .map((f) => f.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)

      expect(
        literal,
        `${r.file}:${r.line} fallback literal drifted from style.css's --${tokenName}\n` +
          `  literal: ${literal.join(', ')}\n  token:   ${families(tokenName).join(', ')}`,
      ).toEqual(families(tokenName))
    }
  })

  it('keeps Unbounded FIRST in every display fallback (the reversed-order trap)', () => {
    // `MediaVaultFonts.test.ts:100-105` guards this at the token. This guards it at
    // the CONSUMER, because a consumer that writes
    // `var(--font-display, 'IBM Plex Sans', 'Unbounded', …)` resolves against the
    // token today — so it looks correct — and only falls apart on a token-less
    // render, which is precisely the case the fallback exists for.
    const display = reads.filter((r) => /--font-display/.test(r.value))
    expect(display.length, 'expected at least one --font-display read to guard').toBeGreaterThan(0)
    for (const r of display) {
      expect(r.value, `${r.file}:${r.line} — Unbounded must come first`).toMatch(
        /var\(\s*--font-display,\s*'Unbounded'/,
      )
    }
  })

  it('keeps Unbounded out of the body fallback (the leak MediaVaultFonts also guards)', () => {
    // The mirror image: body text that names Unbounded puts the display face on every
    // chip and page number in the gallery. `MediaVaultFonts.test.ts:111-113` asserts
    // this for the `--font` token; this asserts it for the consumers.
    const body = reads.filter((r) => /var\(\s*--font\s*,/.test(r.value))
    expect(body.length, 'expected at least one --font read to guard').toBeGreaterThan(0)
    for (const r of body) {
      expect(r.value, `${r.file}:${r.line} — Unbounded must never appear in body text`).not.toMatch(
        /unbounded/i,
      )
    }
  })
})
