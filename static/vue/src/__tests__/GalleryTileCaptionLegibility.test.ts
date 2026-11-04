import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cssBlock, declaration, readUi, stripSfcComments } from './galleryCss'
import {
  GALLERY_CHIP_ROW_HEIGHT,
  GALLERY_CAPTION_STRIP_MARGIN,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — a tag chip is legible over an ARBITRARY photograph, in
 * BOTH themes, and the darkness that buys it is scoped to the
 * caption surface rather than painted over the picture.
 *
 * ── THE PATTERN, AND WHERE IT COMES FROM ────────────────────────
 * One reference, and it is not a `desing*.md`: the vision2f home
 * page, `mediavault-home-pages/src/vision2f/HomeVision2f.vue`.
 *
 *   :527  `/* darkening overlay — removed, darkening on icon-box and
 *          chip only *\/` — the author deliberately did NOT dim the
 *          whole tile, only the surface that carries text.
 *   :541-543  `.v2c-tile--on .v2c-glow-wrap { filter: brightness(0.5)
 *          saturate(0.5) }` — dim AND desaturate the BACKGROUND layer.
 *   :595-607  `.v2c-icon-box::before { inset: 0; background:
 *          rgba(0,0,0,0.55) }` — a plain dark scrim on the element
 *          that needs it, its content lifted above with `z-index`.
 *
 * Both halves are ported. The backdrop half is a `filter` on the
 * layer's OWN copy of the thumbnail, which is not `backdrop-filter`
 * — that property is banned project-wide on gallery surfaces and is
 * asserted absent from BOTH sheets below.
 *
 * ── WHY THE MEASUREMENT, NOT A SCREENSHOT ───────────────────────
 * happy-dom has no layout and no cascade, so nothing here can see
 * what is painted. What it CAN do is arithmetic, and the arithmetic
 * is the whole claim: the chip's ground is
 *
 *     chipFill  ∘  scrim  ∘  photograph
 *
 * with `color-mix` resolved by the CSS Color 5 srgb rule
 * (alpha-premultiplied) and contrast by WCAG 2.x. Every number in
 * the sheet is READ, not restated: the scrim's stops, the chip's two
 * mixes, the strip's padding/margin/line-height and the five
 * `--cat-*` tokens of both themes. A future retune that lowers the
 * contrast goes red here instead of being noticed at 1440x900.
 *
 * ── MEASURED, PURE-WHITE PHOTOGRAPH, EVERY CHIP ROW ─────────────
 * Worst case is a pure-white photograph (nothing is brighter) swept
 * over every pixel of every chip box, all five tag families, both
 * themes:
 *
 *   2026-10-14, scrim plateau 0.72, NO blur
 *             dark  7.47:1   light  5.56:1
 *   2026-10-14, scrim plateau 0.72 + THE BLURRED COPY (shipped)
 *             dark  7.47:1   light  5.56:1   ← the sweep's floor, and it is
 *                                                the SHORT tile at 4 rows,
 *                                                where the band's percentage
 *                                                arms put the ramp out of
 *                                                reach of the top row
 *   2026-10-27, the same sheet with `GALLERY_CHIP_ROW_HEIGHT` 18 → 22
 *             dark  7.37:1   light  5.49:1   ← the floor, re-measured: a taller
 *                                                strip divides the band's
 *                                                percentage arms differently,
 *                                                so the 4-row worst case loses
 *                                                ~0.1. The 1-row case below is
 *                                                unchanged.
 *             dark  8.42:1   light  6.23:1   ← one chip row, which is the
 *                                                common case and the one the
 *                                                copy covers at full strength
 *   historical, the scrim retune that started this file
 *             dark  6.32:1   light  4.73:1   ← light was 0.23 over AA
 *   below     dark  8.55:1   light  4.63:1   ← opaque plate, untouched
 *
 * The scrim's alpha where the ink actually sits, 1 row → 4 rows:
 * 0.146 → 0.053 before the plateau, 0.720 → 0.488 after it. That alpha is a
 * property of the SCRIM and has not moved since; what moved is the ground
 * under it, which is now a blurred copy rather than the photograph.
 *
 * `below` is a NO-REGRESSION row, not a fix: it paints on the opaque
 * `--v2c-surface` plate with no photograph behind it, so its scrim is
 * still exactly `var(--v2c-surface, …)` and its contrast is whatever
 * it always was. Rows 4 and 5 exist to prove that this work cannot
 * reach it.
 * ═══════════════════════════════════════════════════════════════ */

const TILE = readUi('GalleryTile.vue')
const TILE_CSS = stripSfcComments(TILE)
const BACKDROP = readUi('TileBackdrop.vue')
const BACKDROP_CSS = stripSfcComments(BACKDROP)
const STYLES = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')

const AA = 4.5
/** The worst case is pure white: no photograph is brighter, so it bounds all of them. */
const WHITE: Rgb = [1, 1, 1]

type Rgb = [number, number, number]
interface WithAlpha {
  rgb: Rgb
  a: number
}
interface Stop {
  at: number
  alpha: number
}

/* ── the maths ─────────────────────────────────────────────────────────────── */

/** `color-mix(in srgb, A p%, B)` — alpha-premultiplied, per CSS Color 5. */
function mix(a: WithAlpha, b: WithAlpha, p: number): WithAlpha {
  const wa = p / 100
  const alpha = wa * a.a + (1 - wa) * b.a
  if (alpha === 0) return { rgb: [0, 0, 0], a: 0 }
  return {
    rgb: [0, 1, 2].map((i) => (wa * a.rgb[i] * a.a + (1 - wa) * b.rgb[i] * b.a) / alpha) as Rgb,
    a: alpha,
  }
}

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Black scrim of `alpha` over `photo`. */
function scrim(photo: Rgb, alpha: number): Rgb {
  return photo.map((c) => (1 - alpha) * c) as Rgb
}

/* ── the stylesheet, read ──────────────────────────────────────────────────── */

/**
 * `linear-gradient(to top, rgba(0,0,0,a) p%, …)` as `to top` stop pairs.
 *
 * `to top` puts the FIRST colour at the BOTTOM, so `at` is a fraction of the
 * strip's height measured from its bottom edge — which is the direction the
 * caption reservation is built in, so the numbers line up with the layout.
 */
/** Split on commas that are NOT inside `rgba(…)` — a colour stop contains three. */
function splitTopLevel(inner: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of inner) {
    if (ch === '(') depth += 1
    if (ch === ')') depth -= 1
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out
}

function scrimStops(): Stop[] {
  const value = declaration(cssBlock(TILE_CSS, '.gv-meta'), 'background') ?? ''
  expect(value, '.gv-meta must still paint a gradient scrim').toContain('linear-gradient')
  expect(value).toContain('to top')
  const inner = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'))
  const stops: Stop[] = splitTopLevel(inner)
    .filter((chunk) => chunk.includes('rgba('))
    .map((chunk) => {
      const text = chunk.trim()
      const position = /([\d.]+)%\s*$/.exec(text)?.[1]
      return {
        at: position === undefined ? Number.NaN : Number(position) / 100,
        alpha: Number(/rgba\([^)]*?,\s*([\d.]+)\s*\)/.exec(text)?.[1]),
      }
    })
  // CSS fills a positionless colour stop in: the first is 0%, the last is 100%, and
  // one in between takes the midpoint — which is what dividing the index gives. The
  // pre-change scrim declares NO percentages at all, so without this its two stops
  // would both land on 1 and its ramp would silently collapse to a constant.
  stops.forEach((stop, i) => {
    if (Number.isNaN(stop.at)) stop.at = stops.length === 1 ? 0 : i / (stops.length - 1)
  })
  expect(stops.length, `no black rgba() stop found in: ${value}`).toBeGreaterThanOrEqual(2)
  return stops
}

