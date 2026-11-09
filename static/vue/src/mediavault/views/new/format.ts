/**
 * Formatting helpers — pure, locale-aware where the value is a human number.
 *
 * Kept out of the components so the same rules are used by the strip, the cards
 * and the tests, and so a date that cannot be parsed renders as NOTHING rather
 * than as `Invalid Date`. A missing date is a missing fact; printing a fake one
 * is worse than printing none.
 *
 * ── WHY EPOCH SECONDS ARE THE DEFAULT INPUT ─────────────────────────────────
 * The server normalises every source date to unix SECONDS (`search_v2.
 * parse_created_at`), and `0` is its "unknown" — rule34's DAPI serves no
 * per-post date at all, so a third of a mixed feed can legitimately carry `0`.
 * An ISO string is still accepted because `watermark.downloaded_at` is one, but
 * a number is never passed through `new Date()` un-scaled: that would render
 * 1970, and a wrong date is worse than a blank one.
 */

/** A source date as epoch seconds, or `null` when the value is absent/unreadable. */
export function toEpoch(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string' || value === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : null
}

function asDate(value: number | string | null | undefined): Date | null {
  const epoch = toEpoch(value)
  return epoch === null ? null : new Date(epoch * 1000)
}

/** `1794240213` → `9 Nov 2026`. Empty string when unparseable. */
export function formatDate(value: number | string | null | undefined): string {
  const date = asDate(value)
  if (date === null) return ''
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** `1794240213` → `9 Nov, 21:13`. */
export function formatDateTime(value: number | string | null | undefined): string {
  const date = asDate(value)
  if (date === null) return ''
  return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${date.toLocaleTimeString(
    undefined,
    { hour: '2-digit', minute: '2-digit' },
  )}`
}

/** Counts read as words on a card, never as `12345`. */
export function formatCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0'
  return value.toLocaleString()
}

/**
 * A score is only shown when it is a real number — the contract types it
 * `number`, but a source that omits it must not render `NaN` or `0` as if the
 * post had been scored zero.
 */
export function formatScore(score: number | null | undefined): string {
  if (typeof score !== 'number' || !Number.isFinite(score)) return ''
  return formatCount(Math.round(score))
}
