/**
 * The pager's JUMP controls — a bigger step and a specific page — and the pager ABOVE
 * the wall on a phone.
 *
 * ── WHAT THE OWNER ASKED FOR, IN THEIR OWN WORDS (2026-11-29) ───────────────────
 * A screenshot of the phone pager, which read `‹ 2 / 46 ›`:
 *
 *   «Тут можно побольше шагов сделать и место под КОНКРЕТНЫЙ ВЫБОР СТРАНИЦЫ; сверху
 *    страницы (в самом начале) тоже нету пагинации, а это удобно очень.»
 *
 * Three claims follow, and this file is their proof:
 *
 *   1. the double chevrons move `PAGE_STEP` pages in one press, and CLAMP at the ends
 *      rather than running past them;
 *   2. the picker is a real page choice — it moves the store AND the address, and the
 *      change is a history entry a reader can step back from;
 *   3. below 600px there IS a pager above the wall, it is the same component off the
 *      same store, and it sits in `.gv-main` rather than in the chrome (which is not
 *      mounted at that width).
 *
 * ── WHY THE ADDRESS IS ASSERTED HERE AND NOT ONLY THE STORE ────────────────────
 * `use-gallery-page-url.ts` is the contract, and it is shared by every instance of
 * this component. A jump that moved only the store would leave page 17 unaddressable
 * — the exact defect `GalleryPageUrl.test.ts` was written for, one control later. So
 * these rows drive a REAL router and assert `?page=`, not just `store.page`.
 *
 * ── WHAT happy-dom CANNOT ANSWER ───────────────────────────────────────────────
 * No layout engine: nothing here is a claim about how the row looks, whether it
 * overflows 390px or where the picker sits. Those were measured in Firefox — the
 * viewport is quoted wherever a visual claim is made (`GalleryPagination.css`'s
 * `(max-width: 599.98px)` block records the 390px arithmetic). The CSS rows below
 * therefore read the AUTHORED SHEET, because `vitest.config.ts` does not enable
 * `css: true` and every `getComputedStyle` answer would be `''`.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

import GalleryPagination from '../mediavault/views/gallery/ui/GalleryPagination.vue'
import GalleryView from '../mediavault/views/gallery/ui/GalleryView.vue'
import { useGalleryStore } from '../mediavault/stores/useGallery'
import { declaration, readUi, stripComments } from './galleryCss'

const paginationCss = readUi('GalleryPagination.css')
const paginationVue = readUi('GalleryPagination.vue')
const galleryViewVue = readUi('GalleryView.vue')

/** 600 rows at 30 a page = 20 pages: enough for a 10-page step in both directions and
 *  for the clamps, and small enough that twelve mounts stay inside the suite's budget
 *  when the whole gallery suite runs in parallel. */
const TOTAL = 600
const PER_PAGE = 30
const PAGES = TOTAL / PER_PAGE

/** The step the double chevrons take. Asserted as a fact, never as "some number". */
const PAGE_STEP = 10

function makeRows(count = TOTAL) {
  return Array.from({ length: count }, (_, i) => ({
    path: `row-${i}.jpg`,
    name: `row-${String(i).padStart(4, '0')}.jpg`,
    tags: 'landscape',
    type: 'image' as const,
    width: 1000,
    height: 1500,
    mtime: 1_700_000_000 + i,
    source_site: null,
    fetched: true,
  }))
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        files: makeRows(),
        total: TOTAL,
        pages: PAGES,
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
  router = null
  restoreMatchMedia()
  vi.unstubAllGlobals()
})

let wrapper: VueWrapper | null = null
let router: Router | null = null

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

function seed(): void {
  useGalleryStore().$patch({ items: makeRows() })
}

