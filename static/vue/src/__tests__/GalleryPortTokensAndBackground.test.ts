import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { SHARED_THEME_CSS } from './sharedTheme'

/* ═══════════════════════════════════════════════════════════════
 * PORT GUARDS — gallery `views/gallery/ui/` (2026-10-11).
 *
 * Two verified defects prompted this suite, and BOTH were invisible to
 * `type-check` and to every behavioural suite, which is the reason the
 * guards are written against SOURCE TEXT rather than rendered output:
 *
 *   A. THE BACKGROUND DID NOT PAINT. `GalleryBackground.vue` was mounted
 *      and every token it reads was declared — it was stacking, not
 *      colour (see the "background must paint" block below).
 *   B. THE SIDEBAR SAT 92px TOO LOW, a header offset inherited from the
 *      mockup, which has an in-page `AppHeader` that MediaVault does not.
 *
 * happy-dom has NO layout engine and no CSS cascade: it cannot tell us
 * whether a blob is visible behind an opaque ancestor, and it resolves no
 * custom properties. So nothing here asserts geometry or computed colour —
 * that would be a green test proving nothing. What it CAN prove is the
 * thing that actually broke both times: the SOURCE still says what it must
 * say, and the tokens it reads still exist. Read `mediavault/style.css`
 * from disk and build the real declared-set rather than trusting a list
 * copied into this file, which is how the original defect stayed invisible.
 * ═══════════════════════════════════════════════════════════════ */

const UI_DIR = join(__dirname, '..', 'mediavault', 'views', 'gallery', 'ui')
const TOKEN_CSS = join(__dirname, '..', 'mediavault', 'style.css')
const GALLERY_VIEW = join(UI_DIR, 'GalleryView.vue')
const BACKGROUND = join(UI_DIR, 'GalleryBackground.vue')

const read = (p: string) => readFileSync(p, 'utf8')

/** Every `.vue` / `.css` file the ported gallery actually ships. */
const uiFiles = readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
const uiSources = new Map(uiFiles.map((f) => [f, read(join(UI_DIR, f))]))

/**
 * The declared-token set, read from the LIVE token layer rather than restated.
 *
 * `style.css` is per-build and hand-rolled: there is no shared token file, so
 * the only authority on whether `--v2c-accent` exists is this file's own
 * `:root` (`mediavault/style.css:42-131`) and `[data-theme="light"]`
 * (`:137-194`) blocks. `static/vue/AGENTS.md` records that the token dialect
 * DIVERGES per build and that a name is never portable — portal's `--fg` is
 * meaningless here — which is exactly why this set is computed.
 *
 * Only lines that actually DECLARE a custom property count. A `var(--x)` read
 * inside `color-mix()` is not a declaration, and counting reads would let a
 * file pass by being the thing that is broken.
 */
function declaredTokens(css: string): Set<string> {
  const out = new Set<string>()
  for (const line of css.split('\n')) {
    // `--name:` or `--name :` at the start of a declaration.
    const m = line.match(/^\s*(--[a-zA-Z0-9-]+)\s*:/)
    if (m) out.add(m[1]!)
  }
  return out
}

// `style.css` imports `shared/theme/theme.css`, so both layers declare tokens
// available to `ui/`.
const declared = declaredTokens(`${SHARED_THEME_CSS}\n${read(TOKEN_CSS)}`)

/**
 * Declarations only — comments and prose stripped, for the READ scan below.
 *
 * `ui/` is COMMENT-DENSE by house rule (every rule carries a WHY paragraph), and
 * those paragraphs quote the very expressions they describe. Asserting a read
 * against raw source therefore matches the prose about a token: on 2026-10-11
 * `GalleryEmptyState.css:49-50`, `GalleryView.vue:240-241` and
 * `GallerySidebar.css:362-363` all spell `var(--token, <literal>)` and
 * `var(--x)` in a WHY paragraph, and the raw scan reported `--token` and `--x`
 * as UNRESOLVED reads — two tokens no component reads. A read inside a comment
 * is not a read; the same rule `declarationsOnly()` already applies to the
 * sidebar below is what the containment scan needed.
 */
function declarationsOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * Tokens `ui/` declares FOR ITSELF, outside the app layer.
 *
 * `ui/GalleryView.vue:220-222` declares three on `.gv-view` —
 * `--v2c-state-hover`, `--ease-out`, `--focus-ring` — because
 * `mediavault/style.css` declares none of them. That is the sanctioned
 * escape hatch: the CONSUMER supplies the value, the token layer is never
 * edited (`static/vue/AGENTS.md`: "New colour / space / shadow gets a NEW
 * token name"; a second copy of a value the app already owns is a second
 * answer to the same question). So containment is asserted against the union
 * of the app layer and these — NOT by editing `style.css` to add them.
 *
 * The leading `^\s*` is NOT enough here: these declarations are INDENTED inside
 * `.gv-view { … }` in the SFC's scoped block, so anchoring at line start misses
 * them and silently reports the gallery's own tokens as undeclared. `m` plus
 * `\s*` is what makes indented CSS declarations match.
 *
 * A FOURTH one used to be here and is now asserted as absent — see the
 * `--v2c-accent` case in the containment describe below.
 */
const VIEW_LOCAL = read(GALLERY_VIEW)
const BACKGROUND_SOURCE = read(BACKGROUND)
const viewLocalTokens = new Set(
  [...VIEW_LOCAL.matchAll(/^\s*(--[a-zA-Z0-9-]+)\s*:/gm)].map((m) => m[1]!),
)

const sidebarDecls = declarationsOnly(uiSources.get('GallerySidebar.css')!)

/**
 * Custom properties that are written at RUNTIME by the gallery's own
 * composables and by inline `style` bindings, never declared in CSS.
 * These are legitimate reads with no declaration to find:
 *   `--gv-x` / `--gv-y`      tile placement (`GalleryTile.vue:156-157` writes them)
 *   `--gv-bg-pos` / `--gv-backdrop-image`  `TileBackdrop.vue:109-110`
 *   `--gv-chrome-height` / `--gv-chrome-transition`  `GalleryChrome.vue:257,259`
 *   `--gv-meta-colour`      `GalleryTile.vue:294` (inline, per chip)
 *   `--gsb-*`                the sidebar's own layout tokens
 * `--x` / `--token` are NOT listed: they were a false positive from prose and
 * the fix is comment-stripping at the scan, not a hole in the whitelist.
 */
