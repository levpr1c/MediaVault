import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * Legacy-JS XSS remediation (F-12 / F-13 / F-20).
 *
 * The legacy vanilla-JS files (static/legacy) have NO module system and
 * are served as-is. They are IIFEs that attach to `window` (Shared,
 * MediaVaultTags, ManualTagfetch). There is no bundler, so the only way
 * to unit-test them is to read the real source and evaluate it inside the
 * happy-dom `window`, then exercise the actual HTML-building functions
 * with malicious input and assert the output is escaped.
 *
 * Covered:
 *  - F-12: manual-v2.js onclick/ondrop attribute values built from
 *    user-controlled file paths/tags go through Shared.escAttr.
 *  - F-13: Shared.notify renders via textContent (no HTML injection);
 *    <a>-link rendering ONLY via Shared.sanitizeNotifyHtml (whitelist
 *    http/https hrefs) + explicit Shared.notifyHtml opt-in.
 *  - F-20: tags.js data-tag attribute values go through Shared.escAttr.
 *
 * NOTE on attribute assertions: after innerHTML round-trip the browser
 * re-serializes attribute values, decoding &gt;/&lt; but KEEPING &quot;.
 * The security property is that the double-quote is escaped (&quot;) so a
 * value cannot break out of a double-quoted attribute — we assert that.
 * ═══════════════════════════════════════════════════════════════ */

const LEGACY = join(process.cwd(), '../legacy')

const MALICIOUS_ATTR = '"><script>alert(1)</script>'

function readLegacy(rel: string): string {
  return readFileSync(join(LEGACY, rel), 'utf8')
}

/** Evaluate a legacy IIFE source inside the happy-dom window. */
function evalInWindow(src: string): void {
  window.eval(src)
}

let Shared: any
let MediaVaultTags: any
let ManualTagfetch: any

beforeEach(() => {
  // happy-dom exposes window/document/DOMParser; utils.js also touches bare
  // `CSS` (polyfill) — expose it on window so the eval doesn't throw.
  // vitest 5 + happy-dom: window.CSS is getter-only, assign via defineProperty.
  try {
    if (!(window as any).CSS) {
      Object.defineProperty(window, 'CSS', { value: {}, configurable: true })
    }
  } catch {
    /* CSS global already locked — legacy code guards its own access */
  }
  document.body.innerHTML = ''
  const existing = document.getElementById('toastContainer')
  if (existing) existing.remove()

  evalInWindow(readLegacy('shared/utils.js'))
  Shared = (window as any).Shared
  expect(typeof Shared.escAttr).toBe('function')
})

afterEach(() => {
  document.body.innerHTML = ''
  delete (window as any).Shared
  delete (window as any).MediaVaultTags
  delete (window as any).ManualTagfetch
  delete (window as any).MediaVaultAPI
  delete (window as any).TagfetchAPI
  delete (window as any).CONFIG
  delete (window as any).fetch
})