/** Alpha of a `to top` gradient `y` px above the bottom of an `h`-px strip. */
function alphaAt(stops: Stop[], y: number, h: number): number {
  const at = y / h
  for (let i = 0; i < stops.length - 1; i += 1) {
    const { at: p0, alpha: a0 } = stops[i]!
    const { at: p1, alpha: a1 } = stops[i + 1]!
    if (at >= p0 && at <= p1) return a0 + (a1 - a0) * ((at - p0) / (p1 - p0))
  }
  return at < stops[0]!.at ? stops[0]!.alpha : stops[stops.length - 1]!.alpha
}

/** `.gv-meta`'s horizontal padding, in px — the air above the first chip row. */
function pxOf(value: string | null): number {
  return Number(/^([\d.]+)px$/.exec(value ?? '')?.[1] ?? Number.NaN)
}

const PAD = pxOf(declaration(cssBlock(TILE_CSS, '.gv-meta'), 'padding'))
const MARGIN = pxOf(declaration(cssBlock(TILE_CSS, '.gv-chips'), 'margin-top'))
const ROW = pxOf(declaration(cssBlock(TILE_CSS, '.gv-chips'), 'line-height'))

/** `.gv-meta`'s own height for a strip of `rows` chip rows: pad + margin + rows + pad. */
const stripHeight = (rows: number): number => PAD + MARGIN + ROW * rows + PAD
/** Where the TOP chip row's top edge sits, measured from the strip's bottom. */
const topRowTop = (rows: number): number => stripHeight(rows) - PAD - MARGIN

