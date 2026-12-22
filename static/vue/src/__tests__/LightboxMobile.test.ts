/**
 * The phone viewer's own contract, at the level happy-dom can prove: which
 * chrome exists, that the sheet RESTS as a handle and opens on the handle, that
 * the video bar is wired to a real `<video>` (play/pause, seek, mute, fullscreen)
 * and that a downward drag on the photo emits the close the parent wires to
 * `doClose`.
 *
 * Geometry (pinch drift, page snapping, contain-fit boxes) is NOT provable here —
 * happy-dom has no layout engine, so `offsetWidth` is 0 and `measureBox()` bails
 * by design. That maths is pinned by `MobileFocal.test.ts` and was measured in a
 * real browser: 390x844, 844x390 and 360x640, on 2026-11-29.
 *
 * ORIENTATION is therefore pinned by the ONE rule that decides it for both
 * orientations (the sheet's resting transform plus the hidden peek row), not by
 * a fake viewport: a phone has no "landscape component" to mount.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import LightboxMobile from '../components/LightboxMobile.vue'
import type { LightboxFile } from '../components/Lightbox.vue'

const SRC = readFileSync(join(process.cwd(), 'src/components/LightboxMobile.vue'), 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SRC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

const FILES: LightboxFile[] = [
  { path: '/test/one.jpg', name: 'one.jpg', width: 800, height: 600 },
  { path: '/test/two.jpg', name: 'two.jpg', width: 1024, height: 768 },
  { path: '/test/three.jpg', name: 'three.jpg', width: 1920, height: 1080 },
]

const VIDEOS: LightboxFile[] = [
  { path: '/test/clip.mp4', name: 'clip.mp4', type: 'video', width: 1920, height: 1080 },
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

function mountVideo() {
  return mountMobile({ files: VIDEOS, currentFile: VIDEOS[0], positionText: '1 / 1', isVideo: true })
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

/** A media element whose `paused`/`play()`/`pause()` behave, unlike happy-dom's. */
function fakePlayback(el: HTMLVideoElement) {
  let playing = false
  Object.defineProperty(el, 'paused', { configurable: true, get: () => !playing })
  const play = vi.fn(() => {
    playing = true
    el.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  const pause = vi.fn(() => {
    playing = false
    el.dispatchEvent(new Event('pause'))
  })
  Object.defineProperty(el, 'play', { configurable: true, value: play })
  Object.defineProperty(el, 'pause', { configurable: true, value: pause })
  return { play, pause }
}

afterEach(() => {
  document.body.innerHTML = ''
})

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

  it('builds the top bar as three fixed slots: close | counter | download', () => {
    const w = mountMobile({ canDownload: true })
    const bar = w.get('.lbm-bar')
    const slots = Array.from(bar.element.children)
    expect(slots[0]?.getAttribute('data-testid')).toBe('lbm-close')
    expect(slots[1]?.classList.contains('lbm-bar__center')).toBe(true)
    expect(slots[2]?.getAttribute('data-testid')).toBe('lbm-download')
    expect(w.get('.lbm-bar__center .lb-pos').text()).toBe('1 / 3')
    // The counter is a pill, and the bar is a grid of two 44px edges, so the
    // layout does not shift when download is absent (right slot = spacer).
    expect(cssBlock('.lbm-bar')).toContain('grid-template-columns: 44px minmax(0, 1fr) 44px')
    // Buttons and the readout share the sheet's `.lbm-act` language (12px,
    // hairline border), not the circular video bar plates.
    expect(cssBlock('.lbm-bar .lbm-btn')).toContain('border-radius: 12px')
    expect(cssBlock('.lbm-bar .lbm-btn')).toContain('border: 1px solid')
    expect(cssBlock('.lbm-count')).toContain('border-radius: 12px')
    w.unmount()
  })

  it('keeps the right slot filled by a spacer when download is unavailable', () => {
    const w = mountMobile({ canDownload: false })
    const slots = Array.from(w.get('.lbm-bar').element.children)
    expect(slots).toHaveLength(3)
    expect(slots[2]?.classList.contains('lbm-bar__pad')).toBe(true)
    w.unmount()
  })

  it('shows a top-bar download button when download is available and emits download', async () => {
    const w = mountMobile({ canDownload: true })
    const btn = w.get('[data-testid="lbm-download"]')
    expect(btn.attributes('aria-label')).toBe('Download')
    await btn.trigger('click')
    expect(w.emitted('download')?.[0]).toEqual([FILES[0]])
    w.unmount()
  })

  it('hides the top-bar download button when download is not available', () => {
    const w = mountMobile({ canDownload: false })
    expect(w.find('[data-testid="lbm-download"]').exists()).toBe(false)
    w.unmount()
  })

  /* ─── The sheet at rest is a HANDLE, in both orientations ─── */

  it('rests as a handle only: the filename row is hidden until the sheet opens', async () => {
    const peek = cssBlock('.lbm-peek__row')
    expect(peek, 'no resting rule for the peek row').not.toBe('')
    expect(peek, 'the filename/tags row must not show at rest').toContain('display: none')
    // …and the open state is the only thing that brings it back.
    expect(SRC).toMatch(/\.lbm\.is-sheet-open \.lbm-peek__row\s*\{[^}]*display:\s*flex/)

    const w = mountMobile()
    expect(w.get('[data-testid="lb-mobile-sheet"]').classes()).not.toContain('is-open')
    await w.get('.lbm-peek').trigger('click')
    expect(w.get('[data-testid="lb-mobile-sheet"]').classes()).toContain('is-open')
    w.unmount()
  })

  it('keeps the resting handle at a fingertip size and off the picture', () => {
    const root = cssBlock('.lbm')
    expect(root, 'the handle token is missing').toMatch(/--lbm-peek:\s*calc\(44px \+ env\(safe-area-inset-bottom/)
    // The root follows the DYNAMIC viewport: when the mobile browser hides its
    // toolbar on scroll, `svh` leaves a dead band at the bottom (owner report
    // 2026-12-06). `dvh` must come after `svh`, so it wins where supported.
    expect(root).toContain('100dvh')
    expect(root.indexOf('100dvh')).toBeGreaterThan(root.indexOf('100svh'))
    // The sheet's resting transform is the handle, not a band.
    expect(SRC).toMatch(/transform:\s*translateY\(calc\(100% - var\(--lbm-peek\)\)\)/)
    // The picture reserves the handle instead of growing underneath it — this is
    // what keeps a 9:16 photo from ending behind the sheet at 360x640.
    const photo = cssBlock('.lbm-photo')
    expect(photo).toContain('padding-bottom: var(--lbm-peek)')
    // And contain-fit, so nothing is cropped for the aspect's sake.
    expect(cssBlock('.lbm-photo__img')).toContain('object-fit: contain')
    expect(cssBlock('.lbm-photo__video')).toContain('object-fit: contain')
  })

  /* ─── Video transport ─── */

  it('mounts a video with a custom bar, not the unreachable native controls', () => {
    const w = mountVideo()
    const video = w.get('video.lbm-photo__video')
    expect(video.attributes('controls'), 'native controls cannot be reached here').toBeUndefined()
    expect(video.attributes('playsinline')).toBeDefined()
    expect(video.attributes('muted')).toBeDefined()

    // `get()` is non-null by contract (it throws when absent) — asserting `.exists()`
    // on it is a type error under `vue-tsc` and tests nothing. Each control below is
    // therefore fetched with `find()` where absence IS the failure mode.
    expect(w.find('[data-testid="lbm-video-ui"]').exists()).toBe(true)
    expect(w.find('[data-testid="lbm-video-play"]').exists()).toBe(true)
    expect(w.find('[data-testid="lbm-video-mute"]').exists()).toBe(true)
    expect(w.find('[data-testid="lbm-video-fullscreen"]').exists()).toBe(true)
    expect(w.get('[data-testid="lbm-video-ui"] input[type="range"]').attributes('aria-label')).toBe('Seek')
    // 44px targets, and the bar owns its touches so scrubbing cannot page.
    expect(cssBlock('.lbm-video-ui')).toContain('touch-action: none')
    expect(cssBlock('.lbm-btn')).toContain('width: 44px')
    expect(cssBlock('.lbm-btn')).toContain('height: 44px')
    w.unmount()
  })

  it('play/pause drives the element and reports the live state', async () => {
    const w = mountVideo()
    const el = w.get('video.lbm-photo__video').element as HTMLVideoElement
    const { play, pause } = fakePlayback(el)

    const btn = w.get('[data-testid="lbm-video-play"]')
    expect(btn.attributes('aria-label')).toBe('Play')

    await btn.trigger('click')
    expect(play).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(btn.attributes('aria-label')).toBe('Pause')

    await btn.trigger('click')
    expect(pause).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(btn.attributes('aria-label')).toBe('Play')
    w.unmount()
  })

  it('a tap on the video is the coarse play/pause, and still emits nothing else', async () => {
    const w = mountVideo()
    const el = w.get('video.lbm-photo__video').element as HTMLVideoElement
    const { play } = fakePlayback(el)
    const stage = w.get('.lbm-stage')
    stage.element.dispatchEvent(pointer('pointerdown', { clientX: 195, clientY: 300 }))
    stage.element.dispatchEvent(pointer('pointerup', { clientX: 195, clientY: 300 }))
    await nextTick()
    expect(play).toHaveBeenCalledTimes(1)
    expect(w.emitted('close')).toBeFalsy()
    w.unmount()
  })

  it('the scrubber seeks the element the moment it is dragged', async () => {
    const w = mountVideo()
    const el = w.get('video.lbm-photo__video').element as HTMLVideoElement
    Object.defineProperty(el, 'duration', { configurable: true, value: 120 })
    el.dispatchEvent(new Event('loadedmetadata'))
    await nextTick()
    const seek = w.get('input[type="range"]')
    ;(seek.element as HTMLInputElement).value = '42'
    await seek.trigger('input')
    expect(el.currentTime).toBe(42)
    expect(seek.attributes('aria-valuetext')).toBe('0:42 of 2:00')
    w.unmount()
  })

  it('mute starts off (owner rule) and the button turns the sound on and off', async () => {
    const w = mountVideo()
    const el = w.get('video.lbm-photo__video').element as HTMLVideoElement
    const mute = w.get('[data-testid="lbm-video-mute"]')
    expect(mute.attributes('aria-label')).toBe('Unmute')
    expect(mute.attributes('data-muted')).toBe('true')

    await mute.trigger('click')
    expect(el.muted).toBe(false)
    expect(el.volume).toBeGreaterThan(0)
    expect(mute.attributes('aria-label')).toBe('Mute')

    await mute.trigger('click')
    expect(el.muted).toBe(true)
    w.unmount()
  })

  it('fullscreen is requested on the wrapper, so the bar travels with the picture', async () => {
    const w = mountVideo()
    const host = w.get('.lbm-photo--video').element as HTMLElement
    const requestFullscreen = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(host, 'requestFullscreen', { configurable: true, value: requestFullscreen })

    await w.get('[data-testid="lbm-video-fullscreen"]').trigger('click')
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    // The bar is a CHILD of the fullscreen element, never a sibling of it.
    expect(host.querySelector('[data-testid="lbm-video-ui"]')).toBeTruthy()
    w.unmount()
  })

  /* ─── Long pages read by scrolling, not by contain-fit ─── */

  it('renders a page taller than 21:9 as a vertical scroller (manga mode)', () => {
    // 720x2400 = 10:3, well past 21:9 (2.333).
    const long: LightboxFile[] = [{ path: '/test/long.jpg', name: 'long.jpg', width: 720, height: 2400 }]
    const w = mountMobile({ files: long, currentFile: long[0], positionText: '1 / 1' })

    expect(w.get('.lbm').classes()).toContain('is-long')
    expect(w.get('.lbm-photo').classes()).toContain('lbm-photo--long')
    // The page gets the width, not the height, and the scroller owns Y.
    expect(cssBlock('.lbm-photo--long')).toContain('overflow-y: auto')
    expect(cssBlock('.lbm-photo--long .lbm-photo__img')).toContain('max-height: none')
    expect(cssBlock('.lbm-photo--long .lbm-photo__img')).toContain('width: 100%')
    w.unmount()
  })

  it('keeps contain-fit for a page at or under 21:9', () => {
    // 1080x1920 = 16:9 portrait, 1.78 tall per unit wide.
    const tall: LightboxFile[] = [{ path: '/test/tall.jpg', name: 'tall.jpg', width: 1080, height: 1920 }]
    const w = mountMobile({ files: tall, currentFile: tall[0], positionText: '1 / 1' })

    expect(w.get('.lbm').classes()).not.toContain('is-long')
    expect(w.get('.lbm-photo').classes()).not.toContain('lbm-photo--long')
    w.unmount()
  })

  it('a long page does not steal the swipe-down dismissal from its scroller', async () => {
    const long: LightboxFile[] = [{ path: '/test/long.jpg', name: 'long.jpg', width: 720, height: 2400 }]
    const w = mountMobile({ files: long, currentFile: long[0], positionText: '1 / 1' })
    const stage = w.get('.lbm-stage')
    stage.element.dispatchEvent(pointer('pointerdown', { clientX: 195, clientY: 300 }))
    stage.element.dispatchEvent(pointer('pointermove', { clientX: 195, clientY: 420 }))
    stage.element.dispatchEvent(pointer('pointerup', { clientX: 195, clientY: 420 }))
    await nextTick()
    // The browser scrolls the page; a vertical drag must not close the viewer.
    expect(w.emitted('close')).toBeFalsy()
    w.unmount()
  })

  /* ─── The original gesture contract still holds ─── */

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
