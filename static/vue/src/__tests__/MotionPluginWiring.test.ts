import { describe, expect, it } from 'vitest'

import {
  BUNDLE_ENTRIES,
  DECLARED_RANGE,
  IMPORT_MOTION_PLUGIN,
  INSTALLED_MANIFEST,
  REGISTER,
  countMatching,
  countOf,
  NON_VUE_ENTRIES,
  entryModulesOf,
  installedPath,
  lineCount,
  motionFacts,
  readText,
  readTypesVia,
  reExportTarget,
  required,
  viteConfigs,
} from './motionPluginSources'

/* ═══════════════════════════════════════════════════════════════
 * MotionPlugin wiring (plan task 27) — the DECLARED-vs-WIRED guard.
 *
 * The plan says "nothing to connect": `motion-v` is already in `package.json` and
 * already installed by `mediavault/mediavault.ts`. This suite exists because
 * "already correct" is the one state nobody re-checks. It reads the real files off
 * disk — package.json, the lock, the INSTALLED manifest, five bundle entries — and
 * pins four invariants:
 *
 *   1. `motion-v` is declared EXACTLY ONCE, in `dependencies`, at the plan range.
 *      A second `"motion-v"` key parses to the LAST one and installs twice.
 *   2. The lock resolves EXACTLY ONE instance, and the installed manifest AGREES
 *      with it. Declared ≠ installed: a range with no match under `node_modules`
 *      type-checks fine (TS degrades the unresolved import) and then throws in the
 *      browser, where no suite in this repo is watching. That is the finding.
 *   3. The mediavault entry imports it once and installs it ONCE, BEFORE
 *      `app.mount()` — a registration after the mount lands on nothing.
 *   4. EVERY build installs it exactly once. See the helper: the brief's "not in any
 *      other bundle entry" is FALSE for this tree — all five do — so the invariant
 *      is per-build uniqueness, which is what a duplicate actually breaks.
 *
 * NO MOTION IS INTRODUCED HERE. Task 28 owns animation, and every animation in this
 * codebase owes a `prefers-reduced-motion` gate (117 occurrences / 72 files). This
 * file adds zero animation and asserts wiring only.
 * ═══════════════════════════════════════════════════════════════ */

const FACTS = motionFacts()

/** The two files task 27 added, for the self-scan and the ceiling. */
const GUARD = 'src/__tests__/MotionPluginWiring.test.ts'
const SOURCES = 'src/__tests__/motionPluginSources.ts'
const NEW_FILES: readonly string[] = [GUARD, SOURCES]

/** The entry the plan names, resolved through the helper's table. */
const MEDIAVAULT_ENTRY = required(
  BUNDLE_ENTRIES.find((entry) => entry.input === 'src/mediavault/mediavault.ts'),
  'the mediavault table row',
)
const MEDIAVAULT_SRC = readText(MEDIAVAULT_ENTRY.site)

describe('motion-v (task 27) — declared EXACTLY once', () => {
  it('has exactly one "motion-v" key in the raw bytes', () => {
    // Raw bytes, not the parsed object: `JSON.parse` silently keeps the LAST of a
    // duplicated key, so a second declaration is invisible to any object-level
    // assertion. Only counting the source text can see it.
    expect(countOf(FACTS.pkgRaw, '"motion-v"')).toBe(1)
    expect(FACTS.pkgRaw).toContain(`"motion-v": "${DECLARED_RANGE}"`)
  })

  it('is a RUNTIME dependency at the plan range, and never a devDependency', () => {
    expect(FACTS.declaredRange).toBe(DECLARED_RANGE)
    // It ships to the browser: MotionPlugin is installed onto the root app of five
    // bundles, so a devDependency would break every production build.
    expect(FACTS.devDeps).not.toHaveProperty('motion-v')
  })

  it('is NOT nested under another package in the lock', () => {
    expect(FACTS.resolvedKeys).toHaveLength(1)
    expect(FACTS.resolvedKeys[0]).toBe('node_modules/motion-v')
  })
})

