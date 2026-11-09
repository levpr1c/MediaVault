/**
 * THE tag-chip paint — one helper, every surface that draws a chip.
 *
 * ── THE TWO STATES, AND WHY THE REST ONE IS NOT "THE COLOUR, DIMMED" ────────
 * The owner's rule (2026-11-09): a tag chip at rest is «цвет МЕНЕЕ насыщенный»,
 * and once clicked it becomes «как сейчас насыщеннее». Two consequences decided
 * the implementation:
 *
 *   · REST IS DESATURATED **AND** LIGHTER-WASHED. `:hover { opacity: 0.55 }`
 *     would have been the one-line version and it is wrong twice: opacity dims
 *     the LABEL (the thing that has to stay readable) and it composites against
 *     whatever is behind the chip, so on the gallery wall it also dims the photo
 *     showing through. So the ink loses chroma in HSL (hue and lightness kept,
 *     saturation × 0.55) and the wash alpha is multiplied by 0.55. Hue survives,
 *     so a reader can still tell an artist tag from a copyright tag at a glance —
 *     which is the entire point of category colour.
 *
 *   · NEITHER STATE MAY FALL BELOW WCAG AA. Muting a colour is exactly the
 *     operation that costs contrast, so the rest ink is re-lifted after
 *     desaturating, and the selected ink is lifted too if the category colour
 *     never passed in the first place (`#666666` on the dark ground is 3.18:1).
 *     `CHIP_MIN_CONTRAST` is enforced, not aspired to, and
 *     `__tests__/TagSelect.test.ts` recomputes the whole table.
 *
 * ── WHY ALPHA AND NOT `color-mix(… , surface)` ──────────────────────────────
 * A chip is composited over FOUR different grounds in this app: the tile's
 * near-opaque caption plate, the lightbox's 85%-opaque glass panel, a search
 * card's `--surface`, and a content-mgmt table row. `color-mix` toward "the
 * surface" needs to know which one, and a per-surface literal is the five-copies
 * problem this module exists to delete. A translucent wash lets the real ground
 * through and stays correct on all four with one number.
 *
 * ── CONTRAST IS MEASURED AGAINST THE **DARK** GROUND ────────────────────────
 * Dark is the base theme (`:root` in every build); light is an opt-in override.
 * These inks are INLINE, so they cannot read `[data-theme="light"]`, and no
 * single colour can clear 4.5:1 against both #181818 and #f2f2f2 (the two
 * luminance windows do not overlap). The theme is therefore an explicit argument
 * with `'dark'` as the default, which is the same assumption every existing
 * inline category colour already makes. A light-theme caller that cares passes
 * `'light'` and gets a darkened ink instead of a lightened one.
 *
 * ── SELECTED IS BYTE-IDENTICAL TO TODAY WHERE TODAY ALREADY PASSES ──────────
 * `tagInk(hex, true)` returns `hex` untouched when it clears 4.5:1 against the
 * ground. Six of the nine `FALLBACK_CAT_COLORS` do, so "selected looks like it
 * always did" is literally true for them, and only the categories that were
 * unreadable get corrected.
 */

/** Which ground the ink is measured against. */
export type ChipTheme = 'dark' | 'light'

/** WCAG AA for normal-size text. A chip label is 10–13px, never "large text". */
export const CHIP_MIN_CONTRAST = 4.5

/** The ground a chip's translucent wash composites over, per theme. */
export const CHIP_GROUND: Readonly<Record<ChipTheme, string>> = {
  dark: '#181818',
  light: '#f2f2f2',
}

/** Chroma kept at rest. 1 = untouched, 0 = grey. */
export const REST_SATURATION_KEEP = 0.55

/** Wash alpha kept at rest, as a fraction of the selected alpha. */
export const REST_WASH_KEEP = 0.55

const NEUTRAL = '#888888'

type Rgb = readonly [number, number, number]

