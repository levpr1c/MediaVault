/**
 * The phone viewer's own contract, at the level happy-dom can prove: which
 * chrome exists, that the sheet peeks closed and opens on the handle, and that a
 * downward drag on the photo emits the close the parent wires to `doClose`.
 *
 * Geometry (pinch drift, page snapping) is NOT provable here — happy-dom has no
 * layout engine, so `offsetWidth` is 0 and `measureBox()` bails by design. That
 * maths is pinned by `MobileFocal.test.ts` and was measured in a real browser at
 * 390×844; see the lane report.
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import LightboxMobile from '../components/LightboxMobile.vue'
import type { LightboxFile } from '../components/Lightbox.vue'

const FILES: LightboxFile[] = [
  { path: '/test/one.jpg', name: 'one.jpg', width: 800, height: 600 },
  { path: '/test/two.jpg', name: 'two.jpg', width: 1024, height: 768 },
  { path: '/test/three.jpg', name: 'three.jpg', width: 1920, height: 1080 },
]

function mountMobile(props: Record<string, unknown> = {}) {
  return mount(LightboxMobile, {
    props: {
      files: FILES,
      index: 0,
      mode: 'default',
      positionText: '1 / 3',
      currentFile: FILES[0],
      nameFn: (f: LightboxFile) => f.name ?? '',
      mediaUrlFn: (p: string) => '/api/media?path=' + encodeURIComponent(p),
      canDownload: true,
      canOpenSource: false,
      isVideo: false,
      ...props,
    },
    attachTo: document.body,
  })
}

function pointer(type: string, init: Record<string, unknown>): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'touch',
    isPrimary: true,
    ...init,
  })
}

describe('LightboxMobile', () => {
  it('renders the minimal top row and one slide per file', () => {
    const w = mountMobile()
    expect(w.get('.lb-pos').text()).toBe('1 / 3')
    expect(w.findAll('.lbm-slide')).toHaveLength(3)
    // Only the current photo and its neighbours get an <img>: 2832 slides must
    // not mean 2832 decodes.
    expect(w.findAll('img.lbm-photo__img')).toHaveLength(2)
    expect(w.find('[data-testid="lb-mobile"]').exists()).toBe(true)
    w.unmount()
  })

  it('peeks closed, opens on the handle, closes again', async () => {
    const w = mountMobile()
    const sheet = w.get('[data-testid="lb-mobile-sheet"]')
    expect(sheet.classes()).not.toContain('is-open')
    expect(w.get('.lbm-peek').attributes('aria-expanded')).toBe('false')

    await w.get('.lbm-peek').trigger('click')
    expect(sheet.classes()).toContain('is-open')
    expect(w.get('.lbm-peek').attributes('aria-expanded')).toBe('true')

    await w.get('.lbm-peek').trigger('click')
    expect(sheet.classes()).not.toContain('is-open')
    w.unmount()
  })

  it('emits close when the photo is dragged down past the threshold', async () => {
    const w = mountMobile()
    const stage = w.get('.lbm-stage')
    stage.element.dispatchEvent(pointer('pointerdown', { clientX: 195, clientY: 300 }))
    stage.element.dispatchEvent(pointer('pointermove', { clientX: 195, clientY: 360 }))
    await nextTick()
    stage.element.dispatchEvent(pointer('pointermove', { clientX: 195, clientY: 460 }))
    stage.element.dispatchEvent(pointer('pointerup', { clientX: 195, clientY: 460 }))
    await nextTick()
    expect(w.emitted('close')).toBeTruthy()
    w.unmount()
  })

  it('does not dismiss on a short downward drag — it springs back', async () => {
    const w = mountMobile()
    const stage = w.get('.lbm-stage')
    stage.element.dispatchEvent(pointer('pointerdown', { clientX: 195, clientY: 300 }))
    stage.element.dispatchEvent(pointer('pointermove', { clientX: 195, clientY: 350 }))
    stage.element.dispatchEvent(pointer('pointerup', { clientX: 195, clientY: 350 }))
    await nextTick()
    expect(w.emitted('close')).toBeFalsy()
    w.unmount()
  })
})
