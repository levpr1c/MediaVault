/**
 * Date formatting — pure, and deliberately quiet.
 *
 * ── WHY A MISSING DATE RENDERS AS NOTHING HERE ─────────────────────────────
 * A wall post's date is optional: Rule34's DAPI serves no `created_at` at all, so
 * a third of a mixed wall can legitimately carry none. This helper returns `''`
 * for every unreadable value rather than `Invalid Date` or 1970, and the TILE
 * decides what to say instead («дата неизвестна» — a state, not an absence).
 *
 * ── WHY EPOCH SECONDS ──────────────────────────────────────────────────────
 * The server normalises every source date to unix SECONDS. An ISO string is still
 * accepted because some payloads carry one, but a number is never passed through
 * `new Date()` un-scaled: that renders 1970, and a wrong date is worse than none.
 */

/** A source date as epoch seconds, or `null` when the value is absent/unreadable. */
export function toEpoch(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string' || value === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : null
}

/** `1794240213` → `9 Nov 2026`. Empty string when unparseable. */
export function formatDate(value: number | string | null | undefined): string {
  const epoch = toEpoch(value)
  if (epoch === null) return ''
  const date = new Date(epoch * 1000)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}
