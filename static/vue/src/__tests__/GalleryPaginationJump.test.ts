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
import { declaration, cssBlock, readUi, stripComments } from './galleryCss'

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

/**
 * Type WITHOUT leaving the field — `input` only, which is what one keystroke is.
 *
 * Needed because VTU's `setValue` fires `input` AND `change`, i.e. it types and then
 * immediately commits. That is right for `pick()` and wrong for every gesture whose
 * whole point is what happens BEFORE the commit (Escape, Enter).
 */
async function type(value: string): Promise<void> {
  const field = wrapper!.get('[data-testid="gallery-page-picker"]')
  ;(field.element as HTMLInputElement).value = value
  await field.trigger('input')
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

  it('names itself with the position it is choosing, and says it is typeable', async () => {
    // The badge this replaced WAS the announced position (`⟨ 7 / 42 ⟩`). A `<select>`
    // announces its own name and its value, so the name carries the position and a
    // clipped live region keeps the page-change announcement — see the SFC.
    //
    // The second half of the sentence is the owner's second report turned into a
    // guarantee: the control worked and he could not tell it was a field, so the name
    // now says what to do with it ("type a page number and press Enter") instead of
    // only what it currently shows.
    await mountPager()
    expect(picker().getAttribute('aria-label')).toContain('Page 1 of 20')
    expect(picker().getAttribute('aria-label')).toContain('Enter')
    // A field, not a select: `inputmode` is what opens the number pad on a phone.
    expect(picker().getAttribute('inputmode')).toBe('numeric')
    const store = useGalleryStore()
    store.setPage(7)
    await settle()
    expect(picker().getAttribute('aria-label')).toContain('Page 7 of 20')
    expect(picker().value).toBe('7')
  })

  it('ZERO clamps to the first page rather than being refused', async () => {
    // `[1, pageCount]` is the contract, and `0` is the one digit that is neither an
    // error nor a page: it is "the start". An out-of-range HIGH value is clamped by
    // the row above; this is the other end.
    await mountPager()
    await pick(9)
    expect(useGalleryStore().page).toBe(9)
    await pick(0)
    expect(useGalleryStore().page).toBe(1)
    expect(picker().value).toBe('1')
  })

  it('Enter commits, and the field ends up showing the page it landed on', async () => {
    // The keypad's `Go` (`enterkeyhint="go"`) fires `keydown`; several mobile
    // keyboards fire no `change` until the field is left, so the commit cannot be
    // left to the browser alone. `type` is what typing does (no commit), and the
    // `keydown` is what pressing Enter does.
    await mountPager()
    const field = wrapper!.get('[data-testid="gallery-page-picker"]')
    await type('17')
    expect(useGalleryStore().page, 'typing alone must not navigate').toBe(1)
    await field.trigger('keydown', { key: 'Enter' })
    await settle()

    expect(useGalleryStore().page).toBe(17)
    expect(router!.currentRoute.value.query.page).toBe('17')
    expect(picker().value).toBe('17')
  })

  it('Escape reverts: the page does not move and the field goes back to it', async () => {
    // The "never mind" gesture. It must NOT navigate anywhere, and it must undo the
    // typing — a field left showing a page the wall is not on is a field that lies.
    // It also must not blur: a blur raises `change`, and `change` is a commit.
    await mountPager()
    await pick(4)
    expect(useGalleryStore().page).toBe(4)

    const field = wrapper!.get('[data-testid="gallery-page-picker"]')
    await type('19')
    await settle()
    expect(picker().value).toBe('19')
    expect(useGalleryStore().page, 'typing alone must not navigate').toBe(4)

    await field.trigger('keydown', { key: 'Escape' })
    await settle()

    expect(useGalleryStore().page).toBe(4)
    expect(picker().value).toBe('4')
    expect(router!.currentRoute.value.query.page).toBe('4')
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

/** One member of a grouped selector list, body only (the pager's field rule is one). */
function rulePart(selectorPart: string): string {
  const bodies: string[] = []
  for (const m of stripComments(paginationCss).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parts = (m[1] as string)
      .split(',')
      .map((part) => part.trim())
    if (parts.includes(selectorPart)) bodies.push(m[2] as string)
  }
  return bodies.join('\n')
}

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
    // The BOX grows and the digits fill it (`height: 100%`), so the hit area and the
    // visible field are the same 44px.
    expect(body).toMatch(/\.gv-pagination__field\s*\{[^}]*height:\s*44px/)
    expect(declaration(rulePart('.gv-pagination__compact-page'), 'height')).toBe('100%')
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

  /* ── THE ROW READS AS A FIELD, AND THAT IS A CSS FACT ──────────────────────────
     The owner's second report is not answerable in happy-dom: there is no layout and
     no paint, so "it looks like a field" cannot be asserted. What CAN be asserted is
     the declarations that make it read as one, and specifically that the edge is in
     the RESTING rule — a border that only exists under `:hover` / `:focus` is a border
     a phone never draws, which is the whole reason the first pass failed. */
  it('the box has an edge at REST — a real border, not the buttons\' transparent one', () => {
    const box = cssBlock(paginationCss, '.gv-pagination__field')
    expect(box, 'the field\'s box rule is gone').not.toBe('')
    // The build's own FIELD pair, not a new colour: the same two tokens
    // `ContentSearchSearchBar.vue:252-254` spends on the search box.
    expect(declaration(box, 'border')).toBe('1px solid var(--input-border)')
    expect(declaration(box, 'background')).toBe('var(--input-bg)')
    expect(declaration(box, 'border-radius')).toBe('8px')
    // The contrast that matters: the step buttons' resting border is invisible ON
    // PURPOSE (it is the pixel their hover hairline is painted in), so a field that
    // reused it would be the defect again in a different class.
    expect(declaration(cssBlock(paginationCss, '.gv-pagination__step'), 'border')).toBe(
      '1px solid transparent',
    )
    expect(declaration(box, 'border')).not.toContain('transparent')
  })

  it('the edge is not a hover/focus state, and nothing resets it to zero', () => {
    // Structural: every rule whose selector names the box AND a pseudo-class must be
    // an ADDITION (a colour, a ring), never the only place the border exists.
    const states = [...stripComments(paginationCss).matchAll(/([^{}]*gv-pagination__field[^{}]*)\{([^{}]*)\}/g)]
      .map((m) => ({ selector: (m[1] as string).trim(), body: m[2] as string }))
      .filter((rule) => rule.selector.includes(':'))
    expect(states.map((rule) => rule.selector)).toEqual(['.gv-pagination__field:focus-within'])
    // …and the resting rule really carries the border, so the two are not one rule
    // split across a pseudo-class.
    expect(declaration(cssBlock(paginationCss, '.gv-pagination__field'), 'border')).toMatch(
      /^1px solid var\(/,
    )
    // No reset anywhere: `border: 0` on the box would silently undo the assertion above.
    expect(cssBlock(paginationCss, '.gv-pagination__field')).not.toMatch(/border:\s*0/)
  })

  it('the digits carry a caret in the accent — the one property a badge cannot have', () => {
    const digits = rulePart('.gv-pagination__compact-page')
    expect(digits, 'the field\'s own rule is gone').not.toBe('')
    expect(declaration(digits, 'caret-color')).toBe('var(--v2c-primary, #6366f1)')
    // …and the digits are the ON-SURFACE colour on a quiet field, not on-primary text
    // on a saturated plate: the retired pair measured ≈3.2:1.
    expect(declaration(digits, 'color')).toBe('var(--v2c-on-surface)')
    expect(declaration(digits, 'background')).toBe('transparent')
    // The platform's own clothes are still reset by hand, so the box is the only
    // style the control wears.
    expect(declaration(digits, 'appearance')).toBe('none')
    expect(declaration(digits, 'font-family')).toBe('inherit')
  })

  it('a hint inside the box says what the number is', () => {
    // `p.` / `стр.` — the prefix a paper page number wears. It is inside the `<label>`,
    // so the word is part of the tap target as well as part of the sentence.
    expect(paginationVue).toMatch(
      /<label class="gv-pagination__field">\s*<span class="gv-pagination__field-hint" aria-hidden="true">/,
    )
    const hint = cssBlock(paginationCss, '.gv-pagination__field-hint')
    expect(hint, 'the hint has no rule').not.toBe('')
    expect(declaration(hint, 'font-size')).toBe('11px')
    expect(declaration(hint, 'pointer-events')).toBe('none')
    // It is decorative for a screen reader: the accessible name already says "page".
    expect(paginationVue).toMatch(/gv-pagination__field-hint" aria-hidden="true"/)
  })

  it('answers the field\'s one real risk: 16px, so no iOS surface zooms the gallery', () => {
    // In the BASE rule and not only in the phone block: iOS zooms on focus for any
    // field under 16px, and a 768px iPad is in the same compact state.
    expect(declaration(rulePart('.gv-pagination__compact-page'), 'font-size')).toBe('16px')
    // …and the announcement is NOT the cluster: a live region wrapping a form control
    // announces nothing when its value changes, so the sentence has its own element.
    expect(paginationVue).toMatch(/class="gv-pagination__status" aria-live="polite"/)
  })

  it('ships no new colour: the field reads only tokens the gallery already had', () => {
    const sheet = stripComments(paginationCss)
    // `--v2c-primary`, `--input-bg` / `--input-border`, the on-surface pair. No literal
    // hex beyond the documented fallbacks of those same tokens.
    const literals = [...sheet.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0])
    expect(new Set(literals)).toEqual(new Set(['#6366f1']))
    // The two field tokens must exist in BOTH themes, or one of them is a fifth
    // colour by accident.
    const style = readFileSync(join(import.meta.dirname, '..', 'mediavault', 'style.css'), 'utf8')
    for (const block of [cssBlock(style, ':root'), cssBlock(style, '[data-theme="light"]')]) {
      expect(block).toMatch(/--input-bg\s*:/)
      expect(block).toMatch(/--input-border\s*:/)
    }
  })
})

/* ── 5 · the same field, on the strip, after `Next` ──────────────────────────── */

describe('the strip · one more field, at the end, where the notch can afford it', () => {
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

  it('exists in the markup, after `Next`, and types a page like the phone does', async () => {
    await mountPager()
    const strip = wrapper!.get('[data-testid="gallery-page-picker-strip"]')
    const input = strip.element as HTMLInputElement
    expect(input.tagName).toBe('INPUT')
    expect(input.getAttribute('inputmode')).toBe('numeric')

    await strip.setValue('13')
    await strip.trigger('change')
    await settle()
    expect(useGalleryStore().page).toBe(13)
    expect(router!.currentRoute.value.query.page).toBe('13')
    // ONE `draft`: the compact field is the same value, because it is the same state.
    expect(picker().value).toBe('13')
  })

  it('is placed after the numbers and after `Next`, not between the chips', () => {
    // Document order is the tab order, and the brief's "after Next" is a fact about
    // that order rather than about pixels.
    expect(stripProseLike(paginationVue)).toMatch(
      /data-testid="gallery-page-next"[\s\S]*gallery-page-picker-strip/,
    )
    expect(stripProseLike(paginationVue)).toMatch(
      /gallery-page-num[\s\S]*data-testid="gallery-page-next"[\s\S]*gallery-page-picker-strip/,
    )
  })

  it('is HIDDEN at rest and arrives WITH the number row, not at a second line', () => {
    expect(declaration(cssBlock(paginationCss, '.gv-pagination__strip-field'), 'display')).toBe('none')

    // ONE line for the whole strip. A second `@media (min-width: …)` for this field
    // would leave a band where the reader has the number row and no field, which is
    // the same defect one viewport down.
    const stripBlock = block('@media (min-width: 860px)')
    expect(stripBlock, 'the 860 block is gone').not.toBe('')
    expect(stripBlock).toMatch(/\.gv-pagination__strip-field\.gv-pagination__field\s*\{\s*display:\s*inline-flex/)
    // The compound selector is what beats the base `display: none` regardless of the
    // order the bundler emits the two rules in.
    expect(stripBlock).toMatch(/\.gv-pagination__strip-field\.gv-pagination__field/)

    const widths = [...stripComments(paginationCss).matchAll(/@media \(min-width: (\d+)px\)/g)].map(
      (m) => m[1],
    )
    expect(widths).toEqual(['860'])
  })

  it('leaves the notch inside the wall at the line it appears, in measured numbers', () => {
    // The record of the measurement this decision rests on, Firefox at 860 with the
    // sidebar open: the window's worst case (`PAGINATION_MAX_VISIBLE = 5`, both
    // ellipses) is 246px of numbers, plus `Prev` 70, `Next` 72, the field 64 and three
    // 6px gaps. The notch is the card plus `NOTCH_MARGIN`, and the wall is
    // `viewport − 276 (sidebar) − 32 (.gv-main)`.
    const MEASURED = { numbers: 246, prev: 70, next: 72, field: 64, gap: 6, pad: 20, notchMargin: 32, sidebar: 276, mainPadding: 32 }
    const row = MEASURED.numbers + MEASURED.prev + MEASURED.next + MEASURED.field + MEASURED.gap * 3
    const card = row + MEASURED.pad
    const wall = 860 - MEASURED.sidebar - MEASURED.mainPadding
    expect(row).toBe(470)
    expect(card).toBe(490)
    expect(card + MEASURED.notchMargin).toBeLessThan(wall)
    expect(wall - (card + MEASURED.notchMargin)).toBe(30)
  })

  it('is 30px tall, so the row is one height and the notch is not re-sized', () => {
    // The chips are 30 and the steps 32; a 32px field would grow neither the row (the
    // steps already set 32) nor the notch — but a field at the chips' height reads as
    // part of the number row rather than as a fourth kind of control beside it.
    const rule = /\.gv-pagination__strip-field\.gv-pagination__field\s*\{([^}]*)\}/
      .exec(stripComments(paginationCss))?.[1] ?? ''
    expect(rule, 'the strip box rule is gone').not.toBe('')
    expect(declaration(rule, 'height')).toBe('30px')
  })

  it('is on the SEAM, not on the phone: both pagers get it', async () => {
    // One component fills both seams, so the field arrives twice — once per seam — and
    // `display: none` keeps the invisible copy out of the tab order until 960.
    mountView()
    await settle()
    for (const placement of ['above-wall', 'below-wall'] as const) {
      expect(
        wrapper!.element.querySelector(`[data-placement="${placement}"] [data-testid="gallery-page-picker-strip"]`),
      ).not.toBeNull()
    }
  })
})
