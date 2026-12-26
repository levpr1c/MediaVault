/**
 * Portal motion guards — the build in which "анимации кнопок" broke.
 *
 * WHY THIS FILE EXISTS (measured 2026-10-12, task "portal button animations"):
 *
 *  1. The task brief suspected a CROSS-BUILD leak — portal referencing `.fx-*`
 *     whose CSS lives in `mediavault/style.css`. MEASURED FALSE, four ways:
 *       - `grep '\bfx-' src/portal/**` → 0 hits;
 *       - `git log -S'fx-' -- static/vue/src/portal/` → 0 commits, the portal
 *         build has never contained a `.fx-*` rule;
 *       - `portal.css` at HEAD vs the working tree differs ONLY in `@font-face`,
 *         the `--text2`→`--fg-dim` rename and one scoped BrandWordmark hash;
 *       - MotionPlugin is installed once, `portal/mount.ts:20`.
 *     The real cause was LOCAL, and is pinned by tests (3)-(5) below.
 *
 *  2. Measured before the fix: 74 rules in `portal/style.css` declare
 *     `transition`/`animation`; only 9 sat inside a
 *     `@media (prefers-reduced-motion: reduce)` block. EVERY login/setup button
 *     was ungated, so under reduce the home half went still while the forms
 *     kept moving — the exact opposite of the project's rule
 *     (`static/vue/AGENTS.md`: "Don't animate without a reduced-motion gate,
 *     not even a fade").
 *
 *  3. `portal/style.css` shipped `.v2c-tile:hover .v2c-icon-box { transform: none }`
 *     UNCONDITIONALLY (GPU perf patch, commit bbdf7f0). `.v2c-tile` is a
 *     `<button>` (`HomeApp.vue:166`), and that rule deleted its only button
 *     hover animation — `rotate(-8deg) scale(1.07)`, declared at style.css:1453 —
 *     for users who never asked for less motion.
 *
 *  4. `motion-v`'s own default is `reducedMotion: "never"`
 *     (`node_modules/motion-v/dist/es/components/motion-config/context.mjs:4`),
 *     so a `motion.*` spring ignores `prefers-reduced-motion` unless a
 *     `MotionConfig reduced-motion="user"` opts in. Only `SetupApp.vue` did.
 *
 *  5. The cross-build leak the brief suspected is worth keeping as a STANDING
 *     guard (tests 1-2): the six builds share source only via `src/shared/`, so
 *     the next time someone reaches for another build's class or token it must
 *     fail here, loudly, instead of silently rendering nothing.
 *
 * NOT A SUITE: nothing to run; this is the only file for the portal build.
 * All subjects are read off disk — the CSS is never imported, because importing
 * it would audit the Vite pipeline instead of the bytes.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { SHARED_THEME_CSS } from './sharedTheme'

const PORTAL_DIR = join('src', 'portal')
const CSS_PATH = join(PORTAL_DIR, 'style.css')
const CSS = readFileSync(CSS_PATH, 'utf8')

/** The only shared component the portal build compiles, and the only one whose
 *  CSS can therefore reach portal's cascade. Adding a second one to this list
 *  must mean re-running tests 1-2 against it. */
const SHARED_CSS = join('src', 'shared', 'BrandWordmark.vue')

function read(path: string): string {
  return readFileSync(path, 'utf8')
}

/**
 * Every `.vue` source in the portal build, as paths relative to `src/portal`.
 *
 * RECURSIVE on purpose. `readdirSync` used to be one level deep, which was true
 * only while the build was a flat folder: the setup wizard now lives in
 * `src/portal/setup/` (core + ui), and a non-recursive walk both CRASHED on the
 * subdirectory (`EISDIR: illegal operation on a directory`) and would have
 * silently stopped covering eight components had it merely skipped them. A guard
 * whose coverage depends on the folder depth is not a guard.
 */
function vueFiles(dir: string = PORTAL_DIR, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...vueFiles(join(dir, entry.name), rel))
    else if (entry.name.endsWith('.vue')) out.push(rel)
  }
  return out
}

const VUE_FILES = vueFiles()

