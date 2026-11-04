import { describe, it, expect } from 'vitest'
import { proxiedCdnUrl, unwrapProxyUrl } from '../shared/cdnProxy'

/* The two directions must stay exact inverses for the hosts this repo proxies,
 * because a download hands the BACKEND a URL and the backend fetches it with
 * its own client. A proxy path there means "fetch my own origin", which dies
 * with "Request URL is missing an 'http://' or 'https://' protocol".
 */

const DAN = 'https://cdn.donmai.us/original/ab/cd/f.png'
const R34 = 'https://api-cdn.rule34.xxx/images/4101.png'

describe('proxiedCdnUrl', () => {
  it('wraps Danbooru hosts and leaves others alone', () => {
    expect(proxiedCdnUrl(DAN)).toBe('/api/cdn?url=' + encodeURIComponent(DAN))
    expect(proxiedCdnUrl('https://danbooru.donmai.us/posts/1')).toBe(
      '/api/cdn?url=' + encodeURIComponent('https://danbooru.donmai.us/posts/1'),
    )
    expect(proxiedCdnUrl(R34)).toBe(R34)
    expect(proxiedCdnUrl('/api/media?path=x')).toBe('/api/media?path=x')
    expect(proxiedCdnUrl('')).toBe('')
  })
})

describe('unwrapProxyUrl', () => {
  it('inverts the /api/cdn display proxy', () => {
    expect(unwrapProxyUrl(proxiedCdnUrl(DAN))).toBe(DAN)
  })

  it('inverts the /api/media media proxy', () => {
    const wrapped = '/api/media?path=' + encodeURIComponent('https://cdn.example.test/a.jpg')
    expect(unwrapProxyUrl(wrapped)).toBe('https://cdn.example.test/a.jpg')
  })

  it('passes through direct URLs, empty values and garbage', () => {
    expect(unwrapProxyUrl(R34)).toBe(R34)
    expect(unwrapProxyUrl('')).toBe('')
    expect(unwrapProxyUrl(null)).toBe('')
    expect(unwrapProxyUrl(undefined)).toBe('')
    expect(unwrapProxyUrl('/relative/path')).toBe('/relative/path')
    // Malformed percent-encoding must not throw.
    expect(unwrapProxyUrl('/api/cdn?url=%E0%A4%A')).toBe('/api/cdn?url=%E0%A4%A')
  })
})