describe('F-12/F-20 — Shared.escAttr escapes attribute values', () => {
  it('escapes " < > & so a value cannot break out of a double-quoted attribute', () => {
    expect(Shared.escAttr(MALICIOUS_ATTR)).toBe('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(Shared.escAttr('" onmouseover="alert(1)')).toBe('&quot; onmouseover=&quot;alert(1)')
    expect(Shared.escAttr('a&b')).toBe('a&amp;b')
  })

  it('does NOT escape single quotes (JS-string-in-attribute context needs \\\')', () => {
    // escAttr is used inside onclick/ondrop where the value is a JS string
    // literal; &#39; would decode to ' before JS parsing and break the string.
    expect(Shared.escAttr("it's")).toBe("it's")
  })

  it('returns non-string input unchanged', () => {
    expect(Shared.escAttr(undefined)).toBeUndefined()
    expect(Shared.escAttr(null)).toBeNull()
    expect(Shared.escAttr(42)).toBe(42)
  })
})

describe('F-13 — Shared.notify renders textContent (no HTML injection)', () => {
  it('renders a malicious message as plain text, not HTML', () => {
    Shared.notify('<img src=x onerror="alert(1)">', 'error')
    const toast = document.querySelector('#toastContainer > div') as HTMLElement
    expect(toast).not.toBeNull()
    // textContent shows the literal markup; no <img> element is created.
    expect(toast.querySelector('img')).toBeNull()
    expect(toast.textContent).toContain('<img src=x onerror="alert(1)">')
  })

  it('renders a <script>-bearing message as text', () => {
    Shared.notify('<script>alert(1)</script>', 'info')
    const toast = document.querySelector('#toastContainer > div') as HTMLElement
    expect(toast.querySelector('script')).toBeNull()
    expect(toast.textContent).toContain('<script>alert(1)</script>')
  })
})

describe('F-13 — Shared.sanitizeNotifyHtml whitelists http(s) links only', () => {
  it('keeps a safe https link', () => {
    const out = Shared.sanitizeNotifyHtml('<a href="https://example.com">link</a>')
    expect(out).toContain('href="https://example.com"')
    expect(out).toContain('>link</a>')
  })

  it('strips a javascript: href (keeps text, drops href)', () => {
    const out = Shared.sanitizeNotifyHtml('<a href="javascript:alert(1)">click</a>')
    expect(out).not.toContain('javascript:')
    expect(out).toContain('click')
  })

  it('strips a data: href', () => {
    const out = Shared.sanitizeNotifyHtml('<a href="data:text/html,<script>alert(1)</script>">x</a>')
    expect(out).not.toContain('data:')
  })

  it('strips all non-href attributes from <a> (onclick, style, target)', () => {
    const out = Shared.sanitizeNotifyHtml('<a href="https://e.com" onclick="alert(1)" style="x" target="_blank">t</a>')
    expect(out).not.toContain('onclick')
    expect(out).not.toContain('style=')
    expect(out).not.toContain('target=')
    expect(out).toContain('href="https://e.com"')
  })

  it('unwraps non-<a> elements to text (neutralizes <img onerror>)', () => {
    const out = Shared.sanitizeNotifyHtml('<img src=x onerror="alert(1)">')
    expect(out).not.toContain('<img')
    expect(out).not.toContain('onerror')
  })

  it('neutralizes nested <a><img></a> (img unwrapped, no onerror survives)', () => {
    const out = Shared.sanitizeNotifyHtml('<a href="https://e.com"><img src=x onerror="alert(1)"></a>')
    expect(out).not.toContain('<img')
    expect(out).not.toContain('onerror')
  })

  it('returns empty string for non-string / empty input', () => {
    expect(Shared.sanitizeNotifyHtml('')).toBe('')
    expect(Shared.sanitizeNotifyHtml(undefined as any)).toBe('')
  })
})

describe('F-13 — Shared.notifyHtml renders sanitized HTML only', () => {
  it('renders a safe link as an <a> element', () => {
    Shared.notifyHtml('<a href="https://example.com">go</a>', 'info')
    const toast = document.querySelector('#toastContainer > div') as HTMLElement
    const a = toast.querySelector('a')
    expect(a).not.toBeNull()
    expect(a!.getAttribute('href')).toBe('https://example.com')
  })

  it('does not render a javascript: link as a clickable <a>', () => {
    Shared.notifyHtml('<a href="javascript:alert(1)">x</a>', 'info')
    const toast = document.querySelector('#toastContainer > div') as HTMLElement
    const a = toast.querySelector('a')
    // href stripped → <a> remains but is not a clickable link.
    expect(a).not.toBeNull()
    expect(a!.getAttribute('href')).toBeNull()
    expect(toast.textContent).toContain('x')
  })
})

describe('F-20 — tags.js data-tag values are escaped', () => {
  function loadTags(): void {
    // tags.js references Shared + MediaVaultAPI (only used in loadCategories,
    // not in the render fns under test) + internal _catCache/_catList/_tagToCatName.
    ;(window as any).MediaVaultAPI = {}
    evalInWindow(readLegacy('shared/gallery/tags.js'))
    MediaVaultTags = (window as any).MediaVaultTags
    expect(typeof MediaVaultTags.renderPopularTags).toBe('function')
  }

  beforeEach(loadTags)

  it('renderPopularTags escapes data-tag attribute values', () => {
    const container = document.createElement('div')
    container.id = 'pop'
    document.body.appendChild(container)
    ;(window as any).fetch = () =>
      Promise.resolve({ json: () => Promise.resolve({ tags: [{ name: MALICIOUS_ATTR, count: 1 }] }) })
    MediaVaultTags.renderPopularTags('pop')
    // renderPopularTags is fire-and-forget (does not return the fetch promise);
    // flush the microtask queue so the .then callback runs.
    return new Promise((r) => setTimeout(r, 0)).then(() => {
      const html = container.innerHTML
      // The malicious " must be escaped (&quot;) so it cannot break out of data-tag="...".
      expect(html).toContain('&quot;')
      // The " is escaped, so the value cannot break out of data-tag="...".
      expect(html).not.toContain('data-tag=""><script>')
    })
  })

  it('renderContextualPopularTags escapes data-tag values', () => {
    const container = document.createElement('div')
    container.id = 'ctx'
    document.body.appendChild(container)
    MediaVaultTags.renderContextualPopularTags('ctx', [{ tags: MALICIOUS_ATTR }])
    const html = container.innerHTML
    expect(html).toContain('&quot;')
    expect(html).not.toContain('data-tag=""><script>')
  })

  it('renderCategorizedTags escapes data-tag values', () => {
    const container = document.createElement('div')
    container.id = 'cat'
    document.body.appendChild(container)
    MediaVaultTags.renderCategorizedTags('cat', { [MALICIOUS_ATTR]: 1 })
    const html = container.innerHTML
    expect(html).toContain('&quot;')
    expect(html).not.toContain('data-tag=""><script>')
  })
})

describe('F-12 — manual-v2.js onclick/ondrop attribute values are escaped', () => {
  function loadManual(): void {
    // manual-v2.js references Shared + TagfetchAPI (used in async fns) +
    // window.CONFIG (only in init()).
    ;(window as any).TagfetchAPI = {}
    ;(window as any).CONFIG = {}
    evalInWindow(readLegacy('tagfetch/manual/manual-v2.js'))
    ManualTagfetch = (window as any).ManualTagfetch
    expect(typeof ManualTagfetch.renderDbTags).toBe('function')
  }

  beforeEach(loadManual)

  it('renderDbTags escapes tag text (no <script> injection)', () => {
    const html = ManualTagfetch.renderDbTags(MALICIOUS_ATTR, {})
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('loadBrowser escapes onclick/ondrop attributes built from file paths', () => {
    // Provide the DOM containers loadBrowser writes into.
    const browser = document.createElement('div')
    browser.id = 'browseBrowser'
    const breadcrumb = document.createElement('div')
    breadcrumb.id = 'browseBreadcrumb'
    document.body.appendChild(browser)
    document.body.appendChild(breadcrumb)

    const evilPath = `Gallery/${MALICIOUS_ATTR}`
    ;(window as any).TagfetchAPI = {
      browse: () =>
        Promise.resolve({
          path: 'Gallery',
          parent: null,
          entries: [
            { name: 'evil.jpg', path: evilPath, rel_path: evilPath, is_dir: false, mtime: 0 },
          ],
        }),
      checkStatus: () => Promise.resolve({}),
    }

    ManualTagfetch.loadBrowser('Gallery')
    // loadBrowser is fire-and-forget (does not return the browse promise);
    // flush the microtask queue so the .then callback runs.
    return new Promise((r) => setTimeout(r, 0)).then(() => {
      const html = browser.innerHTML
      // The malicious " in the file path must be escaped in onclick/ondrop
      // attributes so it cannot break out of the double-quoted attribute.
      expect(html).toContain('&quot;')
      // The " is escaped, so the value cannot break out of the onclick/ondrop
      // attribute (no raw "><script> breakout).
      expect(html).not.toContain('"><script>')
    })
  })
})