/** The pager, mounted on its own against a real router and a seeded store. */
async function mountPager(path = '/gallery'): Promise<void> {
  const pinia = createPinia()
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/gallery', name: 'gallery', component: { template: '<div />' } },
      { path: '/elsewhere', name: 'elsewhere', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  wrapper = mount(GalleryPagination, {
    props: { placement: 'above-wall-phone' },
    global: { plugins: [pinia, router] },
  })
  await settle()
  seed()
  await settle()
}

function picker(): HTMLInputElement {
  return wrapper!.get('[data-testid="gallery-page-picker"]').element as HTMLInputElement
}

/**
 * Type a page and commit it.
 *
 * The commit event is `change` — Enter, or the blur that ends an edit — and NOT
 * `input`: wiring the jump to `input` would navigate on the first digit of `17`, which
 * is two wall rebuilds and two history entries for one intention. So the test sets the
 * field's value, fires `input` (what typing does) and then `change` (what leaving the
 * field does), in that order, because that is the real sequence.
 */
async function pick(page: number | string): Promise<void> {
  const field = wrapper!.get('[data-testid="gallery-page-picker"]')
  await field.setValue(String(page))
  await field.trigger('change')
  await settle()
}

async function press(testid: 'gallery-page-jump-back' | 'gallery-page-jump-forward'): Promise<void> {
  await wrapper!.get(`[data-testid="${testid}"]`).trigger('click')
  await settle()
}

/* ── 1 · a specific page, chosen ───────────────────────────────────────────────── */

describe('the picker · a specific page, and a history entry a reader can step back from', () => {
  it('is ONE node — no option list — and it shows the page it is on', async () => {
    // The shape that was chosen over a `<select>`: see the SFC's `A SPECIFIC PAGE`
    // block for the measured reason (a 42-option select cost happy-dom 6.7s on the
    // first mount). This row is the guard on that decision from the DOM side.
    await mountPager()
    expect(wrapper!.findAll('option')).toHaveLength(0)
    expect(wrapper!.findAll('select')).toHaveLength(0)
    expect(picker().tagName).toBe('INPUT')
    expect(picker().value).toBe('1')
  })

  it('takes DIGITS ONLY, and commits at the end of a collection that has fewer pages', async () => {
    // `onInput` strips everything that is not a digit; a value past the last page is
    // clamped by the store, so the field can never name a page that does not exist.
    await mountPager()
    await pick('1a7')
    expect(useGalleryStore().page).toBe(17)

    await pick(999)
    expect(useGalleryStore().page).toBe(PAGES)
    expect(picker().value).toBe(String(PAGES))
    expect(router!.currentRoute.value.query.page).toBe(String(PAGES))
  })

  it('an empty field is not an error: it returns to the page the wall is on', async () => {
    await mountPager()
    await pick(9)
    expect(useGalleryStore().page).toBe(9)

    await pick('')
    expect(useGalleryStore().page).toBe(9)
    expect(picker().value).toBe('9')
  })

  it('names itself with the position it is choosing', async () => {
    // The badge this replaced WAS the announced position (`⟨ 7 / 42 ⟩`). A `<select>`
    // announces its own name and its value, so the name carries the position and a
    // clipped live region keeps the page-change announcement — see the SFC.
    await mountPager()
    expect(picker().getAttribute('aria-label')).toBe('Page 1 of 20')
    // A field, not a select: `inputmode` is what opens the number pad on a phone.
    expect(picker().getAttribute('inputmode')).toBe('numeric')
    const store = useGalleryStore()
    store.setPage(7)
    await settle()
    expect(picker().getAttribute('aria-label')).toBe('Page 7 of 20')
    expect(picker().value).toBe('7')
  })

  it('a pick moves the store AND writes `?page=17`', async () => {
    await mountPager()
    await pick(17)

    expect(useGalleryStore().page).toBe(17)
    expect(router!.currentRoute.value.query.page).toBe('17')
  })

  it('a pick PUSHES, so one Back returns to the page it was made from', async () => {
    await mountPager()
    await pick(17)
    expect(useGalleryStore().page).toBe(17)

    router!.back()
    await settle()
    expect(useGalleryStore().page, 'one Back = the page before the jump').toBe(1)
    expect(router!.currentRoute.value.query.page).toBeUndefined()
  })

  it('a pick from a page other than the first pushes from THAT page, not from page 1', async () => {
    await mountPager()
    await pick(4)
    await pick(17)
    expect(router!.currentRoute.value.query.page).toBe('17')

    router!.back()
    await settle()
    expect(useGalleryStore().page).toBe(4)
    expect(router!.currentRoute.value.query.page).toBe('4')
  })
})

/* ── 2 · a bigger step ─────────────────────────────────────────────────────────── */

describe('the double chevrons · `PAGE_STEP` pages per press, clamped at both ends', () => {
  it('jumps forward by ten and back by ten', async () => {
    await mountPager()
    await pick(2)
    expect(useGalleryStore().page).toBe(2)

    await press('gallery-page-jump-forward')
    expect(useGalleryStore().page).toBe(2 + PAGE_STEP)
    expect(router!.currentRoute.value.query.page).toBe('12')

    await press('gallery-page-jump-back')
    expect(useGalleryStore().page).toBe(2)
    expect(router!.currentRoute.value.query.page).toBe('2')
  })

  it('CLAMPS: a jump back from page 3 lands on 1, and a jump forward from 16 on 20', async () => {
    // `store.setPage` is the clamp, and `commitPage` re-reads the page AFTER it, so
    // the address cannot be left naming a page the collection does not have.
    await mountPager()
    await pick(3)
    await press('gallery-page-jump-back')
    expect(useGalleryStore().page).toBe(1)
    expect(router!.currentRoute.value.query.page).toBeUndefined()

    await pick(PAGES - 4) // 16
    await press('gallery-page-jump-forward')
    expect(useGalleryStore().page).toBe(PAGES)
    expect(router!.currentRoute.value.query.page).toBe(String(PAGES))
  })

  it('is disabled at the ends, by the same predicate `Prev`/`Next` use', async () => {
    await mountPager()
    const store = useGalleryStore()
    store.setPage(1)
    await settle()
    expect(wrapper!.get('[data-testid="gallery-page-jump-back"]').attributes('disabled')).toBeDefined()
    expect(wrapper!.get('[data-testid="gallery-page-jump-forward"]').attributes('disabled')).toBeUndefined()

    store.setPage(PAGES)
    await settle()
    expect(wrapper!.get('[data-testid="gallery-page-jump-forward"]').attributes('disabled')).toBeDefined()
    expect(wrapper!.get('[data-testid="gallery-page-jump-back"]').attributes('disabled')).toBeUndefined()
  })

  it('names the step it actually takes, in both directions', async () => {
    // The label interpolates `PAGE_STEP`, so the promise and the click cannot drift.
    await mountPager()
    expect(wrapper!.get('[data-testid="gallery-page-jump-back"]').attributes('aria-label')).toContain(
      String(PAGE_STEP),
    )
    expect(wrapper!.get('[data-testid="gallery-page-jump-forward"]').attributes('aria-label')).toContain(
      String(PAGE_STEP),
    )
  })
})

/* ── 3 · the pager above the wall, at BOTH breakpoints ────────────────────────── */

let originalMatchMedia: typeof window.matchMedia | null = null

/**
 * Drive the phone breakpoint. `useGalleryMobileView` reads
 * `(max-width: 599.98px)` through `useMediaQuery` in `onMounted`, so the stub has to
 * be in place before the mount and has to answer THAT query. `window.innerWidth` is
 * banned project-wide and is not written here.
 */
function phoneMatchMedia(): void {
  originalMatchMedia = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 599.98px)',
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

function restoreMatchMedia(): void {
  if (originalMatchMedia !== null) {
    window.matchMedia = originalMatchMedia
    originalMatchMedia = null
  }
}

function mountView(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  seed()
  wrapper = mount(GalleryView, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      // A stub that KEEPS the seam: `true` would render
      // `<gallery-grid-stub>` and take `data-slot="wall"` with it, which is the one
      // element this file asks about by name.
      stubs: { GalleryGrid: { template: '<div data-slot="wall"></div>' } },
    },
  })
  return wrapper
}

