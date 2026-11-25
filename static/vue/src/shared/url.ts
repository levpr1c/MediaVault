/**
 * URL-гигиена для любых переходов, у которых адрес пришёл извне.
 *
 * Один экземпляр правила на всё дерево: `mediavault/views/new/wall-logic.ts`
 * реэкспортирует его, чтобы не плодить вторую копию проверки схемы.
 */

/**
 * A URL safe to hand to `window.open`.
 *
 * A post's `page_url` comes from a remote booru payload, and `window.open` on a
 * `javascript:` URL is still a navigation with attacker-controlled scheme — the
 * guard the deleted `PostCard` anchor had, in the form this surface needs. Only
 * absolute http(s) survives; anything else answers `''` and the caller does not
 * navigate at all.
 */
export function safeExternalUrl(raw: string): string {
  const value = raw.trim()
  if (value === '') return ''
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : ''
  } catch {
    return ''
  }
}

/**
 * `?page=N` → a positive integer, or `null` when the value is absent or unusable.
 *
 * Both paginated lists that make their page addressable read the query with this
 * function, so "`page=0`", "`page=abc`", "`page=-3`" and "`page=12.7`" cannot mean
 * a different thing on one screen than on the other. Floors toward the start of
 * the list, and only ever reports a page that exists as a concept (1+).
 *
 * vue-router hands repeated params over as arrays; the first value wins, which is
 * the same "first one is the address" rule the browser's own URL parsing follows.
 */
export function parsePageQuery(raw: unknown): number | null {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (first === undefined || first === null || first === '') return null
  const value = Number(first)
  if (!Number.isFinite(value) || value < 1) return null
  return Math.floor(value)
}
