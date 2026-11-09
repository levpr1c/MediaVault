/**
 * `static/vue/src/shell/actions.ts` — the delegated dispatcher that replaced every
 * inline `on*=` attribute in `templates/**`. It is a verbatim port of the old
 * `static/legacy/shared/actions.js`, still a classic IIFE with no imports/exports,
 * which is why it can be read as source and executed as one.
 *
 * This file exists because that replacement is only safe if the delegation really is
 * behaviour-identical: the CSP forbids inline handlers (`script-src-attr` has no hash
 * escape), so a handler that silently stops firing does not fail loudly — the button
 * just stops working, and on the legacy gallery that is the owner's standing rule.
 *
 * The dispatcher is a classic script (an IIFE over `window`), so the test loads its
 * source and executes it once in the happy-dom environment, exactly the way a
 * `<script src>` would. Each assertion below names the inline attribute it replaced.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SOURCE = readFileSync(join(__dirname, '../shell/actions.ts'), 'utf8')

interface Calls {
  [key: string]: unknown[][]
}

let calls: Calls = {}
let loaded = false

/** Load the IIFE ONCE — it registers its listeners on `document`, so re-running it in
 *  every `beforeEach` would stack one dispatcher per test and fire each action N times. */
function loadDispatcher(): Calls {
  if (loaded) return calls
  loaded = true
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      ;(calls[name] ??= []).push(args)
    }

  // The legacy namespaces are declared in `src/globals.d.ts` with their full surface;
  // the dispatcher only ever calls one method of each, so the stubs go in as an
  // untyped bag rather than as half-built implementations of those interfaces.
  const w = window as unknown as Record<string, unknown>
  w.MediaVaultGallery = {
    toggleDateSort: record('toggleDateSort'),
    toggleFetchedOnly: record('toggleFetchedOnly'),
  }
  w.MediaVault = {
    openCategoryModal: record('openCategoryModal'),
    closeCategoryModal: record('closeCategoryModal'),
  }
  w.Shared = { toggleTheme: record('toggleTheme'), toggleLang: record('toggleLang') }
  w.ManualTagfetch = {
    toggleDateSort: record('mtToggleDateSort'),
    setFilter: record('setFilter'),
    filterFiles: record('filterFiles'),
    fetchTags: record('fetchTags'),
    executeSaveAll: record('executeSaveAll'),
  }
  w.TagfetchAuto = { toggleAutoScroll: record('toggleAutoScroll') }
  w.startAutoScan = record('startAutoScan')
  w.saveAllAutoResults = record('saveAllAutoResults')

  // eslint-disable-next-line no-new-func -- the file is a browser IIFE, not a module
  new Function(SOURCE)()
  return calls
}

