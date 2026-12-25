/**
 * PER-USER, PER-DEVICE GALLERY PREFERENCES (owner, 2026-12-26).
 *
 * The gallery tag filter is stored only in this browser's localStorage — it is
 * never sent to / read from the server, so another device cannot inherit it.
 * On a shared device, two accounts must not share it either: the shell renders
 * `data-username` on `#app` and prefs live under `mv-mockup-settings:<username>`.
 */

import { Storage } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  PREFS_STORAGE_KEY,
  defaultPrefs,
  prefsStorageKey,
  readPrefs,
  writePrefs,
} from '../mediavault/views/gallery/core/store/prefs'

function shellAs(username: string): void {
  document.body.innerHTML = `<div id="app" data-username="${username}"></div>`
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage())
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('gallery prefs are local to the account and to this device', () => {
  it('keeps selected tags in a username-scoped localStorage bucket', () => {
    shellAs('alice')
    expect(prefsStorageKey()).toBe(`${PREFS_STORAGE_KEY}:alice`)

    writePrefs({ ...defaultPrefs(), selectedTags: ['big_ass', 'big_breasts'] })

    expect(localStorage.getItem(PREFS_STORAGE_KEY)).toBeNull()
    const raw = localStorage.getItem(`${PREFS_STORAGE_KEY}:alice`)
    expect(raw).not.toBeNull()
    expect((JSON.parse(raw!) as { selectedTags: string[] }).selectedTags).toEqual([
      'big_ass',
      'big_breasts',
    ])
    expect(readPrefs().selectedTags).toEqual(['big_ass', 'big_breasts'])
  })

  it('does not show one account’s tags to another account on the same device', () => {
    shellAs('alice')
    writePrefs({ ...defaultPrefs(), selectedTags: ['big_ass'] })

    shellAs('bob')
    expect(prefsStorageKey()).toBe(`${PREFS_STORAGE_KEY}:bob`)
    expect(readPrefs().selectedTags).toEqual([])

    shellAs('alice')
    expect(readPrefs().selectedTags).toEqual(['big_ass'])
  })

  it('does not leak a legacy unscoped tag filter into a named account', () => {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ v: 1, selectedTags: ['legacy_tag'] }),
    )
    shellAs('alice')
    expect(readPrefs().selectedTags).toEqual([])
  })

  it('falls back to the base key when there is no shell username', () => {
    expect(prefsStorageKey()).toBe(PREFS_STORAGE_KEY)
    writePrefs({ ...defaultPrefs(), selectedTags: ['solo'] })
    expect(localStorage.getItem(PREFS_STORAGE_KEY)).toContain('solo')
  })
})