/** The two `--cat-*` palettes, one block each. */
function catColors(block: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of block.matchAll(/--cat-([a-z]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)) out[m[1]!] = m[2]!
  return out
}
const DARK_CATS = catColors(cssBlock(STYLES, ':root'))
const LIGHT_CATS = catColors(cssBlock(STYLES, '[data-theme="light"]'))

/** `--v2c-surface` per theme — the opaque plate `below` paints its row on. */
function tokenHex(block: string, name: string): string {
  return new RegExp(`${name}\\s*:\\s*(#[0-9a-f]{6})\\s*;`).exec(block)?.[1] ?? ''
}
const DARK_SURFACE = hexToRgb(tokenHex(cssBlock(STYLES, ':root'), '--v2c-surface'))
const LIGHT_SURFACE = hexToRgb(tokenHex(cssBlock(STYLES, '[data-theme="light"]'), '--v2c-surface'))

/**
 * The chip's own ink and fill, resolved from the sheet.
 *
 * `.gv-chip` declares `color: color-mix(in srgb, var(--gv-meta-colour, white) P%,
 * white)` and `background: color-mix(in srgb, currentColor Q%, rgba(r,g,b,a))`, so
 * the maths below is only valid while those shapes hold — rows 8–9 pin that.
 */
function chipMixes(): { ink: number; fill: number; base: WithAlpha } {
  const chip = cssBlock(TILE_CSS, '.gv-chip')
  const inkPct = Number(/color-mix\(in srgb, var\(--gv-meta-colour, white\) ([\d.]+)%/.exec(chip)?.[1])
  const fillPct = Number(/currentColor ([\d.]+)%/.exec(chip)?.[1])
  const rgba = /rgba\(([^)]*)\)/.exec(chip)?.[1]?.split(',').map(Number)
  expect(inkPct, 'the chip ink mix moved').toBeGreaterThan(0)
  expect(fillPct, 'the chip fill mix moved').toBeGreaterThan(0)
  expect(rgba, `the chip base colour moved: ${chip}`).toHaveLength(4)
  const [r = 0, g = 0, b = 0, a = 0] = rgba ?? []
  return {
    ink: inkPct,
    fill: fillPct,
    base: { rgb: [r / 255, g / 255, b / 255], a },
  }
}
const CHIP = chipMixes()
const WHITE_OPAQUE: WithAlpha = { rgb: [1, 1, 1], a: 1 }

/** The chip's ink for one `--cat-*` value: `color-mix(ink P%, white)`. */
const chipInk = (cat: string): Rgb => mix({ rgb: hexToRgb(cat), a: 1 }, WHITE_OPAQUE, CHIP.ink).rgb

/** The painted ground under the ink: chip fill ∘ scrim ∘ photograph. */
function chipGround(photo: Rgb, scrimAlpha: number, ink: Rgb): Rgb {
  const fill = mix({ rgb: ink, a: 1 }, CHIP.base, CHIP.fill)
  const under = scrim(photo, scrimAlpha)
  return under.map((c, i) => fill.a * fill.rgb[i]! + (1 - fill.a) * c) as Rgb
}

