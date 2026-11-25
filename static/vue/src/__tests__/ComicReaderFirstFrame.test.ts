import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ComicViewer from '../shared/viewer/ComicViewer.vue'
import { holdForFirstPage } from '../shared/viewer/holdFirstPage'
import i18n from '../i18n'
import type { ComicPage } from '../shared/viewer/types'

/* ═══════════════════════════════════════════════════════════════
 * THE READER'S FIRST FRAME (2026-11-25)
 *
 * The defect the owner reported — «на секунду он наполовину сломанный» — was
 * measured in Firefox at 1440x900 against the live server, and it had two halves:
 *
 *   1. `ComicViewer`'s root was `position: fixed; inset: 0`, so it escaped every
 *      container it was mounted in. Inside the modal it resolved against the
 *      panel's ENTER TRANSFORM (894x47 at t=168ms) and then snapped to the
 *      viewport at t=684ms (page 716,494 -> 449,68; toolbar y 416 -> 842), and it
 *      covered the modal header and the reader route's back bar.
 *   2. Neither entry point waited for the first page, so that first frame was an
 *      empty plate: `<img>` paints 0x0 until it decodes.
 *
 * These assertions are the reservation. They fail if the viewport box comes back
 * (fixed root / 100vh plate), if the decode hold is removed from either entry
 * point, or if the bar is ever put back underneath the viewer.
 * ═══════════════════════════════════════════════════════════════ */

const VIEWER_PATH = join(process.cwd(), 'src/shared/viewer/ComicViewer.vue')
const VIEWER_SRC = readFileSync(VIEWER_PATH, 'utf8')
const READER_PATH = join(process.cwd(), 'src/mediavault/views/ComicReaderView.vue')
const READER_SRC = readFileSync(READER_PATH, 'utf8')
const MODAL_PATH = join(process.cwd(), 'src/mediavault/components/ComicViewerModal.vue')
const MODAL_SRC = readFileSync(MODAL_PATH, 'utf8')

/** The declarations of one selector in an SFC's stylesheet. */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

const pages: ComicPage[] = [
  { id: 1, file_path: '/test/01.png', page_number: 1 },
  { id: 2, file_path: '/test/02.png', page_number: 2 },
]

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('the reader fills its container, never the viewport', () => {
  it('.cv-root fills a caller-provided box and is NOT a fixed overlay', () => {
    const root = cssBlock(VIEWER_SRC, '.cv-root')
    expect(root).toMatch(/position:\s*absolute/)
    expect(root).toMatch(/inset:\s*0/)
    expect(root).not.toMatch(/position:\s*fixed/)
  })

  it('both mediavault surfaces provide the positioned box it fills', () => {
    // Without a positioned ancestor the box falls to the modal's fixed backdrop —
    // i.e. the whole viewport — which is the defect. These are the two seams.
    expect(MODAL_SRC).toMatch(/\.cmv-body\s*\{[^}]*position:\s*relative/)
    expect(READER_SRC).toMatch(/\.cr-stage\s*\{[^}]*position:\s*relative/)
    expect(READER_SRC).toMatch(/<div class="cr-stage">[\s\S]*?<ComicViewer/)
  })

  it('.cv-lightbox is the stage plate and carries no viewport units', () => {
    const plate = cssBlock(VIEWER_SRC, '.cv-lightbox')
    expect(plate).toMatch(/position:\s*absolute/)
    expect(plate).toMatch(/inset:\s*0/)
    // The defect in one expression: a plate sized by the viewport is 1440x900
    // inside an 894x47 panel.
    expect(plate).not.toMatch(/100vh/)
    expect(plate).not.toMatch(/100vw/)
  })

  it('renders the plate and the toolbar before the page has decoded', async () => {
    const wrapper = mount(ComicViewer, { props: { pages }, global: { plugins: [i18n] } })
    await nextTick()

    const img = wrapper.find('.cv-page-img')
    expect(img.exists()).toBe(true)
    // No `load` was fired, so the bitmap does not exist…
    expect((img.element as HTMLImageElement).naturalWidth).toBe(0)
    // …and the surface the reader reserved for it is already there, so the first
    // painted frame is a plate, not a reflow.
    expect(wrapper.find('.cv-lightbox').exists()).toBe(true)
    expect(wrapper.find('.cv-toolbar').exists()).toBe(true)
    expect(wrapper.find('.cv-stage').exists()).toBe(true)

    wrapper.unmount()
  })
})

describe('the first page is held until it can be painted', () => {
  it('the reader route holds BEFORE it flips to ready', () => {
    const hold = READER_SRC.indexOf('await holdForFirstPage(')
    const ready = READER_SRC.indexOf(`state.value = 'ready'`)
    expect(hold, 'holdForFirstPage must be awaited').toBeGreaterThan(-1)
    expect(ready, `state.value = 'ready' must exist`).toBeGreaterThan(-1)
    expect(hold, 'the hold must come BEFORE ready').toBeLessThan(ready)
  })

  it('the reader modal holds BEFORE it flips to ready', () => {
    const hold = MODAL_SRC.indexOf('await holdForFirstPage(')
    const ready = MODAL_SRC.indexOf(`state.value = 'ready'`)
    expect(hold, 'holdForFirstPage must be awaited').toBeGreaterThan(-1)
    expect(ready, `state.value = 'ready' must exist`).toBeGreaterThan(-1)
    expect(hold, 'the hold must come BEFORE ready').toBeLessThan(ready)
  })

  it('holdForFirstPage() settles for a real path, for a missing one, and for a broken one', async () => {
    await expect(holdForFirstPage(undefined, 50)).resolves.toBeUndefined()
    await expect(holdForFirstPage('/test/01.png', 50)).resolves.toBeUndefined()

    // A broken image must not trap the reader: `error` resolves it.
    const spy = vi.spyOn(window.HTMLImageElement.prototype, 'decode')
    spy.mockRejectedValue(new Error('decode failed'))
    await expect(holdForFirstPage('/test/broken.png', 50)).resolves.toBeUndefined()
  })
})

describe('the reader bar is a sibling of the viewer, never under it', () => {
  it('the route keeps .cr-bar before <ComicViewer> in its own column', () => {
    const bar = READER_SRC.indexOf('class="cr-bar"')
    const viewer = READER_SRC.indexOf('<ComicViewer')
    expect(bar).toBeGreaterThan(-1)
    expect(viewer).toBeGreaterThan(bar)
    expect(cssBlock(READER_SRC, '.cr-root')).toMatch(/position:\s*relative/)
  })

  it('the modal styles its panel through :deep() — the scope id is on the overlay', () => {
    // `ModalShell` owns the panel element, so a plain `.cmv-panel` rule compiles to
    // `.cmv-panel[data-v-…]` and matches nothing: measured before the fix, the
    // panel was 859x48 with a transparent background.
    expect(MODAL_SRC).toMatch(/:deep\(\.cmv-panel\)/)
    expect(cssBlock(MODAL_SRC, ':deep(.cmv-panel)')).toMatch(/height:\s*min\(92vh, 920px\)/)
  })
})