/** Strip comments, preserving newlines so reported line numbers stay usable. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
}

/* ── A minimal, total CSS block scanner ──────────────────────────────────────
 * Not a real parser. It only has to answer two questions exactly: which
 * selectors does a rule have, and which at-rules enclose it. Both are answered
 * by brace balance, which cannot be fooled by anything in this file. */

interface Rule {
  readonly selector: string
  readonly body: string
  /** Enclosing at-rule preludes, outermost first (`@media (…)`, `@keyframes …`). */
  readonly atRules: readonly string[]
  readonly line: number
}

function scan(css: string): Rule[] {
  const clean = stripComments(css)
  const out: Rule[] = []
  const stack: { selector: string; from: number }[] = []
  let preludeStart = 0

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '{') {
      stack.push({ selector: clean.slice(preludeStart, i).trim(), from: i })
      preludeStart = i + 1
    } else if (ch === '}') {
      const open = stack.pop()
      if (open === undefined) continue
      out.push({
        selector: open.selector,
        body: clean.slice(open.from + 1, i),
        atRules: stack.map((s) => s.selector).filter((s) => s.startsWith('@')),
        line: clean.slice(0, open.from).split('\n').length,
      })
      preludeStart = i + 1
    }
  }
  return out
}

const RULES = scan(CSS)

/** Normalised single selectors — whitespace collapsed, list split on commas. */
function selectorsOf(rule: Rule): string[] {
  return rule.selector
    .split(',')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== '')
}

/** Declarations of a rule body, `prop: value` pairs, comments already gone. */
function declarations(body: string): { prop: string; value: string }[] {
  return body
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.includes(':'))
    .map((d) => {
      const at = d.indexOf(':')
      return { prop: d.slice(0, at).trim(), value: d.slice(at + 1).trim() }
    })
}

/** A motion declaration: anything that actually moves. `none` / `none
 *  !important` is a kill switch, not motion, and is exempt by design. */
function isMotion(decl: { prop: string; value: string }): boolean {
  if (decl.prop !== 'transition' && decl.prop !== 'animation') return false
  return !/^none\b/.test(decl.value)
}

const isReducedMotionGate = (rule: Rule): boolean =>
  rule.atRules.some((a) => a.includes('prefers-reduced-motion'))
const isKeyframes = (rule: Rule): boolean => rule.atRules.some((a) => a.startsWith('@keyframes'))

/** Selectors the portal resets inside a reduce gate, from ANY such rule — a
 *  gate is normally a LATER rule re-declaring the same selector with
 *  `none`/`0s`, so membership is what matters, not adjacency. */
const gatedSelectors = new Set<string>()
for (const rule of RULES) {
  if (isKeyframes(rule) || !isReducedMotionGate(rule)) continue
  for (const selector of selectorsOf(rule)) gatedSelectors.add(selector)
}

/** Selectors the portal declares motion on with no reduce gate anywhere. */
const ungatedMotion: { selector: string; line: number }[] = []
for (const rule of RULES) {
  if (isKeyframes(rule) || isReducedMotionGate(rule)) continue
  if (!declarations(rule.body).some(isMotion)) continue
  for (const selector of selectorsOf(rule)) {
    if (!gatedSelectors.has(selector)) ungatedMotion.push({ selector, line: rule.line })
  }
}

/** The same detector over an arbitrary stylesheet — used as a negative control
 *  so the guard provably fails on an ungated rule instead of passing vacuously. */
function findUngated(css: string): string[] {
  const rules = scan(css)
  const gated = new Set<string>()
  for (const rule of rules) {
    const isGate = rule.atRules.some((a) => a.includes('prefers-reduced-motion'))
      || rule.atRules.some((a) => a.startsWith('@keyframes'))
    if (!isGate) continue
    for (const selector of selectorsOf(rule)) gated.add(selector)
  }
  const out: string[] = []
  for (const rule of rules) {
    if (rule.atRules.some((a) => a.startsWith('@keyframes'))) continue
    if (rule.atRules.some((a) => a.includes('prefers-reduced-motion'))) continue
    if (!declarations(rule.body).some(isMotion)) continue
    for (const selector of selectorsOf(rule)) if (!gated.has(selector)) out.push(selector)
  }
  return out
}