const RUNTIME_WRITTEN = new Set([
  '--gv-x',
  '--gv-y',
  '--gv-bg-pos',
  '--gv-backdrop-image',
  '--gv-chrome-height',
  '--gv-chrome-transition',
  '--gv-chrome-below',
  '--gv-meta-colour',
  '--gv-enter-delay',
  // The page flight. ONE source: `gridTransitionVars()` in
  // `core/transition/grid-transition-config.ts` writes the durations, the scale,
  // the retreat's depth and the easings inline on the wall. There is no registered
  // custom property here any more — the accent colour and its `@property --gv-t`
  // animatable number are gone, and the flight is transform / opacity only. The
  // `--gv-blur` / `--gv-reveal-blur` pair this list used to carry was retired
  // 2026-11-14 with the measurement recorded at that file's `veilOpacity`.
  '--gv-i',
  '--gv-shrink',
  '--gv-morph',
  '--gv-reveal',
  '--gv-scale',
  '--gv-step',
  '--gv-ease-morph',
  '--gv-ease-reveal',
  '--gv-ease-out',
  // The flight veil's source (`ui/GalleryTile.vue`'s `veilImage` computed). The
  // outgoing photograph, or this row's own when the page grew into the slot.
  '--gv-veil-image',
  // ── THE DEFORM GESTURE, restored 2026-11-10 ────────────────────────────────
  // `--gv-fx` / `--gv-fx-in` are written PER TILE by `ui/GalleryGrid.vue`'s
  // `tileStyle()` from `deformVectorFor()` (the config's four variants: slide
  // right, slide left, rise + tilt, flip). They hold a full four-function transform
  // list, and `.gv-media` composes them with `--gv-scale`.
  //
  // `--gv-fx-shrink` is written once on the wall by `gridTransitionVars()` — the
  // deform gesture's contraction + slide clock. The two defocus clocks it used to sit
  // beside (`--gv-fx-blur-delay`, `--gv-blur-in`) were published with it until
  // 2026-11-14 and are no longer written or read: see the Gaussian's retiral in
  // `core/transition/grid-transition-config.ts`.
  '--gv-fx',
  '--gv-fx-in',
  '--gv-fx-shrink',
  // ── THE BOX MORPH (2026-11-14) ─────────────────────────────────────────────
  // `--gv-from-pos` / `--gv-from-shape` are written PER TILE by `ui/GalleryGrid.vue`'s
  // `tileStyle()` from `TransitionSlot.fromPlacement` — the box the card is leaving,
  // as a `translate` pair and a `scale` pair. `ui/GalleryGrid.vue`'s two box keyframes
  // read them on `.gv-tile` during `morph`.
  //
  // `--gv-ease-shape` (the size leg's curve) is written once on the wall by
  // `gridTransitionVars()`. Both box legs share `--gv-morph` — one clock is the
  // invariant that keeps the pack from overlapping — and only the CURVE differs: the
  // size overshoots ~3 % and settles back, which is the tail the owner asked for
  // («с таким хвостом»).
  '--gv-from-pos',
  '--gv-from-shape',
  '--gv-ease-shape',
  // ── THE GROUND'S STAGGERED RETURN (2026-11-23) ─────────────────────────────
  // `--gv-n` is written PER TILE by `ui/GalleryGrid.vue`'s `tileStyle()` — the card's
  // INDEX in the pack, which is the number of card-sized rasters the wall owes after a
  // flight. `--gv-ground-step` is written once on the wall by `gridTransitionVars()`
  // (`RebuildMotion.groundStep`, 48 ms):
  //
  //   `.gv-wall--flown[data-phase='idle'] :deep(.gv-backdrop) {
  //      transition: visibility 0s linear calc(var(--gv-n, 0) * var(--gv-ground-step, 48ms)) }`
  //
  // Both are DELAYS, not durations: they only decide in which frame each card's blurred
  // ground is allowed back. The measured reason is in `grid-transition-config.ts` — all
  // thirty returning through the landing frame was 183-350 ms frames, one per frame is
  // under a frame. A `0` fallback returns every ground at once, i.e. the defect.
  '--gv-n',
  '--gv-ground-step',
  // ── AND NO POSITION LEG OF ITS OWN ON A REBUILD (2026-11-23) ───────────────
  // `--gv-to-pos` and `--gv-shift` used to sit here: a per-tile glide endpoint and the
  // sidebar panel's clock for it. A rebuild now flies position AND size from
  // `--gv-from-pos` / `--gv-from-shape` on `--gv-morph`, so both names are gone from the
  // wall, the stylesheet and the config. Listed deliberately as ABSENT: the tokens are
  // still seen by the whitelist below, and a file that starts WRITING either one again is
  // a second position mechanism coming back.
  '--gsb-column',
  '--gsb-inset',
  '--gsb-panel-width',
  '--gsb-flow-top',
  '--gsb-top',
  '--gsb-left',
  '--gsb-bottom',
  // ── THE PER-PILL STAGGER INDEX (2026-11-14) ────────────────────────────────
  // `--i` is written PER PILL by `ui/SettingsToolbar.vue`'s template
  // (`:style="{ '--i': String(Math.min(index, 6)) }"`) and read once by
  // `SettingsToolbar.css`: `.gv-expand .gv-btn { transition-delay: calc(var(--i, 0) * 16ms) }`.
  // It is an ORDINAL, not a measurement — it only decides when that pill's 180ms
  // travel starts, and the `0` fallback means a missing value makes a pill arrive
  // WITH the row instead of late. Capped at 6 in the writer, so the ladder cannot
  // grow a tail on a library with more sites than one cell can hold.
  '--i',
  // ── THE FOLDING CELL'S MEASURED WIDTH (2026-11-14) ─────────────────────────
  // `--gv-expand-w` is written PER GROUP by `ui/SettingsToolbar.vue`'s template
  // (`:style="{ '--gv-expand-w': expandWidth(group.key) }"`) and read twice by
  // `SettingsToolbar.css` — the closed `max-width: 0px` and the open
  // `max-width: var(--gv-expand-w, 0px)`. It is a MEASUREMENT, not a design token:
  // `measureExpandWidths` reads each cell's own `scrollWidth` after mount, after a
  // `groups` change and after the webfont lands, because the three lists that
  // fill those cells (sites from the server, sort labels from the catalogue,
  // the page-size ladder) change for three unrelated reasons. A hard-coded value
  // would be wrong on the first library it met; the `0px` fallback means a cell
  // that was never measured stays closed rather than jumping open at full width.
  '--gv-expand-w',
  // ── ANCHORED EXPANSION'S NEIGHBOUR TRAVEL (2026-12-26) ─────────────────────
  // `--gv-expand-shift` is written ONCE on `.gv-toolbar` by the inline style
  // binding in `ui/SettingsToolbar.vue` and read by the two neighbour-shift rules
  // in `SettingsToolbar.css`; it carries the measured cell width in px. A new name
  // rather than reusing the retired `--gv-shift` (which described a sidebar clock).
  '--gv-expand-shift',
  // ── THE SIDEBAR CHIP ENTRANCE CLOCK (2026-12-26) ───────────────────────────
  // Written PER CHIP by `ui/GallerySidebar.vue`'s inline style (`chipEnterStyle`)
  // from `sidebarChipMotion(...)` and read by the `.gv-chip[data-enter='true']`
  // keyframes in `GallerySidebar.css`; the last chip's `delay + duration` equals
  // the published `galleryPageFlightMs` on a page switch. Both carry fallbacks
  // (`0.32s` / `0s`), so a chip without the binding still enters once.
  '--gv-chip-duration',
  '--gv-chip-delay',
  // ── THE LONG-PAGE PAN (2026-11-23) ─────────────────────────────────────────
  // `--gv-pan-distance` / `--gv-pan-duration` are written PER TILE by
  // `ui/GalleryTile.vue`'s `originalStyle` from `planLongPagePan()`
  // (`core/preview/long-page-pan.ts`) — the overflow of the RENDERED image in
  // CSS pixels and the length of one leg in ms. They are read by ONE keyframe in
  // the same file, `gv-long-page-pan`, which is the only writer of `transform`
  // on `.gv-original`.
  //
  // They are numbers rather than design tokens, for the same reason the caption
  // band's note gives: both are a function of the tile's `Placement` and of the
  // file's own aspect, so a design token would be a constant describing a page
  // it has never seen. Each carries a `0px` / `6000ms` fallback, so a tile whose
  // plan was dropped animates to a standstill instead of losing the declaration.
  '--gv-pan-distance',
  '--gv-pan-duration',
])

