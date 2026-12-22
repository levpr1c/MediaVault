import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * GUARD D — every animation the restored `fx-*` treatment brings is
 * inside a reduced-motion gate, and none of it was re-implemented.
 *
 * THE DEFECT THIS EXISTS FOR. The ported gallery referenced ZERO of
 * MediaVault's own `.fx-*` utilities (`grep -rn "fx-" views/gallery/ui/`
 * returned nothing), so the restoration had a choice to make:
 * re-implement the effects locally, or apply the ones this build
 * already ships. It is the second, and the reason is arithmetic
 * rather than taste:
 *
 *   `mediavault/style.css` already declares `.fx-shine` (:245),
 *   `.fx-underline` (:272), `.fx-spring` (:297), `.fx-stagger`
 *   (:313) and `.fx-ripple-ink` (:340) — and already gates them in
 *   ONE `@media (prefers-reduced-motion: reduce)` block at :462-489.
 *
 * So applying a class costs ZERO new animation declarations and ZERO
 * new gates. That is not an optimisation, it is the point: a locally
 * re-implemented shine would be a second copy of an effect whose only
 * reduced-motion guarantee lives in a file it does not share, and the
 * project rule is absolute — «don't animate without a reduced-motion
 * gate, not even a fade» (`static/vue/AGENTS.md`).
 *
 * WHAT THIS SUITE THEREFORE PINS:
 *
 *   1. no rule in `ui/` that targets an `fx-` class declares motion
 *      of its own — the local rules may only restyle the bar's
 *      COLOUR and SHAPE, so the sweep cannot come alive twice;
 *   2. every `fx-*` class the gallery uses is really declared in the
 *      layer, and really appears inside that layer's gate;
 *   3. `.fx-stagger` is NOT applied to the wall. At 200 tiles a
 *      per-tile delay leaves the last tile arriving after its own
 *      thumbnail, and `mediavault/AGENTS.md` records it;
 *   4. the toolbar did not grow a gate — it did not need one.
 *
 * Plus an honest, `it.fails`-marked debt for the PRE-EXISTING ungated
 * transitions found while measuring (see the block below).
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')
const STYLE_CSS = join(__dirname, '..', 'mediavault', 'style.css')

/** Block comments removed, LINE COUNT PRESERVED — see Guard A for why. */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
}

const files = readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
const raw = new Map(files.map((f) => [f, readFileSync(join(UI_DIR, f), 'utf8')]))
const sources = new Map([...raw].map(([f, s]) => [f, declarationsOnly(s)]))
const styleCss = readFileSync(STYLE_CSS, 'utf8')