/** Tolerant hex reader: `#rgb`, `rgb`, `#rrggbb`, `rrggbb`. `null` when it is neither. */
export function readHex(hex: string): Rgb | null {
  let h = (hex ?? '').trim().replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null
  const n = Number.parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(rgb: Rgb): string {
  return (
    '#' +
    rgb
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
      .join('')
  )
}

/** WCAG 2.x relative luminance. */
export function relativeLuminance(hex: string): number {
  const rgb = readHex(hex) ?? readHex(NEUTRAL)!
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.x contrast ratio, 1…21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

interface Hsl {
  h: number
  s: number
  l: number
}

function toHsl(hex: string): Hsl {
  const [r0, g0, b0] = (readHex(hex) ?? readHex(NEUTRAL)!).map((c) => c / 255)
  const max = Math.max(r0, g0, b0)
  const min = Math.min(r0, g0, b0)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r0) h = ((g0 - b0) / d + (g0 < b0 ? 6 : 0)) / 6
  else if (max === g0) h = ((b0 - r0) / d + 2) / 6
  else h = ((r0 - g0) / d + 4) / 6
  return { h, s, l }
}

function fromHsl({ h, s, l }: Hsl): string {
  if (s === 0) return toHex([l * 255, l * 255, l * 255])
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t0: number): number => {
    let t = t0
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return toHex([channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255])
}

/**
 * Move `hex`'s lightness toward the readable end of the ground until it clears
 * `min`. Direction is decided by the GROUND's own luminance: on a dark ground the
 * ink lightens, on a light ground it darkens. Never returns a worse colour than it
 * was given — if nothing clears, it returns the extreme (`#ffffff` / `#000000`)
 * rather than silently keeping the failure.
 */
export function ensureContrast(hex: string, ground: string, min = CHIP_MIN_CONTRAST): string {
  if (contrastRatio(hex, ground) >= min) return hex
  const { h, s, l } = toHsl(hex)
  const upward = relativeLuminance(ground) < 0.5
  const step = upward ? 0.02 : -0.02
  let current = l
  for (let i = 0; i < 60; i += 1) {
    current += step
    if (current <= 0 || current >= 1) break
    const candidate = fromHsl({ h, s, l: current })
    if (contrastRatio(candidate, ground) >= min) return candidate
  }
  return upward ? '#ffffff' : '#000000'
}

/** Drop chroma, keep hue and lightness. */
export function desaturate(hex: string, keep = REST_SATURATION_KEEP): string {
  const hsl = toHsl(hex)
  return fromHsl({ ...hsl, s: hsl.s * keep })
}

/**
 * The chip's label colour.
 *
 * `selected` → the category colour itself, lifted only if it never passed.
 * `false`    → the same hue with 55% of its chroma, re-lifted so muting never
 *              costs legibility.
 */
export function tagInk(hex: string, selected: boolean, theme: ChipTheme = 'dark'): string {
  const ground = CHIP_GROUND[theme]
  const base = readHex(hex) === null ? NEUTRAL : hex
  if (selected) return ensureContrast(base, ground)
  return ensureContrast(desaturate(base), ground)
}

/** `rgba()` from a hex, for the wash. Invalid input degrades to grey, never to `NaN`. */
export function washRgba(hex: string, alpha: number): string {
  const [r, g, b] = readHex(hex) ?? readHex(NEUTRAL)!
  return `rgba(${r},${g},${b},${alpha})`
}

export interface ChipWash {
  color: string
  background: string
  WebkitTextStroke: string
}

/**
 * The recipe three surfaces already share — the gallery's tag panel, the lightbox
 * tag list and the content-search card: coloured ink, a translucent wash of the
 * same hue, and the half-pixel stroke legacy used to fatten the stem.
 *
 * `alpha` is the SELECTED wash strength, so each caller keeps its own today-value
 * (the panel is 0.12, the lightbox and the cards are 0.08). At rest both are
 * multiplied by `REST_WASH_KEEP`.
 */
export function tagChipWash(
  hex: string,
  selected: boolean,
  alpha = 0.12,
  theme: ChipTheme = 'dark',
): ChipWash {
  const ink = tagInk(hex, selected, theme)
  return {
    color: ink,
    background: washRgba(ink, selected ? alpha : alpha * REST_WASH_KEEP),
    WebkitTextStroke: `0.5px ${ink}`,
  }
}

export interface ChipStyleOptions {
  /** Wash alpha when selected. Default 0.15 — what `chipsStyle`/`chipStyle` always used. */
  alpha?: number
  /** Border alpha when selected. Default 0.35. */
  borderAlpha?: number
  theme?: ChipTheme
}

/**
 * The `.cm-chip` / `chipStyle()` recipe — ink, wash and a hairline of the same
 * hue — with the rest/selected pair folded in. Same three declarations as
 * `shared/color.ts`'s `chipStyle(hex)`, so a caller that switches over is a
 * one-argument change, not a repaint.
 */
export function tagChipStyle(
  hex: string,
  selected: boolean,
  options: ChipStyleOptions = {},
): Record<string, string> {
  const { alpha = 0.15, borderAlpha = 0.35, theme = 'dark' } = options
  const ink = tagInk(hex, selected, theme)
  const keep = selected ? 1 : REST_WASH_KEEP
  return {
    color: ink,
    background: washRgba(ink, alpha * keep),
    borderColor: washRgba(ink, borderAlpha * keep),
  }
}