describe('the wall has a pager at the TOP, on both form factors', () => {
  it('a phone gets a standalone bar ABOVE the wall, in flow, with no chrome', async () => {
    phoneMatchMedia()
    mountView()
    await settle()

    const root = wrapper!.element as Element
    // The chrome is not mounted below 600px, so this is the ONLY pager above the wall.
    expect(root.querySelector('[data-slot="chrome"]')).toBeNull()
    expect(root.querySelectorAll('[data-slot="mobile-chrome"]')).toHaveLength(1)

    const above = root.querySelector('[data-slot="pagination-above"]')
    expect(above).not.toBeNull()
    expect(above!.getAttribute('data-placement')).toBe('above-wall-phone')

    // …and it really is ABOVE the wall, in document order, which is what "at the very
    // start of the page" means to a screen reader and to the tab order.
    const slots = [...root.querySelectorAll('[data-slot]')].map((el) => el.getAttribute('data-slot'))
    expect(slots.indexOf('pagination-above')).toBeGreaterThanOrEqual(0)
    expect(slots.indexOf('pagination-above')).toBeLessThan(slots.indexOf('wall'))

    // Not sticky, not fixed: the chrome's auto-hide behaviour stays the bar's alone.
    // `GalleryChrome.css` is the only sheet with a `position: sticky` pager wrapper,
    // and this seam is not inside it.
    expect(above!.closest('[data-slot="mobile-chrome"]')).toBeNull()
  })

  it('a desktop keeps its OWN top seam, inside the chrome, and gets no phone bar', async () => {
    // The negation is exact: the phone bar is `v-if="phone"` and the chrome is
    // `v-if="!phone"`, so exactly one of the two above-wall instances can exist.
    mountView()
    await settle()

    const root = wrapper!.element as Element
    const above = [...root.querySelectorAll('[data-slot="pagination-above"]')]
    expect(above).toHaveLength(1)
    expect(above[0]!.getAttribute('data-placement')).toBe('above-wall')
    expect(above[0]!.closest('[data-slot="chrome"]')).not.toBeNull()
    expect(root.querySelector('[data-placement="above-wall-phone"]')).toBeNull()
  })

  it('the PHONE bar publishes the desktop seam name, so one probe answers both', () => {
    // The source, because the mapping is the contract: `data-slot` is derived from
    // `placement`, and a phone that published `pagination-above-phone` would be a
    // second seam name for the same question.
    expect(stripProseLike(paginationVue)).toMatch(
      /props\.placement === 'below-wall' \? 'pagination-below' : 'pagination-above'/,
    )
    expect(galleryViewVue).toMatch(/<GalleryPagination v-if="phone" placement="above-wall-phone" \/>/)
  })
})