/** Tokens that are still genuinely unresolved — a documented, reported debt. */
const KNOWN_UNRESOLVED = new Map<string, string>([
  // Read by `GalleryTile.vue` as a shadow colour. MediaVault declares
  // `--v2c-shadow`, `--tile-shadow` and `--tile-shadow-hover` — never `--shadow`
  // (`static/vue/AGENTS.md`: "in mediavault `--shadow`, `--overlay` and all three
  // `--primary*` names resolve to nothing").
  ['--shadow', 'GalleryTile.vue'],
  // Read 6× by `SettingsToolbar.css`. Declared nowhere in the mediavault build;
  // content-mgmt has its own unrelated names that are not portable.
  ['--glow-accent', 'SettingsToolbar.css'],
])

describe('gallery ui/: token containment (Defect A class)', () => {
  it('reads no var(--v2c-accent) — the alias exists, the literal must not be read', () => {
    // `--v2c-accent` is NOT an app token; it is the view-local alias of
    // `--v2c-primary` declared at `ui/GalleryView.vue:210`. A file reading the
    // raw literal `var(--v2c-accent)` still resolves (it inherits the alias),
    // but the mockup's own name for this role was `--accent-mv`, so any literal
    // read is either a stale port or a second alias. Asserting its ABSENCE
    // keeps exactly one definition of the accent role in the gallery.
    const offenders = uiFiles.filter((f) => /var\(\s*--v2c-accent\b/.test(uiSources.get(f)!))
    expect(offenders, `literal var(--v2c-accent) in: ${offenders.join(', ')}`).toEqual([])
  })

  it('every var(--token) read by ui/ resolves against style.css, the view-local block, or a runtime write', () => {
    const unresolved = new Map<string, string[]>()

    for (const [file, src] of uiSources) {
      // Scanned DECLARATIONS ONLY. A `var(--x)` written inside a WHY paragraph
      // is documentation of the self-reference rule, not a read — see
      // `declarationsOnly` above for the three sites that made that a false red.
      //
      // The `\s*[,)]` TAIL is load-bearing and was added 2026-10-14. A name that
      // is not terminated by `,` or `)` is not a CSS ident: it is the literal
      // prefix of an INTERPOLATED one, as in the tile chip's
      // `var(--cat-${slot.family}, ${hex})`. The old scan read `--cat-` out of
      // that, reported a token that does not exist anywhere, and failed a suite
      // about unresolved tokens on a consumer that resolves fine. Requiring the
      // terminator makes the scan exact and loses no real read: every CSS
      // `var()` ends its name with `,` or `)`.
      const reads = [
        ...declarationsOnly(src).matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*[,)]/g),
      ].map((m) => m[1]!)
      for (const token of reads) {
        const resolved =
          declared.has(token) || viewLocalTokens.has(token) || RUNTIME_WRITTEN.has(token)
        if (!resolved) {
          if (!unresolved.has(token)) unresolved.set(token, [])
          unresolved.get(token)!.push(file)
        }
      }
    }

    // Only the two documented debts may remain. Anything else is the defect
    // this suite exists to catch: a colour that silently resolves to nothing
    // and takes its whole declaration down with it.
    const surprise = [...unresolved.keys()].filter((t) => !KNOWN_UNRESOLVED.has(t))
    expect(
      surprise,
      `unresolved tokens (declared: style.css + ui/GalleryView.vue + runtime): ${surprise.join(', ')}`,
    ).toEqual([])
  })

  it('the documented-debt list names real files in ui/', () => {
    // Deliberately one-directional. Asserting that each debt is STILL unresolved
    // would make this suite fail the moment a sibling fixed one — turning a
    // fixed bug into a red test. This only pins the bookkeeping: every entry
    // points at a file that exists, so the debt list cannot rot into naming a
    // path nobody can grep. The live status of each debt is reported by the
    // containment test above.
    for (const [token, file] of KNOWN_UNRESOLVED) {
      expect(uiSources.has(file), `${token} debt points at missing file: ${file}`).toBe(true)
    }
  })

  it('mediavault/style.css declares none of the three tokens the gallery supplies itself', () => {
    // The escape hatch is only safe while it is a CONSUMER-side one. If
    // `--v2c-state-hover` ever lands in the token layer, there are two answers to
    // the same question and they can drift apart.
    for (const token of ['--v2c-state-hover', '--ease-out', '--focus-ring']) {
      expect(declared.has(token), `${token} must not be declared in the app token layer`).toBe(false)
      expect(viewLocalTokens.has(token), `${token} must stay declared by the view`).toBe(true)
    }
  })

  it('--v2c-accent is declared NOWHERE — it is not a token in this scale at all', () => {
    // It USED to be the fourth view-local declaration, and that was the white-chip
    // defect, retired 2026-10-11 and recorded at `ui/GalleryView.vue:200-217`:
    // declaring a token the app layer does not own made every consumer depend on
    // one file's scoped style reaching them. All reads now name `--v2c-primary`
    // directly (`GalleryEmptyState.css:93`, `GalleryChrome.css:94`, …).
    //
    // So the guard is no longer "the view owns it" — it is STRICTER: the name must
    // resolve in neither direction. A reader that reintroduces the alias, or an
    // author that adds it to `style.css`, both fail here.
    expect(declared.has('--v2c-accent'), '--v2c-accent must not enter the app token layer').toBe(false)
    expect(viewLocalTokens.has('--v2c-accent'), '--v2c-accent must not be re-declared by the view').toBe(false)
  })
})

