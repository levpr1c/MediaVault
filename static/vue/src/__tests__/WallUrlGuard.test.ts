/**
 * The wall's outbound-URL guard.
 *
 * ── WHAT IT PROTECTS ────────────────────────────────────────────────────────
 * A post's `page_url` comes from a remote booru payload, and this page hands it to
 * `window.open` when the shared lightbox is not mounted. Vue does not sanitise a
 * navigation target any more than it sanitises `href`, so a `javascript:` value
 * would run on this origin the moment the picture is clicked.
 *
 * The previous revision's guard lived on `PostCard.vue`'s source anchor. That card
 * is gone with the feed list, so the rule moved to `safeExternalUrl` — one pure
 * function, one address, tested here rather than in the DOM, because the only
 * caller is a fallback path that needs a mounted router to reach.
 */
import { describe, expect, it } from 'vitest'

import { safeExternalUrl } from '../mediavault/views/new/wall-logic'

describe('safeExternalUrl', () => {
  it('keeps an absolute http(s) post URL', () => {
    expect(safeExternalUrl('https://danbooru.donmai.us/posts/42')).toBe('https://danbooru.donmai.us/posts/42')
    expect(safeExternalUrl('http://rule34.xxx/index.php?p=post&id=1')).toBe('http://rule34.xxx/index.php?p=post&id=1')
  })

  it('refuses a javascript: URL', () => {
    expect(safeExternalUrl('javascript:alert(document.cookie)')).toBe('')
    expect(safeExternalUrl(' JavaScript:alert(1)')).toBe('')
  })

  it('refuses a data: URL', () => {
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('')
  })

  it('refuses an empty value and a relative one', () => {
    expect(safeExternalUrl('')).toBe('')
    expect(safeExternalUrl('   ')).toBe('')
    expect(safeExternalUrl('/mediavault/gallery')).toBe('')
    expect(safeExternalUrl('posts/42')).toBe('')
  })

  it('refuses anything that is not a URL at all', () => {
    expect(safeExternalUrl('not a url')).toBe('')
    expect(safeExternalUrl('//cdn.example.test/x.jpg')).toBe('')
  })
})