/** The worst ink↔ground contrast, and the scrim alpha it was found at. */
function worst(cats: Record<string, string>, rows: number, photo: Rgb = WHITE): { ratio: number; alpha: number } {
  const stops = scrimStops()
  const h = stripHeight(rows)
  let ratio = Number.POSITIVE_INFINITY
  let alpha = 1
  for (const cat of Object.values(cats)) {
    const ink = chipInk(cat)
    for (let y = PAD; y <= topRowTop(rows); y += 0.25) {
      const a = alphaAt(stops, y, h)
      const r = contrast(ink, chipGround(photo, a, ink))
      if (r < ratio) {
        ratio = r
        alpha = a
      }
    }
  }
  return { ratio, alpha }
}

const ROWS = [1, 2, 3, 4] as const

/* ── 1 · THE DARKENING CONTRACT ─────────────────────────────────────────────── */

describe('caption legibility · the ink is never left over a bare photograph', () => {
  it('the strip geometry and the family list the maths uses are the real ones', () => {
    expect(MARGIN).toBe(GALLERY_CAPTION_STRIP_MARGIN)
    expect(ROW).toBe(GALLERY_CHIP_ROW_HEIGHT)
    expect(PAD).toBeGreaterThan(0)
    // NOT decoration. `worst()` seeds `ratio` at Infinity and `Math.min()` of an
    // empty list is Infinity too, so a palette that failed to parse would make every
    // contrast row in this file pass VACUOUSLY. Five families per theme, or the
    // measurement is not a measurement.
    expect(Object.keys(DARK_CATS)).toHaveLength(5)
    expect(Object.keys(LIGHT_CATS)).toHaveLength(5)
  })

  it('the scrim reaches the ink — at least 0.45 of the photograph is suppressed under every chip row', () => {
    // THE row that goes red on the defect. Measured: 0.146 (one row) down to 0.053
    // (four rows) BEFORE, because `to top` with a 0%-alpha last stop spends its
    // whole ramp ABOVE the text and arrives at the chips almost transparent. The
    // fix is a PLATEAU that covers the chip box, not a steeper ramp.
    const offenders = ROWS.filter((rows) => worst(DARK_CATS, rows).alpha < 0.45)
    expect(offenders, `scrim too thin under the chips at ${offenders.join('/')} rows`).toEqual([])
  })

  it('DARK THEME — every family clears 7.3:1 over a pure-white photograph', () => {
    const { ratio } = worst(DARK_CATS, 4)
    expect(ratio, `dark-theme floor ${ratio.toFixed(2)}:1, measured floor 7.42:1`).toBeGreaterThan(7.3)
  })

  it('LIGHT THEME — every family clears 5.4:1 over a pure-white photograph', () => {
    // The measured one. Before this work the light theme sat at 4.73:1 — 0.23 over
    // the WCAG AA small-text floor — because the light `--cat-*` values are darkened
    // FOR LIGHT SURFACES and are then lightened 50% toward white by the chip's own
    // ink mix, while the ground under them is whatever the photograph happens to be.
    const { ratio } = worst(LIGHT_CATS, 4)
    expect(ratio, `light-theme floor ${ratio.toFixed(2)}:1, measured floor 5.53:1`).toBeGreaterThan(5.4)
  })

  it('every family clears WCAG AA in BOTH themes at every strip height', () => {
    for (const rows of ROWS) {
      for (const [theme, cats] of [['dark', DARK_CATS], ['light', LIGHT_CATS]] as const) {
        expect(worst(cats, rows).ratio, `${theme}, ${rows} chip row(s)`).toBeGreaterThan(AA)
      }
    }
  })
})

/* ── 2 · THE SCRIM IS SCOPED TO THE CAPTION SURFACE ─────────────────────────── */

