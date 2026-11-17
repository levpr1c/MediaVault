/**
 * toolbar-tiers.ts — THE INLINE TIERS of the settings strip (owner, 2026-11-18).
 *
 * «У меня монитор 21:9, на нём панелька — тулбар — может быть более открытой,
 * чем сейчас. Места хватает, можно открыть и сорт, и page.»
 *
 * Until this module the strip had ONE shape at every width: the four set-groups
 * (`sort`, `per-page`, `folder`, `site`) collapsed into triggers that unfold on
 * hover/press, and the row scrolled behind an overflow cue even on a monitor with
 * ~2.5× the pixels of the 1440px laptop the collapsing was measured on. The owner's
 * point is that the collapse was a response to a SPECIFIC width, and that on a
 * 21:9 display the same strip has the room to show the whole sets instead.
 *
 * ── THE DECISION IS MEASURED, NEVER SNIFFED ──────────────────────────────────
 * `window.innerWidth` is banned project-wide and asserted absent by 12 suites.
 * The tier is decided from the width the strip ACTUALLY HAS (its client box, via
 * the component's `ResizeObserver`) against the MEASURED intrinsic widths of the
 * groups — never from a viewport number. This module is the pure half of that
 * decision: it takes numbers and returns a number, so vitest can pin every
 * boundary without a layout engine (happy-dom has none, and a green run there
 * proves no geometry).
 *
 * ── THE SHAPE: A TIER, NOT A BOOLEAN ─────────────────────────────────────────
 * A single breakpoint would fold every group at once, which re-creates the
 * original defect in mirror image (a threshold where the row jumps 1000px). The
 * tier is instead a COUNT of how many groups — in the owner's priority order —
 * render flat. The tiers fall out nested:
 *
 *   0  {}                          today's collapsed strip (the narrow default)
 *   1  {sort}                      what he named first
 *   2  {sort, per-page}            what he named second
 *   3  {sort, per-page, folder}    the head content filter joins, if it fits
 *   4  {sort, per-page, folder, site}
 *
 * `sort` leads because the owner named it first («можно открыть и сорт, и page»);
 * `per-page` is second for the same sentence. `folder` outranks `site` because it
 * is the strip's FIRST group and its pill set has a fixed width, while `site`'s
 * set is the server's `GROUP BY source_site` and can grow without bound.
 *
 * ── THE ARITHMETIC IS EXACT, AND THE COST IS MEASURED ────────────────────────
 * Every one of the strip's groups renders in every tier — only a group's SHAPE
 * changes between trigger and flat pill row — so the number of boundaries (the
 * 5px divider cells) is the same at every tier. The strip's content width is
 * therefore:
 *
 *   span(tier) = basePx + Σ (flat_k for the first `tier` groups, trigger_k for the rest)
 *
 * where `basePx` is the measured width of everything that never changes shape
 * (the flat groups, the dividers, the gaps) and `flat_k` / `trigger_k` are
 * measured from a hidden measuring rail, never guessed from a table — the site
 * list is the server's, the labels are the catalogue's, and the webfont moves
 * every one of them.
 */

/** The groups that CAN render flat, in the owner's priority order. */
export type InlineGroupKey = 'sort' | 'per-page' | 'folder' | 'site'

export const INLINE_PRIORITY: readonly InlineGroupKey[] = ['sort', 'per-page', 'folder', 'site']

/**
 * HYSTERESIS, and why it is asymmetric.
 *
 * UP a tier, the group set must fit with `TIER_SLACK_PX` to spare — a row that
 * sits within 23px of its edge is one label, one locale or one font substitution
 * away from overflowing, so it stays collapsed. This is the 24px the brief asked
 * for: a 1px resize cannot toggle the layout, because every upgrade clears a
 * 24px headroom that the boundary itself never sits inside.
 *
 * DOWN a tier there is NO slack, and that is not an oversight: the hard rule is
 * that the row must NEVER scroll — «if the measured sum exceeds the width, fall
 * back one tier». Tolerating 24px of overflow would buy symmetry by breaking the
 * one invariant the strip is built on. The asymmetric pair still cannot flap:
 * after a fallback, re-expanding requires the 24px headroom again, so the
 * knife-edge at `available = span` is a ~25px deadband (fallback at span > w,
 * re-expansion not before span ≤ w − 24), not a toggle.
 */