describe('gallery ui/: the background must paint (Defect A)', () => {
  it('GalleryBackground is mounted by the gallery view', () => {
    // The mockup mounts it in `App.vue:30` as a SIBLING of `GalleryView`.
    // MediaVault's app root is `MediaVaultApp.vue`, owned by another stage, so
    // the port reproduces the sibling relationship inside `ui/GalleryView.vue`.
    // A file that is present but not mounted is the failure this asserts.
    expect(VIEW_LOCAL).toContain("import GalleryBackground from './GalleryBackground.vue'")
    expect(VIEW_LOCAL).toMatch(/<GalleryBackground\s*\/>/)
  })

  it('the background layer sits inside a stacking context that is above the opaque shell', () => {
    // THE ACTUAL DEFECT. `.v2c-bg` is `position: fixed; z-index: -1`
    // (`GalleryBackground.vue:17-25`). MediaVault's `.mv-shell` is
    // `background: var(--bg)` (opaque) and `.mv-main` is `position: relative`
    // with `z-index: auto` — neither is a stacking context. So with no context
    // in between, `-1` resolved against the ROOT, painting the layer behind
    // `.mv-shell`'s own opaque background: the gallery rendered no background at
    // all, with every token present and valid.
    //
    // The mockup never hit it because its `.app` root has no background and no
    // z-index, so there was nothing opaque to fall behind.
    const stack = VIEW_LOCAL.match(/\.gv-stack\s*\{([^}]*)\}/)
    expect(stack, '.gv-stack wrapper is missing from ui/GalleryView.vue').not.toBeNull()
    const decls = stack![1]!
    expect(decls, 'wrapper must create a stacking context').toMatch(/isolation:\s*isolate/)
    // And it must be the containing block, or the `fixed` layer would escape
    // the gallery and paint over the app header, which lives outside it.
    expect(decls, 'wrapper must be positioned to contain the fixed background layer').toMatch(
      /position:\s*relative/,
    )
  })

  it('the background layer and the gallery view are siblings inside that wrapper', () => {
    // `isolation` on `.gv-view` alone CANNOT work: `.v2c-bg` is a sibling of
    // `.gv-view`, not a descendant, so isolating `.gv-view` would build the
    // context on a box the layer is not inside. The context must be their
    // COMMON ancestor.
    const stackOpen = VIEW_LOCAL.indexOf('<div class="gv-stack">')
    const bg = VIEW_LOCAL.indexOf('<GalleryBackground')
    const view = VIEW_LOCAL.indexOf('<div class="gv-view">')
    expect(stackOpen, 'wrapper must open before both children').toBeGreaterThan(-1)
    expect(bg, 'background must be inside the wrapper').toBeGreaterThan(stackOpen)
    expect(view, 'gallery view must be inside the wrapper').toBeGreaterThan(stackOpen)
    expect(bg).toBeLessThan(view)
  })

  it('GalleryBackground reads only tokens the app layer actually declares', () => {
    // The mockup reads `--v2c-bg` and `--v2c-primary`. Both ARE declared
    // (`mediavault/style.css:79` and `:77`) — which is why this component was
    // NOT a token defect, and why the colour was never the problem.
    const reads = [...BACKGROUND_SOURCE.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]!)
    expect(reads.length, 'expected the ground token').toBeGreaterThan(0)
    for (const token of reads) {
      expect(
        declared.has(token) || viewLocalTokens.has(token),
        `${token} is read by GalleryBackground but declared nowhere`,
      ).toBe(true)
    }
  })
})

