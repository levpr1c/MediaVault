import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_DEVICE_DOWNLOAD_PRESET,
  DEFAULT_SERVER_DOWNLOAD_ROLES,
  canServerDownload,
  deviceDownloadEnabled,
  loadDownloadGates,
  resetDownloadGatesCache,
} from '../mediavault/utils/shellAuth'

/* W5-7 (D-DL) download matrix, demo 4 truth table:
 * device iff preset ON (default ON); server iff role in serverRoles AND
 * download perm; god always. Backend stays the real gate. */

describe('W5-7 download gate defaults', () => {
  it('device preset defaults all ON; server roles are moderator/admin/god', () => {
    expect(DEFAULT_DEVICE_DOWNLOAD_PRESET).toEqual({
      user: true, moderator: true, admin: true, god: true,
    })
    expect(DEFAULT_SERVER_DOWNLOAD_ROLES).toEqual(['moderator', 'admin', 'god'])
  })
})

describe('deviceDownloadEnabled (preset per role)', () => {
  it('user + presetON -> true; presetOFF -> false on both surfaces', () => {
    expect(deviceDownloadEnabled('user', DEFAULT_DEVICE_DOWNLOAD_PRESET)).toBe(true)
    expect(deviceDownloadEnabled('user', { ...DEFAULT_DEVICE_DOWNLOAD_PRESET, user: false })).toBe(false)
  })

  it('missing entry or payload -> default ON (fail-open visibility, backend gates)', () => {
    expect(deviceDownloadEnabled('user', {})).toBe(true)
    expect(deviceDownloadEnabled('user', null)).toBe(true)
    expect(deviceDownloadEnabled(null, { user: false })).toBe(true)
  })
})

describe('canServerDownload (role list AND download perm)', () => {
  const roles = DEFAULT_SERVER_DOWNLOAD_ROLES
  it('moderator/admin pass with preset perm; user never', () => {
    expect(canServerDownload('moderator', null, roles)).toBe(true)
    expect(canServerDownload('admin', null, roles)).toBe(true)
    expect(canServerDownload('user', null, roles)).toBe(false)
  })

  it('explicit download:true for user does NOT grant server (role list wins)', () => {
    expect(canServerDownload('user', '{"download":true}', roles)).toBe(false)
  })

  it('explicit download:false blocks a listed role', () => {
    expect(canServerDownload('moderator', '{"download":false}', roles)).toBe(false)
  })

  it('god always passes; unknown role falls back to denied', () => {
    expect(canServerDownload('god', '{"download":false}', roles)).toBe(true)
    expect(canServerDownload('stranger', null, roles)).toBe(false)
    expect(canServerDownload(null, null, roles)).toBe(true)
  })

  it('flipped serverRoles deny a listed role', () => {
    expect(canServerDownload('moderator', null, ['admin', 'god'])).toBe(false)
    expect(canServerDownload('admin', null, ['admin', 'god'])).toBe(true)
  })
})

describe('loadDownloadGates (cached /api/settings)', () => {
  beforeEach(() => {
    resetDownloadGatesCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetDownloadGatesCache()
  })

  it('reads both keys from /api/settings and caches (one fetch)', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        download_device_preset: { user: false, moderator: true, admin: true, god: true },
        download_server_roles: ['admin', 'god'],
      }),
    }))
    vi.stubGlobal('fetch', mockFetch)
    const first = await loadDownloadGates()
    expect(first.devicePreset.user).toBe(false)
    expect(first.serverRoles).toEqual(['admin', 'god'])
    const second = await loadDownloadGates()
    expect(second).toBe(first)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('network failure -> defaults (fail-open visibility)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    const gates = await loadDownloadGates()
    expect(gates.devicePreset).toEqual(DEFAULT_DEVICE_DOWNLOAD_PRESET)
    expect(gates.serverRoles).toEqual(DEFAULT_SERVER_DOWNLOAD_ROLES)
  })

  it('invalid payload shapes -> defaults', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ download_device_preset: 'nope', download_server_roles: 'nope' }),
    }))
    vi.stubGlobal('fetch', mockFetch)
    const gates = await loadDownloadGates()
    expect(gates.devicePreset).toEqual(DEFAULT_DEVICE_DOWNLOAD_PRESET)
    expect(gates.serverRoles).toEqual(DEFAULT_SERVER_DOWNLOAD_ROLES)
  })
})
