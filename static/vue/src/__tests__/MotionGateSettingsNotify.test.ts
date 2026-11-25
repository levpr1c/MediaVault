/**
 * Motion gates — settings build + shared toast host (plan: motion-inventory.md §6, Phase 1).
 *
 * WHY THIS FILE EXISTS (measured 2026-11-09):
 *   `motion-inventory.md` counted **47/160** `@keyframes` and **72/373**
 *   `transition:` declarations inside a `prefers-reduced-motion` gate — 71 % of the
 *   repo's animation was ungated. Two of the offenders were cheap and local:
 *
 *   1. `settings/SettingsApp.vue` carried ELEVEN hardcoded `motion-v` springs
 *      (stiffness 220/240) with no `MotionConfig`. motion-v's own default is
 *      `reducedMotion: 'never'` (`node_modules/motion-v/dist/es/components/
 *      motion-config/context.mjs`), so those springs ignored the OS setting
 *      completely — a `motion.*` element is not CSS and no `@media` block can
 *      reach it. `settings/SettingsDropdown.vue` looked gated because its CSS
 *      was, but its menu spring and its `scrollIntoView` were not.
 *   2. `shared/notify/NotifyHost.vue` animated its toasts with four `@keyframes`
 *      in an UNSCIPED `<style>` block plus three class-driven rules.
 *
 *   The fix keeps the look and deletes the holes; this suite is the standing
 *   guard for both, so the next `motion.*` or the next `transition:` added to
 *   these files cannot silently reopen them.
 *
 * NOT a rendering test: happy-dom has no layout engine, so nothing here proves
 * geometry or paint. It reads the shipped bytes. The browser half of the check
 * (Playwright `reducedMotion: 'reduce'`) cannot be expressed as an assertion.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const read = (p: string): string => readFileSync(join(SRC, p), 'utf8')

const SETTINGS_APP = read('settings/SettingsApp.vue')
const SETTINGS_DROPDOWN = read('settings/SettingsDropdown.vue')
const SETTINGS_CSS = read('settings/style.css')
const NOTIFY_HOST = read('shared/notify/NotifyHost.vue')
const FILES_TAB = read('content-mgmt/components/tabs/FilesTab.vue')

const GATE = '@media (prefers-reduced-motion: reduce)'

/* ── CSS helpers ───────────────────────────────────────────────────────────── */

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** Each `@media (prefers-reduced-motion: reduce)` body in `src`. */
function gateBodies(src: string): string[] {
  const out: string[] = []
  let at = src.indexOf(GATE)
  while (at !== -1) {
    const open = src.indexOf('{', at)
    let depth = 0
    let i = open
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    out.push(src.slice(open + 1, i))
    at = src.indexOf(GATE, i)
  }
  return out
}

/** Drop every `@…` block/statement, so what remains is top-level rules only. */
function withoutAtRules(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    if (css[i] !== '@') {
      out += css[i]
      i++
      continue
    }
    const semi = css.indexOf(';', i)
    const open = css.indexOf('{', i)
    if (semi !== -1 && (open === -1 || semi < open)) {
      i = semi + 1 // @import "x.css";
      continue
    }
    let depth = 0
    let j = open
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    i = j + 1
  }
  return out
}

/** `selector { body }` pairs of a brace-free CSS fragment. */
function topRules(css: string): { selector: string; body: string }[] {
  const rules: { selector: string; body: string }[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(css)) !== null) {
    rules.push({ selector: squash(m[1]), body: m[2] })
  }
  return rules
}

const ANIMATES = /(?:^|[;\s])(transition|animation)\s*:/

/** Every top-level rule in `css` that declares transition/animation must be
 *  neutralised by the file's ONE gate. `.st-blob--a` counts as covered by a
 *  gated `.st-blob` — the declaration lives on the modifier, the sweep on the
 *  base class. */
function expectAllAnimatedRulesGated(rawCss: string, label: string): void {
  const css = stripComments(rawCss)
  const gates = gateBodies(css)
  expect(gates, `${label} must have exactly one reduced-motion gate`).toHaveLength(1)
  const gated: string[] = []
  for (const rule of topRules(gates[0])) {
    for (const sel of rule.selector.split(',')) gated.push(squash(sel))
  }
  const animated = topRules(withoutAtRules(css)).filter((r) => ANIMATES.test(r.body))
  expect(animated.length, `${label} should still animate something`).toBeGreaterThan(0)
  const ungated: string[] = []
  for (const rule of animated) {
    for (const sel of rule.selector.split(',').map(squash)) {
      if (!gated.some((g) => g.length > 0 && (sel === g || sel.startsWith(g)))) ungated.push(sel)
    }
  }
  expect(ungated, `${label}: animated selectors missing from the gate`).toEqual([])
}

const scopedStyle = (sfc: string): string => {
  const start = sfc.indexOf('<style scoped>')
  expect(start, 'scoped <style> block expected').toBeGreaterThan(-1)
  return sfc.slice(start + '<style scoped>'.length, sfc.indexOf('</style>', start))
}

/* ── A4: settings springs ──────────────────────────────────────────────────── */