/** Comments out of the SFC, so a source assertion is about code and not prose. */
function stripProseLike(sfc: string): string {
  return sfc
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

/* ── 4 · the sheet facts the phone bar rests on ───────────────────────────────── */

describe('the compact row · its budget is written down, and desktop is untouched', () => {
  /** The body of an `@media` block, braces balanced. */
  function block(prelude: string): string {
    const clean = stripComments(paginationCss)
    const start = clean.indexOf(prelude)
    if (start < 0) return ''
    const open = clean.indexOf('{', start)
    let depth = 0
    for (let i = open; i < clean.length; i += 1) {
      if (clean[i] === '{') depth += 1
      else if (clean[i] === '}' && --depth === 0) return clean.slice(open + 1, i)
    }
    return ''
  }

  it('the phone block gives the whole row 44px targets', () => {
    // WCAG 2.5.5 on touch, and it is in the `(max-width: 599.98px)` block — the same
    // literal `GallerySidebar.css` switches its drawer on, i.e. the width where a
    // finger is the only pointer. The desktop strip's 32px is untouched, which is
    // what keeps the notch's measured 38px card valid above 600px.
    const body = block('@media (max-width: 599.98px)')
    expect(body, 'the phone block is gone').not.toBe('')
    expect(declaration(body, 'min-height')).toBe('44px')
    expect(body).toMatch(/\.gv-pagination__step\s*\{[^}]*min-height:\s*44px/)
    expect(body).toMatch(/\.gv-pagination__compact-page\s*\{[^}]*height:\s*44px/)
  })

  it('the long step is compact-only: hidden with `display`, so it leaves the tab order', () => {
    const expanded = block('@media (min-width: 860px)')
    expect(expanded).toMatch(/\.gv-pagination__jump\s*\{\s*display:\s*none/)
    // The desktop strip's own three facts are unchanged, which is the "do not
    // regress it" half of the brief.
    expect(expanded).toMatch(/\.gv-pagination__numbers\s*\{\s*display:\s*flex/)
    expect(expanded).toMatch(/\.gv-pagination__compact\s*\{\s*display:\s*none/)
    expect(expanded).toMatch(/\.gv-pagination__step-label\s*\{\s*position:\s*static/)
  })

  it('the field is a platform control told not to look like one, wearing the badge', () => {
    // `appearance: none` and the border/padding reset are load-bearing: a UA-styled
    // input beside three hand-styled buttons is the fourth control style this file
    // has been fighting since the surface work. The fill and the 8px are the badge's
    // own — the same rule the active-marker suite pins as one of the two
    // full-strength fills.
    const pickerRule = /\.gv-pagination__compact-page\s*\{([^}]*)\}/.exec(stripComments(paginationCss))?.[1] ?? ''
    expect(pickerRule, 'the field rule is gone').not.toBe('')
    expect(declaration(pickerRule, 'appearance')).toBe('none')
    expect(declaration(pickerRule, 'border-radius')).toBe('8px')
    expect(declaration(pickerRule, 'background')).toBe('var(--v2c-primary, #6366f1)')
    expect(declaration(pickerRule, 'font-family')).toBe('inherit')
  })

  it('answers the field\'s one real risk: 16px, so no iOS surface zooms the gallery', () => {
    // In the BASE rule and not only in the phone block: iOS zooms on focus for any
    // field under 16px, and a 768px iPad is in the same compact state.
    const body = /\.gv-pagination__compact-page\s*\{([^}]*)\}/.exec(stripComments(paginationCss))?.[1] ?? ''
    expect(declaration(body, 'font-size')).toBe('16px')
    // …and the announcement is NOT the cluster: a live region wrapping a form control
    // announces nothing when its value changes, so the sentence has its own element.
    expect(paginationVue).toMatch(/class="gv-pagination__status" aria-live="polite"/)
  })

  it('ships no new colour: the picker reads only tokens the gallery already had', () => {
    const sheet = stripComments(paginationCss)
    // `--v2c-primary` and the container pair. No literal hex beyond the documented
    // fallbacks of those same tokens.
    const literals = [...sheet.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0])
    expect(new Set(literals)).toEqual(new Set(['#6366f1']))
  })
})
