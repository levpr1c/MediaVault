import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ComicViewer from '../shared/viewer/ComicViewer.vue'
import i18n from '../i18n'
import type { ComicPage } from '../shared/viewer/types'

/**
 * Deepwork pass 3, lane R — the spread as ONE object, and toolbar parity with the
 * lightbox.
 *
 * These are BEHAVIOUR tests where happy-dom can carry them (mount, click, key) and
 * SOURCE-CONTRACT tests where it cannot: happy-dom has no layout engine, so
 * "the pair shares one height and cannot overflow the plate" is asserted as the
 * declarations that make it true, never as geometry. The geometry itself was
 * measured in Firefox against the live server — see the reader's own KB.
 */

const SFC_PATH = join(process.cwd(), 'src/shared/viewer/ComicViewer.vue')
const SRC = readFileSync(SFC_PATH, 'utf8')

/** The declarations of one selector in the SFC's stylesheet. */
function block(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SRC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** The body of a media query. */
/**
 * The body of one `@media` block, by its FULL condition list.
 *
 * The phone gate is `(max-width: 599.98px), (max-height: 599.98px)` — the same
 * question `shared/viewer/immersive.ts` asks in JS, so a phone held in
 * landscape gets the phone rules too. The condition is therefore a LIST, and
 * the helper takes the whole list (the old form could not cross the first `)`).
 */
function media(condition: string): string {
  const m = SRC.match(new RegExp('@media\\s*' + condition + '\\s*\\{([\\s\\S]*?)\\n\\}'))
  return m ? m[1]! : ''
}

const pages5: ComicPage[] = [1, 2, 3, 4, 5].map((n) => ({
  id: n,
  file_path: `/test/0${n}.png`,
  page_number: n,
}))

function mountViewer(pages: ComicPage[] = pages5): VueWrapper {
  return mount(ComicViewer, { props: { pages }, global: { plugins: [i18n] } })
}

async function toSecondSpread(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('.cv-tool-btn[aria-label="Spread mode"]').trigger('click')
  await nextTick()
  await wrapper.find('.cv-nav-next').trigger('click')
  await nextTick()
}

afterEach(() => {
  document.body.style.overflow = ''
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('the spread is one object', () => {
  it('both halves live inside a single .cv-spread-pair row', async () => {
    const wrapper = mountViewer()
    await nextTick()
    await toSecondSpread(wrapper)

    const pair = wrapper.findAll('.cv-spread-pair')
    expect(pair).toHaveLength(1)
    expect(pair[0]!.attributes('data-count')).toBe('2')
    // the pages are the row's children, not the plate's
    expect(pair[0]!.findAll('.cv-spread-img')).toHaveLength(2)
    expect(wrapper.findAll('.cv-spread > .cv-spread-img')).toHaveLength(0)
    wrapper.unmount()
  })

  it('the pair shares one height, a 2px fold, and shrinkable halves — not a per-page 50% cap', () => {
    const pair = block('.cv-spread-pair')
    expect(pair).toMatch(/height:\s*100%/)
    expect(pair).toMatch(/max-width:\s*100%/)
    expect(pair).toMatch(/gap:\s*2px/)
    // ONE shadow for the pair, drawn on the painted edge of each page
    expect(pair).toMatch(/filter:\s*drop-shadow/)

    // The two pages share one rule (`img, video`), so their declarations are read
    // from the combined block.
    const shared = SRC.match(/\.cv-spread-img,\s*\n\.cv-spread-video\s*\{([^}]*)\}/)
    expect(shared, 'the shared page rule must exist').toBeTruthy()
    const page = shared![1]!
    // Width auto + max-height 100%: both dimensions stay free, so the box IS the
    // picture and the shared height comes from proportionate flex shrink, not
    // from a forced height that would letterbox the paint.
    expect(page).toMatch(/height:\s*auto/)
    expect(page).toMatch(/max-height:\s*100%/)
    expect(page).toMatch(/min-width:\s*0/)
    expect(page).toMatch(/flex:\s*0 1 auto/)
    expect(page).toMatch(/object-fit:\s*contain/)
    expect(page).not.toMatch(/(?<!max-)height:\s*100%/)
    // The old rule sized every page as if it were alone on the screen. Its
    // return would put a ragged pair back on the plate. (Only the comments may
    // still name it — the declarations may not.)
    expect(page).not.toMatch(/calc\(50%/)
    const noComments = SRC.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(noComments).not.toMatch(/max-width:\s*calc\(50%/)
  })

  it('the stage does not scroll outside the webtoon column', () => {
    expect(block('.cv-stage')).toMatch(/overflow:\s*hidden/)
    expect(block('.cv-stage')).not.toMatch(/overflow-y:\s*auto/)
    expect(block('.cv-mode-scroll .cv-stage')).toMatch(/overflow-y:\s*auto/)
  })
})

describe('the lens holds the whole spread', () => {
  it('a click on either half opens one unit with both pages inside it', async () => {
    const wrapper = mountViewer()
    await nextTick()
    await toSecondSpread(wrapper)

    await wrapper.findAll('.cv-spread-img')[0]!.trigger('click')
    await nextTick()

    const unit = wrapper.find('.cv-zoom-spread')
    expect(unit.exists()).toBe(true)
    // The class that already carries the drag/scale and that the wheel measures.
    expect(unit.classes()).toContain('cv-zoom-img')
    expect(unit.findAll('.cv-zoom-page')).toHaveLength(2)
    expect(wrapper.find('img.cv-zoom-img').exists()).toBe(false)
    wrapper.unmount()
  })

  it('the transform is written on the unit, so one pan moves both halves', async () => {
    const wrapper = mountViewer()
    await nextTick()
    await toSecondSpread(wrapper)

    await wrapper.findAll('.cv-spread-img')[1]!.trigger('click')
    await nextTick()

    const unit = wrapper.find('.cv-zoom-spread')
    expect(unit.attributes('style')).toContain('translate(0px, 0px) scale(1)')
    // No page inside the unit carries a transform of its own.
    for (const page of unit.findAll('.cv-zoom-page')) {
      expect(page.attributes('style')).toBeUndefined()
    }

    await wrapper.find('.cv-tool-btn[aria-label="Zoom in"]').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-zoom-spread').attributes('style')).toContain('scale(1.4)')
    wrapper.unmount()
  })

  it('a single-page lens is still a plain image (cover, lightbox mode)', async () => {
    const wrapper = mountViewer()
    await nextTick()

    await wrapper.find('.cv-page-img').trigger('click')
    await nextTick()

    expect(wrapper.find('.cv-zoom-spread').exists()).toBe(false)
    expect(wrapper.find('img.cv-zoom-img').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('the toolbar has the lightbox’s controls', () => {
  it('keeps the pinned mode order and adds the missing controls around it', async () => {
    const wrapper = mountViewer()
    await nextTick()

    const modes = wrapper.findAll('.cv-tool-group')[0]!.findAll('.cv-tool-btn')
    expect(modes.map((b) => b.attributes('aria-label'))).toEqual([
      'Page mode',
      'Spread mode',
      'Full screen',
      'Scroll mode',
    ])

    // Parity with `LightboxToolbar.vue`: index, zoom out/in/reset, fullscreen,
    // download, help.
    const labels = wrapper.findAll('.cv-tool-btn, .cv-tool-link').map((b) => b.attributes('aria-label'))
    for (const label of ['Zoom out', 'Zoom in', 'Download page', 'Keyboard shortcuts']) {
      expect(labels, `${label} must exist`).toContain(label)
    }
    // The reset and the percentage belong to the zoom, so they appear with it.
    expect(wrapper.find('.cv-tool-btn[aria-label="Reset zoom"]').exists()).toBe(false)
    await wrapper.find('.cv-page-img').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-tool-btn[aria-label="Reset zoom"]').exists()).toBe(true)
    expect(wrapper.find('.cv-zoom-level').text()).toBe('100%')
    wrapper.unmount()
  })

  it('the download control is the page file itself, same-origin, named after it', async () => {
    const wrapper = mountViewer()
    await nextTick()

    const link = wrapper.find('.cv-tool-link')
    expect(link.attributes('href')).toBe('/api/media?path=%2Ftest%2F01.png')
    expect(link.attributes('download')).toBe('01.png')
    wrapper.unmount()
  })

  it('the counter keeps the exact pinned shape "n / m"', async () => {
    const wrapper = mountViewer()
    await nextTick()
    expect(wrapper.find('.cv-counter').text()).toBe('1 / 5')
    wrapper.unmount()
  })
})

describe('fullscreen is a real fullscreen', () => {
  it('the toolbar button requests fullscreen on the reader, and opens no zoom', async () => {
    const request = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: request,
    })

    const wrapper = mountViewer()
    await nextTick()
    await wrapper.find('.cv-tool-btn[aria-label="Full screen"]').trigger('click')
    await nextTick()

    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.instances[0]).toBe(wrapper.find('.cv-root').element)
    // The old button was a magnifier wearing the word "full screen".
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)
    wrapper.unmount()
  })

  it('the state comes from `fullscreenchange`, not from the click', async () => {
    const wrapper = mountViewer()
    await nextTick()
    expect(wrapper.find('.cv-root').attributes('data-fullscreen')).toBe('false')

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => wrapper.find('.cv-root').element,
    })
    document.dispatchEvent(new Event('fullscreenchange'))
    await nextTick()

    expect(wrapper.find('.cv-root').attributes('data-fullscreen')).toBe('true')
    // @ts-expect-error — removing the test double
    delete document.fullscreenElement
    wrapper.unmount()
  })

  it('the fullscreen element is the reader, not a viewport-sized replacement', () => {
    const fs = block('.cv-root:fullscreen')
    expect(fs).toMatch(/position:\s*fixed/)
    expect(fs).toMatch(/inset:\s*0/)
    // The base rule stays absolute; a suite pins it.
    expect(block('.cv-root')).toMatch(/position:\s*absolute/)
  })
})

describe('the keyboard map', () => {
  it('"?" opens the sheet and Escape closes only the sheet', async () => {
    const wrapper = mountViewer()
    await nextTick()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }))
    await nextTick()
    expect(wrapper.find('.cv-help').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.cv-help').exists()).toBe(false)
    // The reader itself is not the sheet's business.
    expect(wrapper.find('.cv-toolbar').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Escape closes the sheet before it closes the zoom', async () => {
    const wrapper = mountViewer()
    await nextTick()
    await wrapper.find('.cv-page-img').trigger('click')
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }))
    await nextTick()
    expect(wrapper.find('.cv-help').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.cv-help').exists()).toBe(false)
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(false)
    wrapper.unmount()
  })

  it('"0" resets the scale without closing the lens', async () => {
    const wrapper = mountViewer()
    await nextTick()
    await wrapper.find('.cv-page-img').trigger('click')
    await nextTick()
    await wrapper.find('.cv-tool-btn[aria-label="Zoom in"]').trigger('click')
    await nextTick()
    expect(wrapper.find('.cv-zoom-img').attributes('style')).toContain('scale(1.4)')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }))
    await nextTick()
    expect(wrapper.find('.cv-zoom-img').attributes('style')).toContain('scale(1)')
    expect(wrapper.find('.cv-zoom-overlay').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('the phone rules', () => {
  it('44px targets, a lane that fits 390px, and the safe-area insets', () => {
    const phone = media('\\(max-width:\\s*599\\.98px\\), \\(max-height:\\s*599\\.98px\\)')
    expect(phone).toBeTruthy()
    expect(phone).toMatch(/\.cv-tool-btn\s*\{[^}]*width:\s*44px/)
    expect(phone).toMatch(/\.cv-tool-group--zoom\s*\{\s*display:\s*none/)
    expect(phone).toMatch(/env\(safe-area-inset-top/)
    expect(SRC).toMatch(/env\(safe-area-inset-bottom/)
    // The lens carries what the strip cannot hold on a phone.
    expect(phone).toMatch(/\.cv-zoom-tools\s*\{[^}]*display:\s*flex/)
  })

  it('reduced motion is gated exactly once in the file', () => {
    const hits = SRC.match(/prefers-reduced-motion/g) ?? []
    expect(hits).toHaveLength(1)
    // …and the gate covers the surfaces this pass added.
    const gate = SRC.split('prefers-reduced-motion')[1] ?? ''
    for (const sel of ['.cv-zoom-page', '.cv-help', '.cv-help__close']) {
      expect(gate, `${sel} must be in the single gate`).toContain(sel)
    }
  })
})