/* ── 1-2. The cross-build leak the brief suspected, as a standing guard ─────── */

describe('portal build is self-contained (no cross-build class or token leak)', () => {
  const sharedCss = read(SHARED_CSS)

  /** Selectors this build ships CSS for: portal/style.css + portal-local
   *  scoped blocks + the one shared component the portal compiles. */
  const styledHere = new Set<string>()
  for (const source of [CSS, sharedCss, ...VUE_FILES.map((f) => read(join(PORTAL_DIR, f)))]) {
    for (const m of source.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) styledHere.add(m[1]!)
  }

  /** Classes that carry no rule of their own on purpose: they exist to be
   *  composed with a styled class. Anything new must be styled or added here. */
  const COMPOSITION_ONLY = new Set([
    'setup-nav-btn', // always paired with `.btn` (SetupApp.vue:702)
    'setup-nav--left', // mirror of `.setup-nav--right` (style.css:555)
    'v2c-group', // layout-animated wrapper, `:layout="true"` (HomeApp.vue:294) — no visual rule
  ])

  it('styles every class a portal template references', () => {
    const unstyled: string[] = []
    for (const file of VUE_FILES) {
      const source = read(join(PORTAL_DIR, file))
      const template = source.slice(source.indexOf('<template>'))
      // Only literal `class="a b c"`; `:class="{ … }"` bindings are Vue
      // expressions, not class names, and are covered by the templates that
      // hardcode the same names.
      for (const m of template.matchAll(/\sclass="([^"]+)"/g)) {
        for (const name of m[1]!.trim().split(/\s+/)) {
          if (name === '' || styledHere.has(name) || COMPOSITION_ONLY.has(name)) continue
          unstyled.push(`${file}: .${name}`)
        }
      }
    }
    expect(unstyled, 'a portal class resolves in NO portal stylesheet — cross-build import?')
      .toEqual([])
  })

  it('resolves every custom property the portal bundle reads', () => {
    const defined = new Set<string>()
    for (const source of [SHARED_THEME_CSS, CSS, sharedCss]) {
      for (const m of source.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]!)
    }
    /** Set at runtime, not in a stylesheet: `--x`/`--y` by `shared/fx/themeWave.ts:44-45`,
     *  `--i` by the setup collapse `:style`, `--glow-accent` by HomeApp.vue inline. */
    const SET_AT_RUNTIME = new Set(['--x', '--y', '--i', '--glow-accent'])

    const unresolved = new Set<string>()
    for (const source of [SHARED_THEME_CSS, CSS, sharedCss]) {
      for (const m of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
        const name = m[1]!
        if (!defined.has(name) && !SET_AT_RUNTIME.has(name)) unresolved.add(name)
      }
    }
    expect([...unresolved].sort(), 'a portal var() resolves in NO portal stylesheet — cross-build leak?')
      .toEqual([])
  })

  it('does not reach for another build\'s .fx-* motion utilities', () => {
    // The original hypothesis. Portal must carry its own motion, never name a
    // class whose CSS only exists in mediavault/admin/content-mgmt style.css.
    const offenders: string[] = []
    for (const file of VUE_FILES) {
      const source = read(join(PORTAL_DIR, file))
      if (/\bfx-[a-z]/.test(source)) offenders.push(file)
    }
    expect(offenders, '.fx-* lives in mediavault/style.css; portal must not reference it')
      .toEqual([])
  })
})

/* ── 3. The reduced-motion gate covers the whole portal build ──────────────── */