export const TIER_SLACK_PX = 24

/** A tier is a count of flat groups; this is its ceiling. */
export const MAX_TIER = INLINE_PRIORITY.length

export function clampTier(tier: number): number {
  if (!Number.isFinite(tier)) return 0
  return Math.max(0, Math.min(Math.trunc(tier), MAX_TIER))
}

/** The keys that render flat at `tier` — the first `tier` of `INLINE_PRIORITY`. */
export function inlineKeysFor(tier: number): readonly InlineGroupKey[] {
  return INLINE_PRIORITY.slice(0, clampTier(tier))
}

/**
 * THE PREDICATE, pure: can a row built from the given parts fit `availablePx`
 * while keeping `slackPx` of headroom?
 *
 * `partsPx` is whatever the caller is asking about — the spans of the groups
 * that would render, already carrying their share of the row's gaps and
 * dividers, because the caller measures whole groups and never re-derives
 * boundaries. Strict inequality against the slack: exactly-at-boundary is NOT
 * room, which is what makes the upgrade step a real deadband rather than a
 * knife edge the float rounding could sit on.
 */
export function canRenderInline(
  availablePx: number,
  partsPx: readonly number[],
  slackPx: number = TIER_SLACK_PX,
): boolean {
  if (!Number.isFinite(availablePx) || availablePx <= 0) return false
  let total = 0
  for (const part of partsPx) {
    if (!Number.isFinite(part)) return false
    total += part
  }
  return availablePx - total >= slackPx
}

/** Everything the tier decision needs, all of it measured by the component. */
export interface InlineTierMeasurements {
  /** The strip's usable content width: client box minus its own horizontal padding. */
  readonly availablePx: number
  /** Measured natural width of each group rendered FLAT (caption + every pill). */
  readonly flatPx: Readonly<Partial<Record<InlineGroupKey, number>>>
  /** Measured natural width of each group rendered COLLAPSED (its trigger). */
  readonly triggerPx: Readonly<Partial<Record<InlineGroupKey, number>>>
  /** Measured width of the part that never changes shape — flat groups, dividers, gaps. */
  readonly basePx: number
  /** How many groups are flat RIGHT NOW — the hysteresis is relative to this. */
  readonly currentTier: number
  /** Defaults to `TIER_SLACK_PX`; the tests pass narrower values to pin the edge. */
  readonly slackPx?: number
}

/**
 * The width the strip's content would occupy if `tier` groups rendered flat.
 * Exact by construction: every group renders at every tier, only its shape
 * changes, so the boundary count is constant and lives in `basePx`.
 */
export function tierSpanPx(measurements: InlineTierMeasurements, tier: number): number {
  const clamped = clampTier(tier)
  let total = measurements.basePx
  for (let i = 0; i < INLINE_PRIORITY.length; i++) {
    const key = INLINE_PRIORITY[i]!
    const flat = measurements.flatPx[key]
    const trigger = measurements.triggerPx[key]
    total += i < clamped ? flat ?? 0 : trigger ?? 0
  }
  return total
}

/**
 * THE TIER, pure. Two passes, both relative to `currentTier`:
 *
 *   DOWN: while the current composition overflows, drop one group. No slack —
 *   the row may never scroll, so the first measured pixel of overflow costs the
 *   tier its last flat group.
 *
 *   UP: while the NEXT group would fit with `TIER_SLACK_PX` to spare, add it.
 *
 * Monotone in the measurements, and stable across re-measurements: after an
 * upgrade there is ≥ 24px of headroom, so the next pass neither upgrades nor
 * downgrades; after a fallback there is no overflow, so the next pass cannot
 * fall back again and cannot upgrade until 24px reappear.
 */
export function resolveInlineTier(measurements: InlineTierMeasurements): number {
  const available = measurements.availablePx
  if (!Number.isFinite(available) || available <= 0) return clampTier(measurements.currentTier)
  const slack = measurements.slackPx ?? TIER_SLACK_PX

  let tier = clampTier(measurements.currentTier)
  while (tier > 0 && tierSpanPx(measurements, tier) > available) tier -= 1
  while (
    tier < MAX_TIER &&
    canRenderInline(available, [tierSpanPx(measurements, tier + 1)], slack)
  ) {
    tier += 1
  }
  return tier
}
