/**
 * CSRF (signed double-submit) — see src/app/csrf.py for the design note.
 *
 * The server issues a NON-HttpOnly `csrf` cookie on any response that arrives
 * without one; every mutating `/api/` request must echo it in `X-CSRF-Token`.
 * The universal writer-side hook is the inline bootstrap in
 * `templates/shared/csrf.html` (it wraps `window.fetch`), because the six
 * bundles, `static/legacy/` and the lightbox IIFE share no fetch helper and
 * plenty of call sites use raw `fetch()`. This module is the explicit path for
 * `shared/api.ts` so the API layer is correct even without that bootstrap.
 */

export const CSRF_COOKIE = 'csrf'
export const CSRF_HEADER = 'X-CSRF-Token'

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function readCookie(name: string): string {
  // No `document` in SSR/unit contexts — treat as "no token" so nothing changes.
  if (typeof document === 'undefined' || !document.cookie) return ''
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))
  return match ? decodeURIComponent(match[1] ?? '') : ''
}

export function csrfToken(): string {
  return readCookie(CSRF_COOKIE)
}

/**
 * Return `init` untouched unless it is a mutating request AND a token exists.
 * Identity is preserved in the no-op case on purpose: `shared/api.ts` keeps a
 * deliberate fetch-arity contract and many suites assert the exact init object.
 */
export function withCsrf(init?: RequestInit): RequestInit | undefined {
  const token = csrfToken()
  if (!token) return init
  const method = (init?.method ?? 'GET').toUpperCase()
  if (!MUTATING.has(method)) return init
  const headers = new Headers(init?.headers ?? {})
  if (headers.has(CSRF_HEADER)) return init
  headers.set(CSRF_HEADER, token)
  return { ...init, headers }
}