describe('every portal animation is gated by prefers-reduced-motion', () => {
  it('has no ungated transition/animation left', () => {
    expect(
      ungatedMotion,
      'ungated motion — wrap the selector in `@media (prefers-reduced-motion: reduce)`',
    ).toEqual([])
  })

  it('detects ungated motion — a harness that cannot fail is decoration', () => {
    expect(findUngated('.btn { transition: transform 0.15s; }')).toEqual(['.btn'])
    expect(findUngated('.btn:hover { transform: none; }')).toEqual([])
    expect(findUngated('@keyframes k { from { opacity: 0; } }')).toEqual([])
    expect(findUngated(
      '.a { transition: opacity 0.2s; }\n@media (prefers-reduced-motion: reduce) { .a { transition: none; } }',
    )).toEqual([])
    // And the real stylesheet is large enough that the empty result means
    // "gated", not "nothing to scan".
    expect(RULES.length).toBeGreaterThan(300)
    expect(gatedSelectors.size).toBeGreaterThan(30)
  })

  it('keeps the reduce gate last, so the GPU perf patch cannot re-arm it', () => {
    // style.css re-declares `animation-duration` for blob--a and the prism
    // labels AFTER the original gate blocks; only a later block wins at equal
    // specificity.
    const lastGate = CSS.lastIndexOf('@media (prefers-reduced-motion: reduce)')
    expect(lastGate).toBeGreaterThan(CSS.lastIndexOf('GPU PERFORMANCE PATCH'))
    expect(lastGate).toBeGreaterThan(CSS.lastIndexOf('HOME-FREEZE-END'))
  })
})

/* ── 4. The button hover animation that the perf patch deleted ─────────────── */

describe('the home tile button keeps its hover animation', () => {
  it('declares the hover transform on the icon box', () => {
    const hover = RULES.find((r) => selectorsOf(r).includes('.v2c-tile:hover .v2c-icon-box'))
    expect(hover, 'style.css must declare `.v2c-tile:hover .v2c-icon-box`').toBeTruthy()
    expect(declarations(hover!.body).find((d) => d.prop === 'transform')?.value)
      .toMatch(/rotate/)
  })

  it('suppresses it only where hover cannot exist, never unconditionally', () => {
    const kills = RULES.filter(
      (r) => selectorsOf(r).includes('.v2c-tile:hover .v2c-icon-box')
        && declarations(r.body).some((d) => d.prop === 'transform' && /^none/.test(d.value)),
    )
    expect(kills.length, 'the hover transform must not be killed for everyone').toBeGreaterThan(0)
    for (const kill of kills) {
      expect(kill.atRules.join(' ')).toContain('hover: none')
    }
  })

  it('renders .v2c-tile as a real <button>', () => {
    expect(read(join(PORTAL_DIR, 'HomeApp.vue'))).toMatch(/<motion\.button[\s\S]*?class="v2c-tile"/)
  })
})

/* ── 5. motion-v springs carry a JS gate ───────────────────────────────────── */

describe('portal springs honour prefers-reduced-motion in JS', () => {
  // motion-v defaults to `reducedMotion: "never"`; CSS cannot reach a spring.
  //
  // `SetupApp.vue` left this list in the vision-2f pass: the wizard no longer
  // mounts a single `motion.*` component, so there is no spring to gate in JS.
  // Its step swap is a plain CSS `<Transition>` whose classes are covered by the
  // reduce block that test 3 above scans — asserted separately below, so the
  // migration cannot become a hole.
  for (const file of ['HomeApp.vue', 'AccountDropdown.vue']) {
    it(`${file} opts into reduced-motion="user"`, () => {
      expect(read(join(PORTAL_DIR, file))).toContain('reduced-motion="user"')
    })
  }

  it('the setup wizard animates in CSS only, and every step class is gated', () => {
    const setupApp = read(join(PORTAL_DIR, 'SetupApp.vue'))
    expect(setupApp).not.toMatch(/motion-v|MotionConfig|<motion\./)
    // The transition names the template actually uses...
    for (const name of ['step-body', 'step-body-back']) {
      expect(setupApp).toContain(`'${name}'`)
    }
    // ...must exist in the stylesheet AND be inside a reduce gate.
    const gate = CSS.slice(CSS.lastIndexOf('@media (prefers-reduced-motion: reduce)'))
    expect(gate).toContain('.step-body-enter-active')
    expect(gate).toContain('.step-body-back-leave-active')
  })

  it('documents that motion-v defaults to "never"', () => {
    // If a future motion-v flips the default, this guard must be revisited.
    const context = readFileSync(
      join('node_modules', 'motion-v', 'dist', 'es', 'components', 'motion-config', 'context.mjs'),
      'utf8',
    )
    expect(context).toMatch(/reducedMotion:\s*"never"/)
  })
})