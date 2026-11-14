/**
 * Variant B of the toolbar's group separation — the owner's pick, 2026-11-14
 * («вариант Б с этой… с артиклем мне нравится, я бы его попробовал»).
 *
 * The defect it answers is MEASURED, not aesthetic: the strip carried four buttons
 * whose entire label was `All` — folder, kind, site and the page-size sentinel —
 * so nothing on screen said which axis a given `All` belonged to. B draws one
 * 1×18px rule per boundary and writes the axis inline, in front of each group's
 * first control.
 *
 * What this suite holds, and nothing else:
 *   1. the DIVIDERS are real elements and there is exactly one fewer than groups;
 *   2. the axis is a SIBLING of the buttons, never their text — the reason is in
 *      `SettingsToolbar.vue`'s header: three other suites assert a pill's
 *      `textContent` is exactly `All` / `30` / `Comics (488)`;
 *   3. the axis is AUDIBLE: it is `aria-hidden` on screen because the group's
 *      `aria-label` already carries the same string, and the group's first control
 *      repeats it in its own accessible name, which is the only way a reader who
 *      lands on the button directly ever hears it;
 *   4. `tagged` deliberately has no caption — its one control's label IS the axis.
 *
 * This is markup and naming only. Geometry (whether the row fits, how many pills
 * the edge clips) cannot be asserted here: happy-dom has no layout engine, so the
 * numbers live in `.slim/deepwork/foundation/tb-measure.mjs` and in the report,
 * with their viewport.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsToolbar from '../mediavault/views/gallery/ui/SettingsToolbar.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { cssBlock, declaration } from './galleryCss'

/**
 * The sheet off disk, not `?raw`: `vitest.config.ts` does not enable `css: true`, and
 * Vite's CSS plugin intercepts `?raw`, so an import would yield an empty string and
 * every CSS assertion below would pass vacuously.
 */
function readToolbarCss(): string {
  return readFileSync(
    join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'SettingsToolbar.css'),
    'utf8',
  )
}

let wrapper: VueWrapper | null = null

function mountToolbar(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(SettingsToolbar, { attachTo: document.body, global: { plugins: [pinia] } })
  return wrapper
}

function root(): Element {
  if (wrapper === null) throw new Error('nothing mounted')
  return wrapper.element as Element
}

function groups(): Element[] {
  return [...root().querySelectorAll('[data-slot="toolbar"] [role="group"]')]
}

function groupOf(key: string): Element {
  const found = root().querySelector(`[data-slot="toolbar"] [data-group="${key}"]`)
  if (found === null) throw new Error(`no group ${key}`)
  return found.closest('[role="group"]') as Element
}

beforeEach(() => {
  window.localStorage?.clear()
  // The store fires `load()` from its setup body; an unstubbed mount outlives the
  // test with a real request in flight (`GallerySortMenu` stubs it for the same
  // reason).
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: [],
        total: 0,
        pages: 1,
        page: 1,
        per_page: 200,
        categories: {},
        folder_counts: {},
        site_counts: {},
        media_dir_set: true,
        current_folder: 'all',
        current_site: 'all',
      }),
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('variant B · the row is segmented by a real rule', () => {
  it('draws one divider per boundary — `groups − 1`, never one before the first', () => {
    mountToolbar()

    const dividers = [...root().querySelectorAll('.gv-divider')]
    expect(groups()).toHaveLength(8)
    expect(dividers).toHaveLength(groups().length - 1)

    // The first group is flush against the strip's own inset: a leading rule would
    // be a border for the row, not a separator between two of its parts.
    const first = groups()[0]!
    expect(first.previousElementSibling).toBeNull()

    // Every other group is preceded by one, and it is DECORATION: hidden from the
    // accessibility tree, no text, no role — a rule announces nothing.
    for (const group of groups().slice(1)) {
      const before = group.previousElementSibling
      expect(before?.classList.contains('gv-divider')).toBe(true)
      expect(before?.getAttribute('aria-hidden')).toBe('true')
      expect(before?.textContent?.trim()).toBe('')
      expect(before?.hasAttribute('role')).toBe(false)
    }
  })

  it('leaves the group seam and the ORDER alone, so the other suites still read it', () => {
    mountToolbar()

    // `GallerySortMenu` and `GalleryTaggedFilter` pin this list. B adds chrome
    // INSIDE the groups and between them, never a group and never a new order.
    //
    // 2026-11-14: the list itself was REORDERED by the owner — «Densité, Per page,
    // Sort, Grid я бы в самый конец убрал… поставил Folder по центру» — so the
    // four content filters lead and the four view controls follow. The claim this
    // test makes is unchanged (`groups − 1` rules, one per boundary, in one order
    // three suites agree on); the order is what moved, deliberately, and it is
    // pinned here rather than left to whichever suite happened to run first.
    expect(groups().map((g) => g.getAttribute('data-group'))).toEqual([
      'folder', 'kind', 'site', 'tagged', 'sort', 'grid', 'density', 'per-page',
    ])
  })
})