describe('A4 — settings build answers prefers-reduced-motion', () => {
  it('SettingsApp opts the whole subtree in, and drives initial/transition itself', () => {
    expect(SETTINGS_APP).toContain('<MotionConfig reduced-motion="user"')
    expect(SETTINGS_APP).toContain('useReducedMotion')
    expect(SETTINGS_APP).toContain("import { MotionConfig, motion, useReducedMotion } from 'motion-v'")
  })

  it('no spring survives outside reveal(): every motion node binds reveal(), 0 inline :initial', () => {
    // Count-free on purpose: the invariant is "every animated node goes through
    // the ONE gated helper", not a fixed number of cards. A page gaining or
    // losing a panel must not need this test edited, while a hand-written
    // `:initial="{ opacity: 0 }"` still fails it.
    const motionNodes = SETTINGS_APP.match(/<motion\.[a-z]+/g) ?? []
    expect(motionNodes.length).toBeGreaterThan(0)
    expect((SETTINGS_APP.match(/v-bind="reveal\(/g) ?? [])).toHaveLength(motionNodes.length)
    expect((SETTINGS_APP.match(/:initial="\{/g) ?? [])).toHaveLength(0)
    expect((SETTINGS_APP.match(/:transition="\{/g) ?? [])).toHaveLength(0)
  })

  it('the config owns matchMedia — the component never sniffs it', () => {
    expect(SETTINGS_APP).not.toContain('matchMedia')
    expect(SETTINGS_DROPDOWN).not.toContain('matchMedia')
  })

  it('SettingsDropdown gates its menu spring AND its JS scroll', () => {
    expect(SETTINGS_DROPDOWN).toContain("from 'motion-v'")
    expect(SETTINGS_DROPDOWN).toContain('useReducedMotion')
    expect(SETTINGS_DROPDOWN).toContain('const menuMotion = computed(')
    expect(SETTINGS_DROPDOWN).toContain("behavior: reduceMotion.value ? 'auto' : 'smooth'")
    expect(SETTINGS_DROPDOWN).not.toContain(':transition="{ type: \'spring\'')
  })

  it('every animated rule in SettingsApp scoped CSS is inside its one gate', () => {
    expectAllAnimatedRulesGated(scopedStyle(SETTINGS_APP), 'SettingsApp.vue')
  })

  it('the html/body theme cross-fade in settings/style.css is gated', () => {
    expectAllAnimatedRulesGated(SETTINGS_CSS, 'settings/style.css')
  })
})

/* ── A5 / shortlist #2: the toast stack ────────────────────────────────────── */

describe('A5 — NotifyHost is motion-v, and its CSS keyframes are gone', () => {
  it('no @keyframes and no enter/leave/move classes survive', () => {
    expect((stripComments(NOTIFY_HOST).match(/@keyframes/g) ?? [])).toHaveLength(0)
    expect(NOTIFY_HOST).not.toContain('mv-toast-enter-active')
    expect(NOTIFY_HOST).not.toContain('mv-toast-leave-active')
    expect(NOTIFY_HOST).not.toContain('.mv-toast-move')
    // one <style> block only: the unscoped keyframe block is gone (the second
    // hit below is prose in the script comment that explains its removal).
    expect((stripComments(NOTIFY_HOST).match(/^<style/gm) ?? [])).toHaveLength(1)
  })

  it('choreography is AnimatePresence + motion.div layout, gated twice over', () => {
    expect(NOTIFY_HOST).toContain('AnimatePresence')
    expect(NOTIFY_HOST).toContain('motion.div')
    expect(NOTIFY_HOST).toContain(':layout="!reduceMotion"')
    expect(NOTIFY_HOST).toContain('<MotionConfig reduced-motion="user"')
    expect(NOTIFY_HOST).toContain('useReducedMotion')
    expect(NOTIFY_HOST).not.toContain('matchMedia')
  })

  it('keeps the untouchables: z-index 10002 and the four type colours', () => {
    expect(NOTIFY_HOST).toContain('z-index: 10002')
    for (const hex of ['#34d399', '#ef4444', '#f59e0b', '#6366f1']) {
      expect(NOTIFY_HOST, `${hex} is a deliberate constant, not a token`).toContain(hex)
    }
    expect(NOTIFY_HOST).toContain('font-family: var(--font,')
  })

  it('exactly one gate, and it neutralises the one transition left', () => {
    expectAllAnimatedRulesGated(scopedStyle(NOTIFY_HOST), 'NotifyHost.vue')
  })
})

/* ── shortlist #5: the thumb decode reveal ─────────────────────────────────── */

describe('#5 — FilesTab thumbnail reveal is motion-driven and gated', () => {
  it('the img is a motion.img and the class-driven opacity transition is gone', () => {
    expect(FILES_TAB).toContain('<motion.img')
    expect(FILES_TAB).not.toContain('transition: opacity')
    expect(FILES_TAB).not.toContain('.tm-thumb-img--loaded {')
    expect(FILES_TAB).toContain('useReducedMotion')
    const thumb = topRules(stripComments(scopedStyle(FILES_TAB))).find(
      (r) => squash(r.selector) === '.tm-thumb-img',
    )
    expect(thumb, '.tm-thumb-img rule must still exist').toBeTruthy()
    expect(thumb!.body).not.toContain('opacity')
    expect(thumb!.body).not.toContain('transition')
  })

  it('the skeleton pulse keeps its single gate (the count stays honest)', () => {
    const css = scopedStyle(FILES_TAB)
    expect(gateBodies(css)).toHaveLength(1)
    expect(css).toContain('animation: tm-thumb-pulse 1.6s ease-in-out infinite')
    expect(gateBodies(css)[0]).toContain('.tm-thumb-skeleton')
  })
})
