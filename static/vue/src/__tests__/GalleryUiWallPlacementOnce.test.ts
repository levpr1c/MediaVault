import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * THE PLACEMENT IS APPLIED ONCE — a source-contract suite.
 *
 * THE DEFECT THIS EXISTS FOR (measured 2026-11-25, Firefox, live :5050).
 * A tile is placed by the individual `translate` property:
 * `.gv-tile { translate: var(--gv-x) var(--gv-y) }`. Individual transforms
 * compose in the order translate → rotate → scale → transform, so any rule
 * that ALSO writes the same offset as `transform: translate3d(var(--gv-x),
 * var(--gv-y), 0)` applies it TWICE. Three places did:
 *
 *   · the entrance keyframe — the first paint put five 220px columns at
 *     x = 292 / 748 / 1204 / 1660 / 2116, a 456px pitch against the packed
 *     228px, until each tile's own 460ms + up-to-216ms delay ran out. The
 *     owner: «между файлами есть пространство под фотографию, через секунду
 *     всё загружается».
 *   · `.gv-wall[data-phase='leave'] :deep(.gv-tile)` — the whole of `leave`
 *     on every page change.
 *   · `.gv-wall[data-phase='reveal'] :deep(.gv-tile)` — the whole of `reveal`.
 *
 * The packer was never wrong: in all four measured combinations (1440x900 and
 * 2560x1080, per-page 30 and 90) the wall's FIRST observation already equalled
 * the settled one (`contentRect` 1132/2252, `data-column-count` 5/10). Only the
 * rendered transform disagreed, which is why the guard below is about
 * DECLARATIONS and not about geometry.
 *
 * ── WHY A SOURCE SUITE AND NOT A GEOMETRY ONE ──────────────────────────
 * happy-dom has no layout engine, so nothing here proves a pitch. What it can
 * prove is the invariant that broke: the offset may live in `translate` or in
 * `transform`, never in both on the same element. That is a property of the
 * text, it is cheap, and it is exactly the mistake a future edit makes when it
 * copies a rule written before the tile moved its placement onto `translate`
 * for the hover fix (see the box header in `GalleryTile.vue`).
 *
 * Both directions are pinned, so the suite cannot pass by deleting the feature:
 * the entrance must still animate a scale and an opacity ramp, and `leave` /
 * `reveal` must still restate the placement — in the RIGHT property.
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')

/** Block comments removed, LINE COUNT PRESERVED, so line numbers still mean something. */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

/** The `<style>` section of one SFC, or a whole `.css` file, comments stripped. */
function styleOf(file: string): string {
  const raw = declarationsOnly(readFileSync(join(UI_DIR, file), 'utf8'))
  const at = raw.search(/<style[^>]*>/)
  if (at === -1) return raw
  // Past the closing `>` of the open tag: leaving `<style scoped>` in the buffer
  // makes it part of the first rule's selector.
  return raw.slice(raw.indexOf('>', at) + 1)
}

interface CssRule {
  readonly selector: string
  /** The enclosing at-rule preludes, outermost first. Empty for a top-level rule. */
  readonly atRules: readonly string[]
  readonly body: string
}

/**
 * Flat rules of a stylesheet, walked with a brace stack rather than a regex.
 *
 * Two reasons it is not a regex: `@media` wraps real rules (which must be read),
 * and `@keyframes` wraps `from` / `to` blocks (which must NOT be mistaken for
 * selectors — that produced a `.gv-tile { animation: none }` body paired with the
 * wrong selector on the first attempt at this suite).
 */