describe('variant B · the axis is written on the group\'s first control', () => {
  it('captions each FLAT group with its own accessible name, and hides the span', () => {
    mountToolbar()

    // The flat groups only. `folder` / `site` / `sort` / `per-page` are DISCLOSURES
    // since 2026-11-14: their axis lives INSIDE the trigger that carries the value
    // (`FOLDER All`), so there is no caption in front of them to assert — see the
    // next test, which is the same rule applied to a different shape rather than an
    // exception to it.
    const captioned = ['kind', 'grid', 'density']
    for (const key of captioned) {
      const group = groupOf(key)
      const axis = group.querySelector('.gv-axis')
      expect(axis, `${key} must carry its axis inline`).not.toBeNull()
      expect(axis!.textContent?.trim(), `${key} caption`).toBe(group.getAttribute('aria-label'))
      expect(axis!.getAttribute('aria-hidden')).toBe('true')
      // …and it is not a control: the caption sits before the buttons, never in one,
      // so a pill's `textContent` stays the bare value.
      expect(axis!.closest('button')).toBeNull()
    }
  })

  it('the four DISCLOSURES print the axis inside the trigger, before the value', () => {
    mountToolbar()

    const expected: readonly [string, string, string][] = [
      // key, axis as written, current value
      ['folder', 'Folder', 'All'],
      ['site', 'Site', 'All'],
      ['sort', 'Sort', 'Name'],
      ['per-page', 'Page', '30'],
    ]
    for (const [key, axis, value] of expected) {
      const trigger = groupOf(key).querySelector('.gv-trigger') as HTMLElement | null
      expect(trigger, `${key} must have a trigger`).not.toBeNull()
      // The axis is the SAME 11px caption a flat group wears — one typographic
      // voice for every axis in the row — and it is inside the control, so a
      // collapsed group still says what it is AND what it is set to.
      expect(trigger!.querySelector('.gv-axis')?.textContent?.trim()).toBe(axis)
      expect(trigger!.querySelector('.gv-trigger__value')?.textContent?.trim()).toBe(value)
      // The announced name is the same sentence with a separator, and the visible
      // label is a substring of it (WCAG 2.5.3).
      expect(trigger!.getAttribute('aria-label')).toBe(`${axis === 'Page' ? 'Items per page' : axis}: ${value}`)
      // No caption OUTSIDE the trigger: the word would be printed twice in 78px.
      expect(groupOf(key).querySelector(':scope > .gv-axis')).toBeNull()
    }
  })

  it('`tagged` has NO caption: its single control is labelled with the axis itself', () => {
    mountToolbar()

    const tagged = groupOf('tagged')
    expect(tagged.querySelector('.gv-axis')).toBeNull()
    expect(tagged.querySelector('button')?.textContent?.trim()).toBe('Tagged')
  })

  it('names the axis in the FIRST control\'s accessible name, and only there', () => {
    mountToolbar()

    // A FLAT group, because that is where `optionAxis` applies: a disclosure's pills
    // live inside a named group behind a trigger that already says the axis.
    const kind = groupOf('kind')
    const buttons = [...kind.querySelectorAll('button')]
    expect(buttons[0]!.getAttribute('aria-label')).toBe('Type: All')
    // The rest are values on an axis that has just been announced; repeating
    // `Type:` on all three would be a sentence read three times, and it would put
    // the axis name where it duplicates the visible caption.
    for (const button of buttons.slice(1)) expect(button.hasAttribute('aria-label')).toBe(false)
    // WCAG 2.5.3 — the visible label is inside the accessible name, so a voice
    // user saying "All" still matches the control.
    expect(buttons[0]!.getAttribute('aria-label')).toContain(buttons[0]!.textContent!.trim())
  })

  it('a single-option group carries no axis name — one label cannot be ambiguous', () => {
    mountToolbar()

    const tagged = groupOf('tagged').querySelector('button')!
    expect(tagged.hasAttribute('aria-label')).toBe(false)
  })
})

