/**
 * The shell permission tri-state — `static/vue/src/shared/perms.ts`.
 *
 * What this suite pins, in one place, because the contract is now the opposite of what
 * it used to be:
 *
 *   1. UNKNOWN (the shell has not rendered `data-role`) grants NOTHING. The old code
 *      answered "true" for every gate when `#app` was missing, which made "the payload
 *      has not arrived" indistinguishable from "you are allowed".
 *   2. An UNKNOWN ROLE (a string nobody recognises) grants NOTHING either — it must not
 *      inherit the `user` preset. The backend still presets `user` there; the client
 *      deliberately does not, because the client only decides what to SHOW.
 *   3. LOADED behaves exactly as before: explicit `users.permissions` overrides win, then
 *      the role preset, and `god` is a superset.
 *   4. The attributes are read synchronously off the mount element, so a real page is
 *      `loaded` on its very first read and no control ever flashes a wrong state.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  can,
  hasPerm,
  parsePermissions,
  readShellPerms,
  resolvePerms,
  shellElement,
  ROLE_PRESETS,
} from '../shared/perms'
import { canDownloadContentSearch, deviceDownloadEnabled, readShellAuth } from '../mediavault/utils/shellAuth'

function mountShell(attrs: Record<string, string>, id = 'app'): void {
  document.body.innerHTML = ''
  const el = document.createElement('div')
  el.id = id
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.appendChild(el)
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('unknown shell (no payload)', () => {
  it('readShellPerms reports unknown when there is no mount element', () => {
    document.body.innerHTML = ''
    expect(readShellPerms()).toEqual({ state: 'unknown', role: null, permissions: null })
  })

  it('readShellPerms reports unknown when data-role is empty or blank', () => {
    mountShell({ 'data-role': '' })
    expect(readShellPerms().state).toBe('unknown')
    mountShell({ 'data-role': '   ' })
    expect(readShellPerms().state).toBe('unknown')
  })

  it('can() grants nothing while unknown', () => {
    for (const perm of ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin']) {
      expect(can({ state: 'unknown', role: null, permissions: null }, perm)).toBe(false)
    }
  })

  it('the governed helpers all answer "no" while unknown', () => {
    document.body.innerHTML = ''
    expect(canDownloadContentSearch()).toBe(false)
    expect(deviceDownloadEnabled(null, { user: true, admin: true })).toBe(false)
    expect(deviceDownloadEnabled(undefined, null)).toBe(false)
    expect(readShellAuth()).toEqual({ state: 'unknown', role: null, permissions: null })
  })
})

describe('loaded shell', () => {
  it('reads the pair off the mount element synchronously', () => {
    mountShell({ 'data-role': 'admin', 'data-permissions': '' })
    const snapshot = readShellPerms()
    expect(snapshot.state).toBe('loaded')
    expect(snapshot.role).toBe('admin')
    // '' is the documented "no overrides → role preset" value, not an override map
    expect(snapshot.permissions).toBeNull()
    expect(can(snapshot, 'download')).toBe(true)
  })

  it('god is a superset without needing the permissions map', () => {
    for (const perm of ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin']) {
      expect(hasPerm('god', null, perm)).toBe(true)
      // even an explicit `false` does not demote god — backend parity
      expect(hasPerm('god', `{"${perm}":false}`, perm)).toBe(true)
    }
  })

  it('explicit permissions beat the preset in both directions', () => {
    expect(hasPerm('user', '{"download":true}', 'download')).toBe(true)
    expect(hasPerm('admin', '{"download":false}', 'download')).toBe(false)
    expect(hasPerm('moderator', '{"tag":false}', 'tag')).toBe(false)
  })

  it('falls back to the role preset when there are no overrides', () => {
    for (const role of ['admin', 'moderator', 'user'] as const) {
      for (const perm of ROLE_PRESETS[role]) {
        expect(hasPerm(role, null, perm)).toBe(true)
        expect(hasPerm(role, '', perm)).toBe(true)
      }
    }
    expect(hasPerm('user', null, 'admin')).toBe(false)
    expect(hasPerm('moderator', null, 'admin')).toBe(false)
  })
})

describe('unknown role (a string nobody recognises)', () => {
  it('grants nothing instead of inheriting the user preset', () => {
    expect(hasPerm('hacker', null, 'view')).toBe(false)
    expect(hasPerm('hacker', null, 'search')).toBe(false)
    expect(hasPerm('hacker', null, 'admin')).toBe(false)
    // ...and an explicit map does not rescue it either: the ROLE is the first gate
    // only because a made-up role is never a legitimate session.
    expect(hasPerm('hacker', '{"view":true,"admin":true}', 'view')).toBe(false)
  })

  it('is still `loaded` — unknown ROLE is not unknown PAYLOAD', () => {
    mountShell({ 'data-role': 'hacker' })
    const snapshot = readShellPerms()
    expect(snapshot.state).toBe('loaded')
    expect(snapshot.role).toBe('hacker')
    expect(can(snapshot, 'view')).toBe(false)
  })
})

describe('shell element discovery', () => {
  it('finds every shell mount id, not just #app', () => {
    for (const id of ['mv-admin-app', 'mv-settings', 'mv-home', 'mv-login', 'mv-setup']) {
      mountShell({ 'data-role': 'admin' }, id)
      expect(shellElement()?.id).toBe(id)
      expect(readShellPerms().state).toBe('loaded')
    }
  })

  it('resolves a raw pair without touching the DOM', () => {
    expect(resolvePerms('user', '{"view":true}')).toEqual({
      state: 'loaded',
      role: 'user',
      permissions: { view: true },
    })
    expect(resolvePerms(null, undefined).state).toBe('unknown')
  })

  it('keeps parsePermissions total', () => {
    expect(parsePermissions('nope')).toBeNull()
    expect(parsePermissions('{"evil":true}')).toEqual({})
  })
})