describe('motion-v (task 27) — ONE resolved instance, and it is the declared one', () => {
  it('resolves to a single key whose version the declared range admits', () => {
    expect(FACTS.resolvedVersion).toBe(DECLARED_RANGE.slice(1))
    // The lock's ROOT project must state the SAME range as package.json, else the
    // lock describes a different manifest than the one being shipped.
    expect(FACTS.lockRootRange).toBe(DECLARED_RANGE)
    expect(typeof FACTS.resolvedUrl).toBe('string')
  })

  it('is GENUINELY INSTALLED: the manifest exists on disk and matches the lock', () => {
    // THE test this whole guard exists for. A range in package.json with nothing
    // under `node_modules` is UNMET: it still type-checks, and it fails only in a
    // browser at `app.use(MotionPlugin)`.
    expect(FACTS.installedName, `${INSTALLED_MANIFEST} is missing — declared but NOT installed`).not.toBeNull()
    expect(FACTS.installedName).toBe('motion-v')
    expect(FACTS.installedVersion).toBe(FACTS.resolvedVersion)
    // `exports` is what makes `from 'motion-v'` resolvable at all.
    expect(FACTS.typesEntry).not.toBeNull()
  })

  it('really exports MotionPlugin AS A PLUGIN, which is what app.use() requires', () => {
    // Resolved THROUGH the installed `exports` map, so a repack that moves the
    // declarations fails here instead of passing against a stale filename.
    const runtime = readText(installedPath(required(FACTS.runtimeEntry, 'bare runtime target')))
    expect(runtime).toMatch(/export\s*\{[^}]*\bMotionPlugin\b[^}]*\}/)
    const barrel = installedPath(required(FACTS.typesEntry, 'bare types target'))
    const hop = required(reExportTarget(readText(barrel), 'MotionPlugin'), 'MotionPlugin re-export')
    // `install(app, options)` is the Vue Plugin shape — the receipt that
    // `app.use(MotionPlugin)` is a type-valid call rather than a hope.
    expect(readTypesVia(barrel, hop), 'MotionPlugin must be typed as a Vue Plugin').toMatch(/install:\s*\(\s*app\s*:/)
  })
})

describe('motion-v (task 27) — the mediavault entry installs it EXACTLY once', () => {
  it('imports MotionPlugin once and installs it once', () => {
    // Counted, not `toContain`: a duplicate registration is invisible to a
    // containment check and is precisely the regression worth guarding.
    expect(countMatching(MEDIAVAULT_SRC, IMPORT_MOTION_PLUGIN)).toBe(1)
    expect(countOf(MEDIAVAULT_SRC, REGISTER)).toBe(1)
    expect(MEDIAVAULT_SRC).toContain(REGISTER)
  })

  it('installs it BEFORE app.mount(), so the plugin exists on first render', () => {
    const install = MEDIAVAULT_SRC.indexOf(REGISTER)
    const mount = MEDIAVAULT_SRC.indexOf('app.mount(')
    expect(mount).toBeGreaterThan(-1)
    expect(install).toBeLessThan(mount)
  })

  it('is the mediavault build, and this is its only install site', () => {
    // `mountLightbox()` installs onto its OWN detached app, not this one. Asserted
    // so a future shared-entry refactor cannot make this suite audit the wrong file.
    expect(MEDIAVAULT_ENTRY.input).toBe('src/mediavault/mediavault.ts')
    expect(MEDIAVAULT_ENTRY.site).toBe('src/mediavault/mediavault.ts')
  })
})