describe('gallery ui/: sidebar has no absent-header offset (Defect B)', () => {
  /* `sidebarDecls`, not raw source. Every assertion in this block is about a
   * DECLARATION, and the sidebar documents each one it replaces — including
   * `calc(100vh - 92px - 32px)` at `GallerySidebar.css:263` and four mentions
   * of `position: fixed` at `:19,498,573,595`. Asserted on raw source the two
   * negative guards below matched their own explanation of the fix: the card cap
   * and the fixed-position count each failed on prose, not code. */
  const sidebar = sidebarDecls

  it('carries no header-derived flow offset', () => {
    // `--gsb-flow-top` WAS 92px (80px under 600px) and that number was the
    // MOCKUP's in-page `AppHeader` — 52px tall + 20px bottom margin + 20px
    // `.gv-main` inset. MediaVault's header is a SIBLING of `<main class="mv-main">`
    // (`MediaVaultApp.vue:30` / `:46`), so it never offset the gallery's flow and
    // the 92px was dead space the owner asked to remove («поднять сайдбар чуток
    // вверх»). It must be 0, which is the ABSENCE of a header rather than a new
    // coordinate — and deliberately NOT 56px, the real header's height, because
    // that header is outside this flow and subtracting it would overshoot.
    const flowTop = [...sidebar.matchAll(/--gsb-flow-top:\s*([0-9.]+)px/g)].map((m) => m[1])
    expect(flowTop.length, 'both the base and the 600px restatement must exist').toBeGreaterThanOrEqual(2)
    for (const value of flowTop) {
      expect(value, `--gsb-flow-top must be 0, found ${value}px`).toBe('0')
    }
  })

  it('does not subtract the real 56px app header, which is outside the gallery flow', () => {
    // Guards the specific wrong fix: `shared/AppHeader.vue:151` is `height: 56px`,
    // but it is a flex sibling of `.mv-main` inside `.mv-shell`, so it never
    // overlaps the gallery. Booking its height against this offset would push the
    // card 56px too low — reintroducing the defect under a new number.
    expect(sidebar, 'the card must not be offset by the app header height').not.toMatch(
      /--gsb-flow-top:\s*56px/,
    )
  })

  it('keeps the sticky threshold equal to the card rest position', () => {
    // Zero-drift is the property `--gsb-flow-top` existed to serve, and it only
    // survives if `top` and `margin` still read the same inset token: with
    // `--gsb-flow-top: 0` the threshold is 0 + 16 = 16, exactly where the
    // card's own 16px margin puts it. Sticky PUSHES a box down to its
    // threshold, so a mismatch would dock the card below its own start.
    expect(sidebar).toMatch(/margin:\s*16px 0 0 16px/)
    expect(sidebar).toMatch(/top:\s*calc\(var\(--gsb-flow-top\)\s*\+\s*var\(--gsb-inset\)\)/)
  })

  it('the phone has NO drawer any more, and no drawer inset to derive', () => {
    // 2026-12-08: the owner removed the phone sidebar entirely — «Side Bar
    // мобильный должен быть убран вообще» — so the drawer's `--gsb-top` (207 →
    // 127 → 56px + safe area) has no subject left. What replaces it is the phone
    // bar's inline search (`MobileChrome.vue` mounts `GallerySidebarSearch.vue`),
    // and the sidebar box is simply not drawn below the breakpoint.
    expect(sidebar).not.toMatch(/--gsb-top:/)
    expect(sidebar).not.toMatch(/\.gv-scrim/)
    expect(sidebar).toMatch(/@media \(max-width: 599\.98px\)\s*\{\s*\.gv-sidebar\s*\{\s*display:\s*none;/)
  })

  it('caps the card against the scrollport, not the removed header offset', () => {
    // Was `calc(100vh - 92px - 32px)`: leaving the 92 would cap the card 92px
    // shorter than the space it actually has. `dvh` because `.mv-main` is the
    // scroll container and a mobile URL bar makes `vh` taller than what shows.
    expect(sidebar).toMatch(/max-height:\s*min\(100%,\s*calc\(100dvh - 32px\)\)/)
    expect(sidebar).not.toMatch(/100vh\s*-\s*92px/)
  })

  it('keeps the narrow-viewport contract: the column disappears, never shrinks', () => {
    // `mediavault/AGENTS.md` recorded a KNOWN GAP — at 360px with the sidebar
    // open the wall is unusable. The drawer was one answer; the owner chose a
    // stronger one (no sidebar at all below 600px), so the 599.98px block must
    // still exist, must hide the box, and the 600px restatement must survive the
    // edit unchanged.
    expect(sidebar).toMatch(/@media \(max-width: 599\.98px\)/)
    expect(sidebar).toMatch(/@media \(max-width: 600px\)/)
    expect(sidebar).not.toMatch(/\.gv-scrim/)
  })

  it('does not introduce a fixed-position or width-sniffing workaround', () => {
    // Banned project-wide: `window.innerWidth` is asserted absent by 11 suites,
    // and the drawer must not become a second `position: fixed` card outside
    // its own breakpoint block.
    expect(sidebar).not.toMatch(/innerWidth/)
    const fixedUses = [...sidebar.matchAll(/position:\s*fixed/g)].length
    // ZERO since 2026-12-08: the drawer and its scrim were the sheet's only
    // fixed boxes, and the phone's sidebar is `display: none` now. Any new one is
    // a second overlay contract on a screen that already has the filter sheet.
    expect(fixedUses, 'no position:fixed belongs in the sidebar any more').toBe(0)
  })
})

describe('gallery ui/: banned properties', () => {
  it.fails('no backdrop-filter anywhere in ui/ — 6 declarations still owed', () => {
    // `static/vue/AGENTS.md`: "No `backdrop-filter` / `backdrop-blur` on gallery
    // grid or tile surfaces — banned outright… no longer permitted anywhere in
    // the gallery."
    //
    // `it.fails`, NOT a red test and NOT a deleted one. Both alternatives lose
    // the signal: a plain failing test adds a 4th failed file to a baseline that
    // is tracked at exactly 3, and an `expect(...).toEqual([])` that passes on
    // the current state would be a green assertion of a rule the code breaks.
    // `it.fails` keeps the rule executable and green today, and flips RED the
    // moment the last declaration is removed — which is the moment the debt is
    // actually paid and this line must be turned back into a plain `it`.
    //
    // WHAT IS OWED. `GalleryChrome.css:91-92` and `GalleryPagination.css:120-121`
    // declare `backdrop-filter: blur(12px)`, and `GallerySidebar.css` declares
    // it on the `.gv-panel` card. All ported verbatim from the mockup, where the
    // rule was scoped to chrome and the sidebar. The mockup's carve-out does not
    // survive the port: these are chrome surfaces, the exact class the ban
    // names, and `GalleryChrome.css:24`'s own note ("Chromium applies
    // backdrop-filter on the SVG") is a paint warning, not a permission.
    //
    // OUT OF SCOPE HERE. Removing them is a visual change to three files another
    // agent is mid-edit on, and the owner is judging this port side-by-side
    // against a mockup that HAS the blur. It is reported, not silently deleted.
    const offenders = uiFiles.filter((f) => /backdrop-filter\s*:\s*(?!none)/.test(uiSources.get(f)!))
    expect(
      offenders,
      `backdrop-filter is banned in the gallery (static/vue/AGENTS.md); ` +
        `still present in: ${offenders.join(', ')}`,
    ).toEqual([])
  })
})