describe('a MULTI-SELECT trigger NAMES every pick', () => {
  it('folder: two picks are comma-joined, never counted', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    store.$patch({ folder: 'gallery,downloads' })
    await view.vm.$nextTick()

    // The owner's screenshot read `FOLDER Gallery +1` and his correction was
    // «тут должно быть не +1, а ещё 1 выбор, который был сделан». A counter answers
    // "how many others"; the names answer "which".
    const value = groupOf('folder').querySelector('.gv-trigger__value') as HTMLElement | null
    expect(value?.textContent?.trim()).toBe('Gallery, Downloads')
    expect(value?.textContent).not.toContain('+')
  })

  it('site: same rule, and the order is the store\'s', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    store.$patch({ site: 'rule34,danbooru' })
    await view.vm.$nextTick()

    expect(groupOf('site').querySelector('.gv-trigger__value')?.textContent?.trim()).toBe(
      'rule34, danbooru',
    )
    expect(groupOf('site').querySelector('.gv-trigger')?.getAttribute('aria-label')).toBe(
      'Site: rule34, danbooru',
    )
  })

  it('the full list is on `aria-label` and `title`, whatever the span clips', async () => {
    const view = mountToolbar()
    const store = useGalleryStore()

    store.$patch({ folder: 'gallery,downloads,comics' })
    await view.vm.$nextTick()

    const trigger = groupOf('folder').querySelector('.gv-trigger') as HTMLElement
    // Three names may not fit the trigger's budget, so the SPAN truncates — but the
    // string it truncates is the assembled one, and the announced name and the hover
    // title are built from it BEFORE any CSS: what the eye loses to an ellipsis, a
    // screen reader and a hover still get in full.
    expect(trigger.getAttribute('aria-label')).toBe('Folder: Gallery, Downloads, Comics')
    expect(trigger.getAttribute('title')).toBe('Gallery, Downloads, Comics')
    expect(trigger.getAttribute('aria-label')).toContain(
      trigger.querySelector('.gv-trigger__value')!.textContent!.trim(),
    )
  })

  it('truncates the END of the list with an ellipsis, and only when it must', () => {
    const value = cssBlock(readToolbarCss(), '.gv-trigger__value')

    // `text-overflow: ellipsis` shortens the LAST name and leaves the earlier ones
    // whole, which is the one shape the owner allowed.
    expect(declaration(value, 'text-overflow')).toBe('ellipsis')
    expect(declaration(value, 'overflow')).toBe('hidden')
    expect(declaration(value, 'white-space')).toBe('nowrap')
    // The budget is in `ch`, so it follows the row's type instead of the viewport.
    expect(declaration(value, 'max-width')).toBe('16ch')
    // Without `min-width: 0` the span is a flex item that refuses to shrink and the
    // cap would never bind.
    expect(declaration(value, 'min-width')).toBe('0')
  })
})