describe('motion-v (task 27) — no build installs it TWICE, and no build LOSES it', () => {
  it('every one of the five builds installs MotionPlugin exactly once', () => {
    for (const entry of BUNDLE_ENTRIES) {
      const src = readText(entry.site)
      expect(src, `${entry.site} must be readable off disk`).not.toBe('')
      expect(countMatching(src, IMPORT_MOTION_PLUGIN), `${entry.site} must import MotionPlugin once`).toBe(1)
      expect(countOf(src, REGISTER), `${entry.site} must install MotionPlugin exactly once`).toBe(1)
    }
  })

  it('the site table is honest about the five builds and about the modules they build', () => {
    // A build that is neither in the table nor declared by the config is a build
    // nobody wired. One config now declares all of them, so the "no sixth build"
    // guard moved from counting config files to comparing the config's OWN entry
    // table against the site table: an entry added to the config without a row
    // here — or a row naming a module the config does not build — still goes red.
    expect(BUNDLE_ENTRIES).toHaveLength(5)
    expect(viteConfigs()).toEqual(['vite.config.ts'])
    expect(entryModulesOf(readText('vite.config.ts'))).toEqual(
      [...BUNDLE_ENTRIES.map((entry) => entry.input), ...NON_VUE_ENTRIES].sort(),
    )
    for (const entry of BUNDLE_ENTRIES) {
      expect(readText(entry.input), `${entry.input} must exist on disk`).not.toBe('')
    }
  })

  it('the five install sites are five DIFFERENT files, not one file five times', () => {
    // The vacuity trap in a table-driven guard: a mapping bug pointing every row at
    // the mediavault entry would pass the per-build test above while checking one
    // module five times and leaving four builds unverified.
    const sites = BUNDLE_ENTRIES.map((entry) => entry.site)
    expect(new Set(sites).size).toBe(sites.length)
    // The `BUILD_STEP=lightbox` IIFE and its `src/main.ts` entry are DELETED
    // (2026-11-15), so `lightbox/mount.ts` is no longer a site of its own. The
    // detached app `mountLightbox()` builds is still audited — through the two SPA
    // entries that call it — but no build may name the removed entry again.
    expect(sites).not.toContain('src/lightbox/mount.ts')
    expect(entryModulesOf(readText('vite.config.ts'))).not.toContain('src/main.ts')
  })
})

describe('motion-v (task 27) — the oracle: these counts are doing work', () => {
  it('the readers actually read their subjects', () => {
    // `readText` answers '' on an unreadable path and `countOf('', x)` is 0 — so
    // without this the guards above could be green because every subject was empty.
    for (const [what, source, literal] of [
      ['package.json', FACTS.pkgRaw, '"motion-v"'],
      ['mediavault.ts', MEDIAVAULT_SRC, REGISTER],
    ] as const) {
      expect(source.length, `${what} must be readable off disk`).toBeGreaterThan(0)
      expect(countOf(source, literal), `${what} must carry ${literal}`).toBeGreaterThan(0)
    }
    expect(FACTS.installedName).not.toBeNull()
    expect(FACTS.lockPackageCount).toBeGreaterThan(0)
    expect(lineCount(MEDIAVAULT_ENTRY.site)).toBeGreaterThan(0)
  })

  it('three counters on one file return three different numbers', () => {
    // The discrimination proof. In `mediavault.ts` the bare word occurs twice
    // (import + install), the install literal once, the import STATEMENT once. If
    // counting were broken — `lastIndex` reuse, a sticky regex, a stubbed reader —
    // these three would collapse onto each other.
    expect(countOf(MEDIAVAULT_SRC, 'MotionPlugin')).toBe(2)
    expect(countOf(MEDIAVAULT_SRC, REGISTER)).toBe(1)
    expect(countMatching(MEDIAVAULT_SRC, IMPORT_MOTION_PLUGIN)).toBe(1)
  })

  it('adds no motion and no escape hatches of its own', () => {
    // Task 27 is wiring only; an animation introduced here would arrive ungated,
    // the regression class this file must not add. The escapes are SPLIT, never
    // verbatim: this file names what it bans, so a literal containment check reads
    // its own list. The trap `GalleryHoverOverlaySourceGuard.test.ts:167` records
    // for a bare `meta`.
    const escapes = [`as ${'any'}`, `@ts-${'ignore'}`, `@ts-${'expect-error'}`]
    for (const path of NEW_FILES) {
      const source = readText(path)
      expect(source, `${path} must be readable`).not.toBe('')
      for (const escape of escapes) expect(source, escape).not.toContain(escape)
    }
  })

  it('both new files stay inside the 250-line ceiling', () => {
    // Per file, never against a joined count — that would count both once.
    for (const path of NEW_FILES) {
      const lines = lineCount(path)
      expect(lines, `${path} is ${lines} lines`).toBeGreaterThan(0)
      expect(lines, `${path} is ${lines} lines`).toBeLessThanOrEqual(250)
    }
  })
})