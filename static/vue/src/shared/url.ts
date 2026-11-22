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
