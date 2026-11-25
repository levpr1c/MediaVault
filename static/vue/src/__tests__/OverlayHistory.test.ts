/**
 * Back closes an overlay that was opened on purpose.
 *
 * ── WHAT WAS BROKEN ─────────────────────────────────────────────────────────
 * Measured in Firefox against the live server: opening a comic's page viewer on
 * `/content-mgmt/comics` left `history.length` untouched, so Back consumed the
 * ROUTE instead of the dialog — the viewer disappeared together with the page it
 * belonged to, and the reader landed on a screen they never navigated to. The
 * lightbox already had the entry (`components/Lightbox.vue` pushes one, lane B
 * owns it); every content-mgmt overlay did not.
 *
 * ── WHAT IS DRIVEN HERE ─────────────────────────────────────────────────────
 * The real `popstate` event, not a source string: this file dispatches
 * `new PopStateEvent('popstate')` after asserting the entry was pushed. Delete
 * the listener in `useOverlayHistory` and the close assertions fail.
 *
 * `history.back()` is spied, not executed: happy-dom would leave the test's own
 * document. What matters is that closing through the UI consumes our entry, and
 * that is a call.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'

import ComicPageViewer from '../content-mgmt/components/ComicPageViewer.vue'
import i18n from '../i18n'

let wrapper: VueWrapper | null = null
let pushSpy: ReturnType<typeof vi.spyOn>
let backSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
  backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

function mountViewer(show: boolean): VueWrapper {
  wrapper = mount(ComicPageViewer, {
    props: { pageUrl: '/api/thumbnail?path=Comics%2FTest%2F01.png', title: 'Test', show },
    global: { plugins: [i18n] },
  })
  return wrapper
}

describe('overlay history · Back closes the viewer', () => {
  it('opening pushes exactly one entry', async () => {
    const w = mountViewer(false)
    expect(pushSpy).not.toHaveBeenCalled()

    await w.setProps({ show: true })
    await nextTick()

    expect(pushSpy).toHaveBeenCalledTimes(1)
    expect(pushSpy.mock.calls[0]?.[0]).toMatchObject({ mvOverlay: true })
  })

  it('a back gesture (popstate) closes it without touching history again', async () => {
    const w = mountViewer(false)
    await w.setProps({ show: true })
    await nextTick()
    expect(backSpy).not.toHaveBeenCalled()

    window.dispatchEvent(new PopStateEvent('popstate'))
    await flushPromises()

    expect(w.emitted('close'), 'the browser Back closed the dialog').toBeTruthy()
    expect(backSpy, 'the entry is already gone — no second step').not.toHaveBeenCalled()
  })

  it('closing through the UI consumes our entry, so the next Back still works', async () => {
    const w = mountViewer(false)
    await w.setProps({ show: true })
    await nextTick()

    await w.setProps({ show: false })
    await nextTick()
    expect(backSpy).toHaveBeenCalledTimes(1)

    // The popstate that our own back() will produce must not close anything:
    // the viewer is already closed, and a second close would be a phantom event.
    window.dispatchEvent(new PopStateEvent('popstate'))
    await flushPromises()
    expect(w.emitted('close')).toBeFalsy()
  })

  it('re-opening after a UI close pushes a fresh entry', async () => {
    const w = mountViewer(false)
    await w.setProps({ show: true })
    await nextTick()
    await w.setProps({ show: false })
    await nextTick()
    await w.setProps({ show: true })
    await nextTick()

    expect(pushSpy, 'one entry per open, never one per render').toHaveBeenCalledTimes(2)
  })

  it('a popstate with nothing owned is ignored', async () => {
    const w = mountViewer(false)
    window.dispatchEvent(new PopStateEvent('popstate'))
    await flushPromises()
    expect(w.emitted('close')).toBeFalsy()
    expect(backSpy).not.toHaveBeenCalled()
  })
})