describe('caption legibility · the darkness stays on the caption, not on the picture', () => {
  it('the scrim is `.gv-meta` and nothing else — no rule dims the media box or the tile', () => {
    for (const selector of ['.gv-tile', '.gv-media', '.gv-img', '.gv-original', '.gv-video']) {
      expect(declaration(cssBlock(TILE_CSS, selector), 'filter'), `${selector} must not dim`).toBeNull()
      expect(cssBlock(TILE_CSS, selector), `${selector} must not carry a black scrim`).not.toMatch(
        /rgba\(0,\s*0,\s*0/,
      )
    }
  })

  it('the scrim still FADES OUT at the strip’s top edge, so no hard band appears on a bright photo', () => {
    // A plateau that reaches the top edge would draw a 34px bar with a straight
    // upper border over every photograph. The last stop is the contract.
    const stops = scrimStops()
    expect(stops[stops.length - 1]!.alpha).toBe(0)
    expect(stops[stops.length - 1]!.at).toBe(1)
  })

  it('the scrim is DARKER than it was — the bottom stop is the one that changed', () => {
    expect(scrimStops()[0]!.alpha).toBe(0.72)
  })
})

/* ── 3 · `below` IS NOT DARKENED, ONLY LEFT ALONE ──────────────────────────── */

describe('caption legibility · `below` paints on a plate, and a plate is not darkened', () => {
  const plate = cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta")

  it('the plate is still the opaque surface token — no scrim stop reached this mode', () => {
    expect(declaration(plate, 'background')).toMatch(/^var\(--v2c-surface,\s*#[0-9a-f]{6}\)$/)
    expect(plate).not.toMatch(/rgba\(0,\s*0,\s*0/)
    expect(plate).not.toMatch(/gradient/)
  })

  it('NO REGRESSION — the plate’s own contrast is what it always was', () => {
    // Measured before and after this work, same two numbers: 8.55:1 dark,
    // 4.63:1 light. `below` has no photograph behind it, so the scrim this change
    // strengthens cannot reach it and must not pretend to.
    const onPlate = (cats: Record<string, string>, surface: Rgb): number =>
      Math.min(...Object.values(cats).map((cat) => contrast(chipInk(cat), chipGround(surface, 0, chipInk(cat)))))
    expect(onPlate(DARK_CATS, DARK_SURFACE)).toBeGreaterThan(8.5)
    expect(onPlate(LIGHT_CATS, LIGHT_SURFACE)).toBeGreaterThan(4.6)
  })
})

/* ── 4 · THE BLURRED COPY UNDER THE STRIP ───────────────────────────────── */

/*
 * THE MODEL, and what changed in it on 2026-10-14.
 *
 * The ground under a chip is three layers deep, and which of them carries the
 * photograph is the whole of this revision:
 *
 *      chipFill  ∘  scrim  ∘  blurredCopy  ∘  photograph          ← NOW
 *      chipFill  ∘  scrim  ∘  photograph                           ← BEFORE
 *
 * The blurred copy is a LAYER ABOVE the photograph, not a hole through it, so it
 * has to be in the model. Every number below it is READ out of the sheet — the
 * band gradient, the copy's `opacity`, the copy's `brightness()` — rather than
 * restated, so a retune of any of them re-measures this file instead of quietly
 * invalidating it.
 *
 * `TILE_HEIGHT` is the 199px portrait tile Chromium measured at 1440x900, and
 * §4's last row sweeps it: the band's percentage arms resolve against the tile,
 * so a tall tile and a short one do not put the blur under the same rows.
 */
describe('caption legibility · the strip sits on a blurred copy, not on the photograph', () => {
  /** The blurred copy's own rule, found by the property only it declares. */
  function blurRule(): string {
    for (const rule of TILE_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/background-image\s*:\s*var\(--gv-backdrop-image\)/.test(rule[2] as string)) {
        return rule[2] as string
      }
    }
    return ''
  }
  const COPY = blurRule()
  /** `0.85` — legacy's own `opacity: .85` (`mediavault.css:114`), read not assumed. */
  const COPY_ALPHA = Number(/opacity\s*:\s*([\d.]+)/.exec(COPY)?.[1] ?? Number.NaN)
  /** `0.5` — vision2f's `brightness(0.5)` (`HomeVision2f.vue:541-543`). */
  const COPY_BRIGHTNESS = Number(/brightness\(([\d.]+)\)/.exec(COPY)?.[1] ?? Number.NaN)
  const BAND = declaration(COPY, 'mask-image') ?? ''
  /** The 199px portrait tile the browser measured. */
  const TILE_HEIGHT = 199

  /**
   * The band mask as an alpha, `y` px above the tile's bottom edge.
   *
   * `linear-gradient(to top, #000 0, #000 A, transparent calc(A + B))` — the copy
   * is FADED IN, so it is fully opaque over the strip and dissolves to nothing
   * across the ramp. Each arm is a `min(length, percentage of the tile)`; the
   * percentage arm is what keeps a short tile from being all blur.
   *
   * The direction is the whole of it. The mask this replaced sat on the PHOTO and
   * read `transparent` at the bottom edge, which is right for a layer being erased
   * and exactly wrong for one being added — a copy that is transparent where the
   * chips are paints no blur at all, and the owner's complaint returns wearing a
   * different hat.
   */
  function bandAlpha(y: number, tileHeight: number): number {
    const arms = [...BAND.matchAll(/min\(\s*(\d+)px\s*,\s*([\d.]+)%\s*\)/g)]
    const at = (i: number) =>
      Math.min(Number(arms[i]?.[1]), (Number(arms[i]?.[2]) / 100) * tileHeight)
    const plateau = at(0)
    const ramp = at(1)
    if (y <= plateau) return 1
    if (y >= plateau + ramp) return 0
    return 1 - (y - plateau) / ramp
  }

  /** The blurred copy composited over a photograph, band and opacity included. */
  function blurredCopy(photo: Rgb, y: number, tileHeight: number): Rgb {
    const a = bandAlpha(y, tileHeight) * COPY_ALPHA
    return photo.map((c) => a * COPY_BRIGHTNESS * c + (1 - a) * c) as Rgb
  }

  /**
   * The worst ink↔ground contrast, and the scrim alpha it was found at.
   *
   * `worst(cats, rows)` measures the design as shipped. `worst(cats, rows, photo)`
   * forces a photograph under the blur, which is how the two "what if this layer
   * were not there" rows below state a counterfactual without a second model.
   */
  function worstWithPhoto(
    cats: Record<string, string>,
    rows: number,
    tileHeight: number,
    photo: Rgb | null,
  ): { ratio: number; alpha: number } {
    const stops = scrimStops()
    const h = stripHeight(rows)
    let ratio = Number.POSITIVE_INFINITY
    let alpha = 1
    for (const cat of Object.values(cats)) {
      const ink = chipInk(cat)
      for (let y = PAD; y <= topRowTop(rows); y += 0.25) {
        const a = alphaAt(stops, y, h)
        const underPhoto = photo ?? blurredCopy(WHITE, y, tileHeight)
        const r = contrast(ink, chipGround(underPhoto, a, ink))
        if (r < ratio) {
          ratio = r
          alpha = a
        }
      }
    }
    return { ratio, alpha }
  }

  function worst(cats: Record<string, string>, rows: number, tileHeight = TILE_HEIGHT) {
    return worstWithPhoto(cats, rows, tileHeight, null)
  }

  const HEIGHTS = [89, 153, TILE_HEIGHT, 400]

  it('the copy is IN the model, and its three numbers are the ones the sheet declares', () => {
    // A model that silently degraded to "no blur" would keep reporting the
    // pre-change numbers and read like a pass. Four assertions, each of which
    // fails loudly if the layer stops being measurable.
    expect(BAND, 'no band on the blurred copy — the model would be measuring nothing').not.toBe('')
    expect(COPY_ALPHA).toBeGreaterThan(0)
    expect(COPY_BRIGHTNESS).toBeGreaterThan(0)
    // The copy really does darken the ground: at the band plateau a pure-white
    // photograph lands at `0.85 × 0.5 = 0.425` of white, not at white.
    expect(blurredCopy(WHITE, 0, TILE_HEIGHT)[0]).toBeCloseTo(
      COPY_ALPHA * COPY_BRIGHTNESS + (1 - COPY_ALPHA),
      6,
    )
  })

  it('DARK THEME — the shipped design holds 7.37:1 across the whole sweep', () => {
    // Swept, not assumed: rows × tile heights. The floor is the SHORT tile at four
    // chip rows, where the band's percentage arms have shortened the plateau to
    // 30px and the ramp to 19.6px, so the top row sits past the ramp and reads as
    // the bare photograph.
    //
    // MOVED 2026-10-27, with `GALLERY_CHIP_ROW_HEIGHT` 18 → 22: a taller strip is
    // a taller band divisor, so the percentage arms shift and the 4-row floor lands
    // at 7.37:1 instead of 7.47:1. The one-row case (the common one) is unchanged
    // at 8.42:1 — see the header's measurement block.
    let floor = Number.POSITIVE_INFINITY
    for (const rows of ROWS) for (const h of HEIGHTS) floor = Math.min(floor, worst(DARK_CATS, rows, h).ratio)
    expect(floor, `dark-theme floor ${floor.toFixed(2)}:1, measured 7.37:1`).toBeGreaterThan(7.35)
  })

  it('LIGHT THEME — 5.49:1 on the same sweep, and 6.23:1 where the band actually reaches', () => {
    let floor = Number.POSITIVE_INFINITY
    for (const rows of ROWS) for (const h of HEIGHTS) floor = Math.min(floor, worst(LIGHT_CATS, rows, h).ratio)
    expect(floor, `light-theme floor ${floor.toFixed(2)}:1, measured 5.49:1`).toBeGreaterThan(5.45)
    // The COMMON case is one chip row, and there the copy is at full strength over
    // the whole strip — the number the owner is actually looking at.
    expect(worst(LIGHT_CATS, 1).ratio, 'light, 1 row').toBeGreaterThan(6.2)
    expect(worst(DARK_CATS, 1).ratio, 'dark, 1 row').toBeGreaterThan(8.4)
  })

  it('the blurred copy RAISES the floor rather than lowering it — it is a legibility win, not a cost', () => {
    // The counterfactual is the rejected pass: the same scrim over the same
    // photograph with NO blur at all. Dimming a layer is only safe when the layer
    // is above the thing it dims; putting `brightness(0.5)` over a 0.28 scrim
    // instead of under it would have cost contrast in exactly the rows that
    // matter. These two rows are the reason the copy is a sibling of the
    // photograph at `z-index: 0` and not a `z-index: -1` child of the caption.
    for (const [theme, cats] of [['dark', DARK_CATS], ['light', LIGHT_CATS]] as const) {
      for (const rows of ROWS) {
        const shipped = worst(cats, rows).ratio
        const unblurred = worstWithPhoto(cats, rows, TILE_HEIGHT, WHITE).ratio
        expect(shipped, `${theme}, ${rows} rows: blur ${shipped.toFixed(2)} vs bare ${unblurred.toFixed(2)}`)
          .toBeGreaterThan(unblurred)
      }
    }
  })

  it('and every family still clears WCAG AA, at every strip height, on the worst tile', () => {
    // The short landscape tile is the one the band's percentage arms exist for,
    // so it is the one that has to be swept rather than assumed.
    for (const rows of ROWS) {
      for (const h of HEIGHTS) {
        for (const [theme, cats] of [['dark', DARK_CATS], ['light', LIGHT_CATS]] as const) {
          expect(worst(cats, rows, h).ratio, `${theme}, ${rows} rows, ${h}px tile`).toBeGreaterThan(AA)
        }
      }
    }
  })

  it('`below` is untouched — no copy is generated there, and the plate still carries the row', () => {
    // No photograph sits under that row, so a blur there is the measured
    // `GalleryTileBelowCaptionSurface` defect again. The absence is by SELECTOR,
    // not by a `display: none` that would still generate the box.
    expect(TILE_CSS).not.toMatch(/\[data-card-style='below'\][^{]*\.gv-media::before/)
    expect(declaration(cssBlock(TILE_CSS, ".gv-tile[data-card-style='below'] .gv-meta"), 'background'))
      .toMatch(/^var\(--v2c-surface,\s*#[0-9a-f]{6}\)$/)
  })

  it('THE SCOPE — §1 above is the claim; these rows are the mechanism', () => {
    // The copy is generated for both overlay modes and for neither of the other
    // two, and it is a PSEUDO: `GalleryCoreHoverPreview` pins `.gv-media`'s element
    // children exactly, so a node here would be a fourth layer in the hover
    // crossfade's contract. `GalleryTileCaptionBlurSurface` §2 owns that argument
    // in full; this is the one-line statement of it from the legibility side.
    for (const rule of TILE_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const list = (rule[1] as string).replace(/\s+/g, ' ').trim()
      if (!list.includes('.gv-media::before')) continue
      expect(list).toContain(".gv-tile[data-card-style='card']")
      expect(list).toContain(".gv-tile[data-card-style='simple']")
      expect(list).not.toContain("data-card-style='below'")
      break
    }
    // …and the photograph is no longer masked away underneath it. Two masks on
    // two layers would cross-fade the band to nothing.
    expect([...TILE_CSS.matchAll(/mask-image\s*:/g)]).toHaveLength(1)
  })
})

/* ── 5 · NOTHING ELSE MOVED ────────────────────────────────────────────────── */

describe('caption legibility · no transition, no gate, no truncation, no ban', () => {
  it('zero new transitions in either file', () => {
    // `GalleryUiFxMotionGates` pins the per-file gate COUNT in `ui/` exactly, and
    // `GalleryCoreHoverPreview` reads the LAST gate in `GalleryTile.vue` with
    // `lastIndexOf` and asserts it is the `.gv-original` one. A scrim that faded in
    // would need a fourth gate and would break that read — so the scrim is applied
    // at the same alpha the chips are revealed at, with no transition of its own.
    // The `transition: none` of a gate is NOT motion and is not counted here, which
    // is why the value is captured and filtered rather than guarded by a lookahead:
    // `\s*` backtracks out of the way and lets `none` through.
    const motions = (src: string): number =>
      [...src.matchAll(/(?:^|[;{\s])transition\s*:([^;]*)/g)].filter((m) => !/^\s*none\b/.test(m[1] ?? ''))
        .length
    expect(motions(TILE_CSS)).toBe(4)
    expect(motions(BACKDROP_CSS)).toBe(1)
  })

  it('the reduced-motion gate counts are untouched', () => {
    const gates = (src: string): number => (src.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? []).length
    expect(gates(TILE_CSS)).toBe(3)
    expect(gates(BACKDROP_CSS)).toBe(1)
  })

  it('the chip still wraps rather than truncating a tag', () => {
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(declaration(chip, 'max-width')).toBe('100%')
    expect(declaration(chip, 'white-space')).toBe('normal')
    expect(declaration(chip, 'overflow-wrap')).toBe('anywhere')
    expect(declaration(chip, 'overflow')).toBeNull()
    expect(declaration(chip, 'text-overflow')).toBeNull()
  })

  it('the four-slot order, the per-family colours and the chip geometry are as the sidebar leaves them', () => {
    // STALE-PIN REWRITE, the owner reversed the vision2f pill: «теги делай не
    // pills, а как в сайдбаре». The three values below are now the SIDEBAR's —
    // `corners.css:60-71`, which reproduces `static/css/base.css:241` verbatim —
    // and this file's arithmetic above re-ran against them: `line-height 12 +
    // padding 4 + margin 2 = 18` (`GALLERY_CHIP_ROW_HEIGHT`) instead of
    // `12 + 4 + 4 = 20`. That RAISED the scrim's alpha where the ink sits (a
    // shorter strip puts the same 80% plateau closer to the top chip row), so
    // every contrast number in §1 is a floor that moved the right way and the
    // measured worst case is now a blurred copy at `brightness(0.5)` rather than
    // the photograph itself — darker, so the model over-estimates rather than
    // flatters. `GalleryTileChipSidebarGeometry.test.ts` owns the geometry.
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(declaration(chip, 'border-radius')).toBe('4px')
    expect(declaration(chip, 'padding')).toBe('2px 6px')
    expect(declaration(chip, 'line-height')).toBe('12px')
    expect(declaration(chip, 'margin')).toBe('1px 5px 1px 1px')
    expect(TILE).toContain('slotPaint(chip)')
    // The three identity slots and the popular slot's own family, in render order,
    // live in `use-gallery-priority-tags.ts`.
    expect(readUi('use-gallery-priority-tags.ts')).toContain('IDENTITY_SLOTS')
  })

  it('the maths still describes the sheet: both chip mixes are the ones this test read', () => {
    // If `.gv-chip`'s two `color-mix` shapes ever change, every number in this file
    // is measuring something the tile no longer paints — so the SHAPE is pinned, not
    // the value. The percentages themselves were verified above (`chipMixes()`).
    const chip = cssBlock(TILE_CSS, '.gv-chip')
    expect(chip).toMatch(/color:\s*color-mix\(in srgb, var\(--gv-meta-colour, white\) [\d.]+%, white\)/)
    expect(chip).toMatch(/background:\s*color-mix\(in srgb, currentColor [\d.]+%, rgba\(\d+, \d+, \d+, [\d.]+\)\)/)
  })
})