function click(selector: string, root: ParentNode = document.body): void {
  const el = root.querySelector(selector)
  if (!el) throw new Error(`no element for ${selector}`)
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  calls = {}
  loadDispatcher()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('legacy gallery toolbar and drawer', () => {
  it('data-action="gallery-toggle-date-sort" calls MediaVaultGallery.toggleDateSort', () => {
    document.body.innerHTML = '<button id="sortDateBtn" data-action="gallery-toggle-date-sort">sort</button>'
    click('#sortDateBtn')
    expect(calls.toggleDateSort).toHaveLength(1)
  })

  it('data-action="gallery-toggle-fetched-only" calls MediaVaultGallery.toggleFetchedOnly', () => {
    document.body.innerHTML = '<button data-action="gallery-toggle-fetched-only">tags</button>'
    click('[data-action]')
    expect(calls.toggleFetchedOnly).toHaveLength(1)
  })

  it('a click on a CHILD of the control still dispatches (delegation, not a listener)', () => {
    document.body.innerHTML =
      '<button data-action="gallery-toggle-fetched-only"><span id="inner">Tags</span></button>'
    click('#inner')
    expect(calls.toggleFetchedOnly).toHaveLength(1)
  })

  it('category modal open/close', () => {
    document.body.innerHTML = `
      <button id="open" data-action="mv-open-category-modal">open</button>
      <div id="ov" data-action="mv-close-category-modal"></div>`
    click('#open')
    click('#ov')
    expect(calls.openCategoryModal).toHaveLength(1)
    expect(calls.closeCategoryModal).toHaveLength(1)
  })
})

describe('theme + language buttons (shared/macros.html)', () => {
  it('calls Shared.toggleTheme / Shared.toggleLang', () => {
    document.body.innerHTML = `
      <button id="themeToggle" data-action="shared-toggle-theme"></button>
      <button id="langToggle" data-action="shared-toggle-lang"></button>`
    click('#themeToggle')
    click('#langToggle')
    expect(calls.toggleTheme).toHaveLength(1)
    expect(calls.toggleLang).toHaveLength(1)
  })
})

describe('content-mgmt dropdowns (CMHeader, moved out of base.html)', () => {
  it('opens the target and closes the siblings; a click elsewhere closes all', () => {
    document.body.innerHTML = `
      <div class="cm-hdr-tf" id="cmHdrTf">
        <button id="tfBtn" data-action="cm-toggle" data-target="cmHdrTf"></button>
      </div>
      <div class="cm-hdr-tf" id="cmHdrTags">
        <button id="tagsBtn" data-action="cm-toggle" data-target="cmHdrTags"></button>
      </div>
      <p id="outside">elsewhere</p>`

    click('#tfBtn')
    expect(document.getElementById('cmHdrTf')!.classList.contains('open')).toBe(true)
    expect(document.getElementById('cmHdrTags')!.classList.contains('open')).toBe(false)

    click('#tagsBtn')
    // the second toggle opens itself and closes the first — the old
    // `stopPropagation()` in the inline handler did exactly this
    expect(document.getElementById('cmHdrTf')!.classList.contains('open')).toBe(false)
    expect(document.getElementById('cmHdrTags')!.classList.contains('open')).toBe(true)

    click('#outside')
    expect(document.getElementById('cmHdrTags')!.classList.contains('open')).toBe(false)
  })

  it('window.CMHeader.toggle still works for direct callers', () => {
    document.body.innerHTML = '<div class="cm-hdr-tf" id="x"></div>'
    const cm = (window as unknown as { CMHeader: { toggle(ev: unknown, id: string): void } }).CMHeader
    cm.toggle({ stopPropagation() {} }, 'x')
    expect(document.getElementById('x')!.classList.contains('open')).toBe(true)
  })
})

describe('tagfetch manual (tagfetch/manual.html)', () => {
  it('setFilter gets its argument from data-arg, not from a closure', () => {
    document.body.innerHTML = `
      <button id="fDb" data-action="mt-set-filter" data-arg="db"></button>
      <button id="fAll" data-action="mt-set-filter" data-arg="all"></button>`
    click('#fDb')
    click('#fAll')
    expect(calls.setFilter).toEqual([['db'], ['all']])
  })

  it('the file filter reads the input VALUE at dispatch time', () => {
    document.body.innerHTML =
      '<input id="mtFileSearch" data-input-action="mt-filter-files" value="abc">'
    const input = document.getElementById('mtFileSearch') as HTMLInputElement
    input.value = 'zzz'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    expect(calls.filterFiles).toEqual([['zzz']])
  })

  it('fetch and save-all buttons reach ManualTagfetch', () => {
    document.body.innerHTML = `
      <button id="f" data-action="mt-fetch-tags"></button>
      <button id="s" data-action="mt-execute-save-all"></button>`
    click('#f')
    click('#s')
    expect(calls.fetchTags).toHaveLength(1)
    expect(calls.executeSaveAll).toHaveLength(1)
  })
})

describe('tagfetch auto (tagfetch/auto.html)', () => {
  it('the scan buttons reach their globals', () => {
    document.body.innerHTML = `
      <button id="scan" data-action="tf-start-auto-scan"></button>
      <button id="save" data-action="tf-auto-save-all"></button>
      <button id="scroll" data-action="tf-auto-toggle-scroll"></button>`
    click('#scan')
    click('#save')
    click('#scroll')
    expect(calls.startAutoScan).toHaveLength(1)
    expect(calls.saveAllAutoResults).toHaveLength(1)
    expect(calls.toggleAutoScroll).toHaveLength(1)
  })
})

describe('failure modes', () => {
  it('an action whose owning file is not loaded logs instead of throwing', () => {
    // `src/shell/logger.ts` defines MV_LOGGER on every shell page.
    const warn = vi.fn()
    ;(window as unknown as Record<string, unknown>).MV_LOGGER = { warn }
    delete (window as unknown as Record<string, unknown>).MediaVault
    document.body.innerHTML = '<button data-action="mv-open-category-modal"></button>'
    expect(() => click('[data-action]')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('MediaVault.openCategoryModal')
  })

  it('an element with no action is ignored', () => {
    document.body.innerHTML = '<button id="plain">plain</button>'
    expect(() => click('#plain')).not.toThrow()
  })
})