function parseRules(css: string): CssRule[] {
  const out: CssRule[] = []
  const stack: Array<{ prelude: string; bodyStart: number }> = []
  let buffer = ''
  for (let index = 0; index < css.length; index++) {
    const char = css[index]
    if (char === '{') {
      stack.push({ prelude: buffer.trim().replace(/\s+/g, ' '), bodyStart: index + 1 })
      buffer = ''
    } else if (char === '}') {
      const frame = stack.pop()
      if (frame !== undefined && !frame.prelude.startsWith('@')) {
        const insideKeyframes = stack.some((parent) => parent.prelude.startsWith('@keyframes'))
        if (!insideKeyframes) {
          out.push({
            selector: frame.prelude,
            atRules: stack.filter((parent) => parent.prelude.startsWith('@')).map((p) => p.prelude),
            body: css.slice(frame.bodyStart, index),
          })
        }
      }
      buffer = ''
    } else {
      buffer += char
    }
  }
  return out
}

/** The whole `@keyframes <name>` block, braces balanced from its opening brace. */
function keyframesBlock(css: string, name: string): string {
  const at = css.indexOf(`@keyframes ${name}`)
  expect(at, `no @keyframes ${name} in this stylesheet`).toBeGreaterThan(-1)
  let depth = 0
  const start = css.indexOf('{', at)
  for (let index = start; index < css.length; index++) {
    if (css[index] === '{') depth++
    else if (css[index] === '}') {
      depth--
      if (depth === 0) return css.slice(start, index + 1)
    }
  }
  throw new Error(`unbalanced @keyframes ${name}`)
}

const FILES = readdirSync(UI_DIR).filter((file) => file.endsWith('.vue') || file.endsWith('.css'))
const STYLES = new Map(FILES.map((file) => [file, styleOf(file)] as const))
const tileCss = STYLES.get('GalleryTile.vue')!
const gridCss = STYLES.get('GalleryGrid.vue')!

/** Top-level rules under `ui/` that target a gallery tile. */
function tileRules(): Array<CssRule & { readonly file: string }> {
  const out: Array<CssRule & { readonly file: string }> = []
  for (const [file, css] of STYLES) {
    for (const rule of parseRules(css)) {
      if (rule.atRules.length > 0) continue
      if (!/\.gv-tile\b/.test(rule.selector)) continue
      out.push({ ...rule, file })
    }
  }
  return out
}

