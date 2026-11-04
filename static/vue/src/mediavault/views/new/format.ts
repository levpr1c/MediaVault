/**
 * Formatting helpers — pure, locale-aware where the value is a human number.
 *
 * Kept out of the components so the same rules are used by the strip, the cards
 * and the tests, and so a date that cannot be parsed renders as NOTHING rather
 * than as `Invalid Date`. A missing date is a missing fact; printing a fake one
 * is worse than printing none.
 */

/** `2026-11-04T09:12:00Z` → `4 Nov 2026`. Empty string when unparseable. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  const time = date.getTime()
  if (!Number.isFinite(time)) return ''
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** `2026-11-04T09:12:00Z` → `4 Nov, 09:12`. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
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
