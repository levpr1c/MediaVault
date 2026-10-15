/* Danbooru CDN display proxy.
 *
 * cdn.donmai.us is IP-blocked for direct browser fetches, so card/lightbox
 * <img> URLs on those hosts go through GET /api/cdn?url=<encoded> (server
 * fetches with the outbound proxy). R34 api-cdn and local /api/* paths are
 * returned untouched. Host match is exact on URL.hostname — userinfo tricks
 * (host@evil.test) and suffix tricks (host.evil.test) never match.
 */

const CDN_PROXY_HOSTS: ReadonlySet<string> = new Set(['cdn.donmai.us', 'danbooru.donmai.us'])

export function proxiedCdnUrl(url: string | undefined | null): string {
  if (!url) return ''
  if (url.startsWith('/')) return url
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return url
  }
  if (!CDN_PROXY_HOSTS.has(host)) return url
  return '/api/cdn?url=' + encodeURIComponent(url)
}