describe('the tile placement is applied once, on `translate` (2026-11-25)', () => {
  it('the resting placement is the `translate` property, not `transform`', () => {
    const resting = tileRules().find(
      (rule) => rule.file === 'GalleryTile.vue' && rule.selector === '.gv-tile',
    )
    expect(resting, 'GalleryTile.vue has no top-level bare `.gv-tile` rule').toBeDefined()
    expect(resting!.body, 'the tile no longer places itself with `translate`').toMatch(
      /translate:\s*var\(--gv-x\)\s+var\(--gv-y\)/,
    )
    // The reason the placement moved off `transform` in the first place: hover
    // writes `scale`, and a placement in `transform` gets multiplied by it.
    expect(resting!.body, 'the tile must not place itself in `transform`').not.toMatch(
      /transform:\s*translate3d\(var\(--gv-x\)/,
    )
  })

  it('NO rule targets a tile and restates the offset in `transform` without resetting `translate`', () => {
    const offenders = tileRules()
      .filter((rule) => /transform:\s*translate3d\(\s*var\(--gv-x\)/.test(rule.body))
      .filter((rule) => !/translate:\s*none/.test(rule.body))
      .map((rule) => `${rule.file}  ${rule.selector}  → ${rule.body.trim().replace(/\s+/g, ' ')}`)
    expect(
      offenders,
      'A rule restates the tile placement in `transform` while the tile also carries it in\n' +
        '`translate`, so the offset is applied TWICE (individual transforms compose:\n' +
        'translate → rotate → scale → transform). Measured on the live wall this put five\n' +
        '220px columns at a 456px pitch instead of 228 — the owner\'s «пространство под\n' +
        'фотографию». Restate the placement in `translate`, or pair `transform` with\n' +
        '`translate: none`.\n' +
        offenders.join('\n'),
    ).toEqual([])
  })

  it('`leave` and `reveal` hold the pack on `translate`, with no transform copy', () => {
    for (const phase of ['leave', 'reveal']) {
      const rule = tileRules().find(
        (candidate) =>
          candidate.file === 'GalleryGrid.vue' &&
          candidate.selector.includes(`[data-phase='${phase}']`) &&
          // The tile ITSELF, not a descendant of one: `… :deep(.gv-tile[data-card-style] .gv-meta)`
          // also names the phase and a tile, and it is not this rule.
          /:deep\(\.gv-tile\)$/.test(candidate.selector),
      )
      expect(rule, `GalleryGrid.vue has no tile rule for [data-phase='${phase}']`).toBeDefined()
      expect(
        rule!.body,
        `[data-phase='${phase}'] must hold the pack on the property the resting rule uses`,
      ).toMatch(/translate:\s*var\(--gv-x\)\s+var\(--gv-y\)/)
      expect(rule!.body, `[data-phase='${phase}'] must not restate the offset in transform`).not.toMatch(
        /transform:\s*translate3d\(var\(--gv-x\)/,
      )
    }
  })

  it('the entrance that PAINTS animates a scale and never the placement', () => {
    const block = keyframesBlock(gridCss, 'gv-tile-enter')
    expect(block, 'gv-tile-enter must not restate the tile placement').not.toMatch(
      /translate3d\(var\(--gv-x\)/,
    )
    expect(block, 'gv-tile-enter stopped animating a scale').toMatch(/transform:\s*scale\(0\.9\)/)
    expect(block, 'gv-tile-enter stopped fading in').toMatch(/opacity:\s*0/)
  })

  it('the wall overrides the entrance name behind a `no-preference` gate, so no doubled pack can paint', () => {
    // Specificity, not luck: `.gv-wall[data-v] :deep(.gv-tile)` outranks the tile's
    // own `.gv-tile[data-v]` shorthand. The gate is `no-preference` because the grid
    // file keeps exactly ONE `reduce` block (`GalleryUiFxMotionGates.test.ts` pins
    // that count), and under `reduce` the tile's own `animation: none` must stand.
    const gate = gridCss.indexOf('@media (prefers-reduced-motion: no-preference)')
    expect(gate, 'the entrance override is not gated on `no-preference`').toBeGreaterThan(-1)
    const start = gridCss.indexOf('{', gate)
    let depth = 0
    let end = start
    for (let index = start; index < gridCss.length; index++) {
      if (gridCss[index] === '{') depth++
      else if (gridCss[index] === '}') {
        depth--
        if (depth === 0) {
          end = index
          break
        }
      }
    }
    const body = gridCss.slice(start + 1, end)
    expect(body, 'the gate does not select the wall’s tiles').toMatch(/\.gv-wall\s+:deep\(\.gv-tile\)/)
    expect(body, 'the gate does not override the animation name').toMatch(
      /animation-name:\s*gv-tile-enter/,
    )
  })

  it('the tile’s own entrance keyframe is SHADOWED while it still restates the placement', () => {
    // `GalleryTile.vue` is not this lane's file, so its keyframe still carries the
    // doubled `translate3d`. The override above is what makes that unreachable —
    // every tile is rendered by `GalleryGrid` inside `.gv-wall`, and no tile exists
    // outside a wall (asserted below). Written as a conditional on purpose: the day
    // somebody deletes the `translate3d` from the keyframe, this test stops needing
    // the shadow; the day somebody deletes the SHADOW, it fails here.
    const tileKeyframe = keyframesBlock(tileCss, 'gv-page-fade-in')
    if (!/translate3d\(var\(--gv-x\)/.test(tileKeyframe)) return
    const consumers = readdirSync(UI_DIR)
      .filter((file) => file.endsWith('.vue') && file !== 'GalleryTile.vue')
      .filter((file) => /from '\.\/GalleryTile\.vue'/.test(readFileSync(join(UI_DIR, file), 'utf8')))
    expect(consumers, 'a tile must only be rendered by the wall').toEqual(['GalleryGrid.vue'])
    expect(gridCss).toMatch(/animation-name:\s*gv-tile-enter/)
  })
})