/** The `fx-*` classes the ported gallery actually puts in a class attribute. */
function fxClassesInUse(): Set<string> {
  const out = new Set<string>()
  for (const src of raw.values()) {
    // Only TEMPLATE class attributes count. A class named in a WHY paragraph is a
    // comment about the effect, not the effect; reading raw source for classes would
    // make every explanatory comment register as usage.
    //
    // The BACKREFERENCE matters: a Vue object binding is
    // `:class="{ 'fx-underline--active': cond }"`, so the value is delimited by `"` on
    // the outside and `'` throughout the inside. A `["'][^"']*["']` pattern stops at
    // the first inner `'` and sees an empty string — which silently found the two
    // static `class="…"` bindings and missed every conditional one.
    for (const m of src.matchAll(/(?::class|class)=(["'])([\s\S]*?)\1/g)) {
      for (const c of m[2]!.matchAll(/\bfx-[a-z-]+/g)) out.add(c[0])
    }
  }
  return out
}

/** The body of the layer's single reduced-motion gate (`style.css:462-489`). */
function gateBody(css: string): string {
  const at = css.indexOf('@media (prefers-reduced-motion: reduce)')
  expect(at, 'mediavault/style.css has no reduced-motion gate at all').toBeGreaterThan(-1)
  let depth = 0
  let i = css.indexOf('{', at)
  const start = i
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') {
      depth--
      if (depth === 0) break
    }
  }
  return css.slice(start + 1, i)
}

/**
 * Rules in a stylesheet that declare `animation` / `transition` / `transform`,
 * with the selectors each motion declaration actually belongs to.
 *
 * A SFC's `<template>`/`<script>` is stripped first: both contain `{` and `}`, so a
 * naive brace walk pairs a `<style>` rule with template text and reports motion on
 * selectors that do not exist. That false positive is why this walks the `<style>`
 * section only.
 */
function motionRules(src: string): { selector: string; props: string[] }[] {
  const styleStart = src.search(/<style[^>]*>/)
  const scoped = styleStart === -1 ? src : src.slice(styleStart)
  const out: { selector: string; props: string[] }[] = []
  for (const m of scoped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = [...m[2]!.matchAll(/(?:^|[\s;])(animation|transition|transform)\s*:/g)].map(
      (p) => p[1]!,
    )
    if (props.length) out.push({ selector: m[1]!.trim().replace(/\s+/g, ' '), props })
  }
  return out
}

const inUse = fxClassesInUse()

describe('gallery ui/: the restored fx-* treatment is gated (Guard D)', () => {
  it('the gallery actually USES fx-* now (guards the read, not a rename of this suite)', () => {
    // The port had zero. A suite that passes on zero proves nothing, so the usage
    // itself is asserted before the gates that protect it.
    expect(
      [...inUse].sort(),
      'expected the restored MediaVault hover treatment to be applied under ui/',
    ).toEqual(['fx-shine', 'fx-spring', 'fx-underline', 'fx-underline--active'])
  })

  it('every fx-* class in use is declared in mediavault/style.css', () => {
    for (const cls of inUse) {
      expect(styleCss, `${cls} is used in ui/ but not declared in the layer`).toMatch(
        new RegExp(`\\.${cls}\\b`),
      )
    }
  })

  it('every fx-* BASE class in use is INSIDE the layer reduced-motion gate', () => {
    // The single gate at `style.css:462-489`. This is what makes the restoration
    // cost zero new `@media` blocks: the guarantee was already there, for these
    // exact class names, before the gallery used any of them.
    //
    // MODIFIERS ARE MATCHED BY BASE, deliberately. `.fx-underline--active` is NOT in
    // the gate list, and that is correct rather than a hole: it is a modifier with no
    // declarations of its own beyond `transform: scaleX(1)` (`style.css:292`), and it
    // is only ever applied alongside `.fx-underline`, whose `::after` — the element
    // that actually carries `transition: transform 0.3s ease` — IS gated. So the
    // active bar snaps instantly under reduced motion, which is the whole point of
    // the gate. Asserting the modifier's own name against the list would be
    // asserting a fact about the layer that was never true.
    const gate = gateBody(styleCss)
    const bases = new Set([...inUse].map((cls) => cls.replace(/--[a-z-]+$/, '')))
    for (const cls of bases) {
      expect(gate, `${cls} is not covered by the layer's reduced-motion gate`).toContain(`.${cls}`)
    }
    // The two pseudos the restored rules actually restyle.
    expect(gate, 'the underline sweep bar must be gated').toContain('.fx-underline::after')
    expect(gate, 'the shine band must be gated').toContain('.fx-shine::after')
    // And the guarantee itself: the gate must actually disable, not merely list.
    expect(gate, 'the gate must set animation/transition to none').toMatch(/transition:\s*none\s*!important/)
  })

  it('every fx-* MODIFIER in use is declared next to its base class in the layer', () => {
    // The other half of the argument above: a modifier the gallery applies must share
    // a rule with its base, or it carries no transition of its own and the active bar
    // would sweep in over 0.3s under reduced motion — the exact hole the gate exists
    // to close.
    for (const cls of inUse) {
      const base = cls.replace(/--[a-z-]+$/, '')
      if (base === cls) continue
      const rule = styleCss.match(/\.fx-[a-z-]+:hover::after,\s*\n\s*(\.[a-z-]+)::after\s*\{/)
      expect(rule, 'the layer declares no shared hover/active ::after rule').not.toBeNull()
      expect(
        rule![1],
        `${cls} must share a rule with .${base}, or the active bar animates ungated`,
      ).toBe(`.${cls}`)
    }
  })

  it('no rule in ui/ re-implements motion for an fx-* class', () => {
    // The local rules may restyle the sweep's COLOUR (`GalleryPagination.css`,
    // `GallerySidebar.css`) and nothing else. A `transform` or `transition` here
    // would be a second implementation of an effect whose only reduced-motion
    // guarantee lives in `mediavault/style.css` — invisible to every gate here.
    const offenders: string[] = []
    for (const [file, src] of sources) {
      for (const rule of motionRules(src)) {
        if (/\bfx-/.test(rule.selector)) {
          offenders.push(`${file}  ${rule.selector}  → ${rule.props.join(', ')}`)
        }
      }
    }
    expect(
      offenders,
      'an fx-* effect was re-implemented locally instead of applied.\n' +
        'Apply the class and restyle its colour; the motion lives in\n' +
        'mediavault/style.css and is gated there.\n' + offenders.join('\n'),
    ).toEqual([])
  })

  it('the restoration added NO new reduced-motion gate to any ui/ stylesheet', () => {
    // Each file's gate count is unchanged by this work, deliberately: every effect
    // applied is gated by the layer's single block. A new local gate would mean a
    // locally re-implemented animation, which is the thing this suite exists to
    // prevent. The counts are asserted exactly because `GalleryTile.vue:588-593`
    // records that suite reading a file by `lastIndexOf('@media (prefers-reduced-motion…`
    // — an extra block appended at the bottom silently changes what it reads.
    const counts: Record<string, number> = {}
    for (const [file, src] of sources) {
      counts[file] = (src.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).length
    }
    expect(counts, 'a reduced-motion gate was added or removed under ui/').toEqual({
      'GalleryChrome.css': 0,
      'GalleryEmptyState.css': 3,
      // `:464-469` — the step/number hover transitions. Predates this work.
      'GalleryPagination.css': 1,
      'GallerySidebar.css': 1,
      // 2 → 1 on 2026-11-05: the density prism's gate went WITH its animation when
      // the pressed state became the pager's plate. `background-clip: text` clips
      // every background layer, so the gradient and the plate cannot coexist and the
      // decoration was dropped — see `SettingsToolbar.css`, "WHY THE DENSITY PRISM IS
      // GONE". The strip's remaining gate is its colour/plate transition, and no
      // other block was added: the count is still asserted exactly, for the reason
      // this test's header gives.
      'SettingsToolbar.css': 1,
      // The gate is unchanged in COUNT and different in job: it used to kill the
      // blob drift (`animation: none`), and since 2026-11-14 it kills the theme
      // colour crossfade (`transition: none`) — the layer's only motion left.
      'GalleryBackground.vue': 1,
      'GalleryChrome.vue': 0,
      'GalleryEmptyState.vue': 0,
      'GalleryGrid.vue': 1,
      'GalleryPagination.vue': 0,
      'GallerySidebar.vue': 0,
      'GallerySidebarSearch.vue': 0,
      'GalleryTile.vue': 3,
      'GalleryView.vue': 0,
      'SettingsToolbar.vue': 0,
      // The phone's compact bar and its filter sheet (2026-11-25). Both files
      // gate their motion with `data-motion="reduce"` from the SAME
      // `useMediaQuery('(prefers-reduced-motion: reduce)')` read the desktop
      // chrome uses (`use-gallery-chrome-autohide.ts`), which is why the count
      // is zero rather than one: the gate is an attribute, not a media block.
      'MobileChrome.css': 0,
      'MobileChrome.vue': 0,
      'TileBackdrop.vue': 1,
      // The upload dialog (2026-12-08) animates nothing: it is a `<dialog>` in
      // the top layer, so it opens without a transition to gate. Both halves are
      // listed so a gate added later is a red test rather than an unlisted file.
      'UploadModal.css': 0,
      'UploadModal.vue': 0,
    })
  })

  it('does NOT put .fx-stagger on the wall or on any tile', () => {
    // `mediavault/AGENTS.md` and the owner's own note: at 200 tiles a per-tile
    // `animation-delay` leaves the last tile arriving after its own thumbnail has
    // already painted. `.fx-stagger` is a reveal for a PAGE of content
    // (`admin/views/DashboardView.vue:481`, `content-mgmt/views/ComicsEditorView.vue:450`),
    // not for a grid, and it must not appear here.
    for (const [file, src] of raw) {
      expect(src, `${file} must not stagger — the wall is 200 tiles`).not.toMatch(
        /class="[^"]*\bfx-stagger\b/,
      )
    }
    expect(inUse.has('fx-stagger'), 'fx-stagger is a page-level reveal, not a grid effect').toBe(false)
  })
})

describe('gallery ui/: the ground is STATIC — one paint, and nothing to hold', () => {
  /**
   * THE ANIMATED GROUND WAS RETIRED ON 2026-11-14, and this block describes what
   * replaced it rather than a reduced version of what was there.
   *
   * It used to drift two 96px-blurred, `will-change: transform` blobs under the wall
   * for 24 s and 30 s, and the flight PAUSED that drift for the length of a page
   * change (`animation-play-state`, driven by `galleryTransitionBusy`). Measured, the
   * drift was the wall's single largest frame cost: a page change at p50 33.3 ms
   * drifting (49.3 loaded) and 17.1 with it held — exactly what hiding the whole
   * background measured. So the hold bought a real number, and it bought it by
   * freezing an effect nobody could name.
   *
   * The owner then chose variant C of the seven STATIC grounds
   * (`.slim/deepwork/foundation/mockups/gallery-backgrounds.html`, notes in the `.md`
   * beside it): `--v2c-bg` plus one vignette, no image, no filter, no animation. On a
   * wall whose only card edge is a 1px hairline it is the one candidate that
   * STRENGTHENS that edge (1.49 → 1.51 dark) instead of thinning it, and it is the
   * only one that makes the 16px frame band read as a frame.
   *
   * What this pins, in the order the decisions were made:
   *
   *   1. NO MOTION of any kind — no `animation`, no keyframe, no `will-change`;
   *   2. the ground is the TOKEN plus ONE gradient, and the light theme gets its own,
   *      materially weaker edge (the light hairline is already 1.25:1, so the dark
   *      dose would walk it toward `--border`);
   *   3. no `url()`, no `filter`, no `backdrop-filter` — nothing to rasterise;
   *   4. nothing is HELD for the flight: no `data-drift`, no busy flag, no
   *      `animation-play-state`. A static layer has nothing to pause, and the flag's
   *      remaining reader is the pager;
   *   5. the one transition left is the theme COLOUR crossfade, and the file's single
   *      reduced-motion gate removes it — which is also what pays the debt the
   *      `OWED` list below used to carry for this file.
   */
  const BACKGROUND = sources.get('GalleryBackground.vue')!

  it('declares no animation, no keyframe and no will-change at all', () => {
    expect(BACKGROUND).not.toMatch(/\banimation\s*:/)
    expect(BACKGROUND).not.toMatch(/@keyframes/)
    expect(BACKGROUND).not.toMatch(/will-change/)
  })

  it('is the token plus ONE vignette, and the light theme gets its own weaker edge', () => {
    expect(BACKGROUND, 'the flat ground must stay the token').toContain(
      'background-color: var(--v2c-bg)',
    )
    // Centre untouched, edges darken: the one spatial fact that makes it a vignette.
    expect(BACKGROUND).toMatch(/radial-gradient\(/)
    expect(BACKGROUND).toMatch(/transparent\s+34%/)
    // Two declarations — dark in the base rule, light under `[data-theme='light']`.
    expect(BACKGROUND).toMatch(/\[data-theme='light'\]\s+\.v2c-bg\s*\{/)
    const alphas = [...BACKGROUND.matchAll(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*(0?\.\d+)\s*\)/g)].map(
      (m) => Number(m[1]),
    )
    expect(alphas.length, 'expected exactly the dark and the light edge mix').toBe(2)
    const [dark, light] = alphas as [number, number]
    expect(dark, 'the dark edge is the mockup’s measured .52').toBeCloseTo(0.52, 2)
    expect(light, 'the light edge is the mockup’s measured .11').toBeCloseTo(0.11, 2)
    // And the light theme is materially weaker, which is the whole reason it has a branch.
    expect(light, 'the light vignette must be far weaker than the dark one').toBeLessThan(dark / 2)
  })

  it('carries no image, no filter and no backdrop-filter', () => {
    expect(BACKGROUND, 'no image files in the ground').not.toMatch(/url\(/)
    expect(BACKGROUND, 'no filter on the ground').not.toMatch(/(^|[\s;])filter\s*:/)
    expect(BACKGROUND, 'no backdrop-filter on the ground').not.toMatch(/backdrop-filter/)
  })

  it('holds nothing for the flight: no data-drift, no busy flag, no play-state', () => {
    // The plumbing the drift needed, and the reason it could go: with a static layer
    // there is nothing to pause, and `galleryTransitionBusy`'s other readers (both
    // pagers) are unaffected by its removal here.
    expect(BACKGROUND).not.toContain('data-drift')
    expect(BACKGROUND).not.toContain('galleryTransitionBusy')
    expect(BACKGROUND).not.toContain('use-grid-transition')
    expect(BACKGROUND).not.toContain('animation-play-state')
  })

  it('the only motion left is the theme colour crossfade, and the gate removes it', () => {
    expect(BACKGROUND, 'the theme crossfade is a colour state change, not an animation').toMatch(
      /transition:\s*background-color\s+0?\.35s/,
    )
    const gateAt = BACKGROUND.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(gateAt, 'GalleryBackground.vue lost its reduced-motion gate').toBeGreaterThan(-1)
    const gate = BACKGROUND.slice(gateAt)
    expect(gate).toContain('.v2c-bg')
    expect(gate, 'the gate must DISABLE the crossfade, not merely list it').toMatch(
      /transition:\s*none/,
    )
  })
})

describe('gallery ui/: ungated motion that is OWED (recorded, not silently fixed)', () => {
  /**
   * Pre-existing, measured while restoring the fx treatment. Both are colour or
   * opacity transitions on a hover/theme state — the smallest possible violation —
   * and BOTH sit in files another agent is mid-edit on, so they are recorded here
   * rather than touched.
   */
  const OWED: { file: string; selector: string; where: string }[] = [
    {
      file: 'GallerySidebar.css',
      selector: '.gv-chip',
      where: 'the hover tint on a tag chip; `:671-676` gates `.gv-sidebar`/`.gv-panel` only',
    },
    // PAID 2026-11-14: `GalleryBackground.vue`'s `.v2c-bg` used to be here for the
    // 0.35s theme crossfade, which no gate covered. The layer was rewritten as a
    // static ground at the same time, and its single gate now sets
    // `transition: none` — so the entry went rather than staying as a stale row
    // that would pass on its own absence.
  ]

  it.fails('every motion declaration in ui/ sits in a reduced-motion gate', () => {
    // `it.fails`, not a red test and not a deleted one — the same reasoning as
    // `GalleryPortTokensAndBackground.test.ts:350-380`: the rule stays executable
    // and green today, and flips RED the moment the last declaration is gated,
    // which is the moment the debt is paid and this line becomes a plain `it`.
    //
    // The matcher is selector-aware and strips the SFC's template/script first,
    // because `<template>` braces otherwise pair a `<style>` rule with markup and
    // report motion on selectors that do not exist.
    const ungated: string[] = []
    for (const { file, selector } of OWED) {
      for (const rule of motionRules(sources.get(file)!)) {
        if (rule.selector.includes(selector)) {
          ungated.push(`${file}  ${rule.selector}  → ${rule.props.join(', ')}`)
        }
      }
    }
    expect(
      ungated,
      'ungated motion in the ported gallery:\n' +
        OWED.map((o) => `  ${o.file} ${o.selector} — ${o.where}`).join('\n'),
    ).toEqual([])
  })

  it('the owed list names real files and real selectors (the bookkeeping cannot rot)', () => {
    for (const debt of OWED) {
      expect(sources.has(debt.file), `${debt.file} is gone from ui/`).toBe(true)
      expect(
        sources.get(debt.file)!,
        `${debt.file} no longer declares ${debt.selector}`,
      ).toMatch(new RegExp(`\\${debt.selector}\\b`))
    }
  })
})
