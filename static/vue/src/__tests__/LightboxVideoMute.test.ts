/**
 * Sound is OFF until the reader asks for it.
 *
 * ── THE OWNER'S RULE (verbatim) ─────────────────────────────────────────────
 * «звук у видео офнутый ПО ДЕФОЛТУ, при нажатии раскрытий видео в лайтбоксе,
 * надо НЕ ВРУБАТЬ ЗВУК, а показать что звук офнутый, типа анимации…»
 *
 * So there are three separate promises, and this suite pins each of them:
 *
 *  1. MUTED IS THE INITIAL STATE — of every open and of every file, not a
 *     default attribute an earlier unmute can leak past. `videoVolume` (host,
 *     `Lightbox.vue`) is the single source of truth and starts at 0; the
 *     `<video>` binds `:muted` off it and the reset runs on open, on re-open
 *     and on navigation.
 *  2. REVEALING DOES NOT UNMUTE. The SFW plate's «ОК» is a VISUAL act: the
 *     picture appears, the sound stays off, and `videoVolume` is untouched.
 *  3. THE MUTE BUTTON SAYS SO — two beats of blink + scale (2 × 220ms) on the
 *     control the reader has to press, never on the frame, and never at all
 *     under `prefers-reduced-motion: reduce`.
 *  4. The button still works by hand, and unmuting is only ever that press.
 *
 * ── WHAT happy-dom CANNOT DO ────────────────────────────────────────────────
 * No layout, no paint, no media pipeline: `video.muted` is a property read, not
 * a silenced speaker, and a CSS animation is asserted as a declaration plus the
 * class/`@media` body that gates it. Nothing here proves a blink was seen.
 *
 * The overlay is a real `<Teleport to="body">` (not stubbed), so every query
 * goes to `document.body` — the same place the browser puts it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import Lightbox, { type LightboxFile } from '../components/Lightbox.vue'
import { resetSfwForTests, setSfwEnabled } from '../shared/sfw'

const TOOLBAR_SRC = readFileSync(join(process.cwd(), 'src/components/LightboxToolbar.vue'), 'utf8')
const LIGHTBOX_SRC = readFileSync(join(process.cwd(), 'src/components/Lightbox.vue'), 'utf8')

function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = TOOLBAR_SRC.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** Comments are prose; only code may be argued about structurally. */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** The one and only motion gate this project accepts. */
function reducedMotionBody(src: string): string {
  const m = src.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  return m ? m[1]! : ''
}

const VIDEO_A = '/test/clip-a.mp4'
const VIDEO_B = '/test/clip-b.webm'

const files: LightboxFile[] = [
  { path: VIDEO_A, name: 'clip-a.mp4', type: 'video', tags: '' },
  { path: VIDEO_B, name: 'clip-b.webm', type: 'video', tags: '' },
]

let wrapper: VueWrapper | null = null

/** Only `prefers-reduced-motion` is forced; every other query behaves as it does
 *  in the other lightbox suites (no match), so the 768px breakpoint stays put. */
function stubMatchMedia(reduceMotion: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const matches = reduceMotion && query.includes('prefers-reduced-motion')
    const mql = {
      matches,
      media: query,
      onchange: null,
      addEventListener: (): void => {},
      removeEventListener: (): void => {},
      addListener: (): void => {},
      removeListener: (): void => {},
      dispatchEvent: (): boolean => false,
    }
    return mql as unknown as MediaQueryList
  })
}

function mountLb(props: Record<string, unknown> = {}): VueWrapper {
  // Real `Teleport` on purpose (no stub): the overlay is teleported to `body`
  // in production, and that is where the video and the toolbar actually live.
  wrapper = mount(Lightbox, {
    props: { isOpen: true, currentIndex: 0, data: files, ...props },
  })
  return wrapper
}

const videoEl = (): HTMLVideoElement =>
  document.body.querySelector('.lightbox-media video') as HTMLVideoElement

const muteBtn = (): HTMLButtonElement =>
  document.body.querySelector('[data-testid="lb-mute"]') as HTMLButtonElement

const hintOn = (): boolean => muteBtn().classList.contains('lb-vol-btn--hint')

async function click(el: Element | null): Promise<void> {
  expect(el, 'target element is missing').toBeTruthy()
  ;(el as HTMLElement).click()
  await nextTick()
}

beforeEach(() => {
  // `window.CONFIG` is gone (no writer survives `base.html`) — the admin gate now
  // reads `data-role` off the mount element, and no shell element is mounted here
  // (`shared/perms.ts::shellIsAdmin`).
  vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
  resetSfwForTests()
  stubMatchMedia(false)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('lightbox video · every open starts silent', () => {
  it('the video opens muted, and the button already shows the muted state', async () => {
    const w = mountLb()
    await nextTick()

    expect((w.vm as any).videoVolume).toBe(0)
    expect(videoEl(), 'no video element to inspect').toBeTruthy()
    expect(videoEl().muted).toBe(true)
    expect(muteBtn().getAttribute('data-muted')).toBe('true')
    expect(muteBtn().getAttribute('title')).toBe('Unmute')
  })

  it('the mute state lives on the host and is bound, not a default attribute', () => {
    // A bare `muted` attribute would cover the first frame and nothing after
    // it; the binding is what makes the host's reset reach the element.
    expect(LIGHTBOX_SRC).toMatch(/:muted="videoVolume === 0"/)
    expect(LIGHTBOX_SRC).toMatch(/function resetVideoAudio/)
  })

  it('a manual press unmutes, and the NEXT file is muted again', async () => {
    const w = mountLb()
    await nextTick()

    await click(muteBtn())
    expect((w.vm as any).videoVolume, 'the press is the only way up').toBeGreaterThan(0)
    expect(videoEl().muted).toBe(false)
    expect(muteBtn().getAttribute('data-muted')).toBe('false')

    await w.setProps({ currentIndex: 1 })
    await nextTick()
    expect((w.vm as any).videoVolume, 'the reset is per FILE').toBe(0)
    expect(videoEl().muted, 'file B must not inherit file A’s unmute').toBe(true)
    expect(muteBtn().getAttribute('data-muted')).toBe('true')
  })

  it('closing and re-opening the same video is muted again', async () => {
    const w = mountLb()
    await nextTick()
    await click(muteBtn())
    expect((w.vm as any).videoVolume).toBeGreaterThan(0)

    await w.setProps({ isOpen: false })
    await nextTick()
    await w.setProps({ isOpen: true })
    await nextTick()

    expect((w.vm as any).videoVolume).toBe(0)
    expect(videoEl().muted).toBe(true)
  })
})

describe('lightbox video · revealing a masked video never turns the sound on', () => {
  it('the «Показать фото» button lifts the blur and leaves the sound off', async () => {
    setSfwEnabled(true)
    const w = mountLb()
    await nextTick()

    const dialog = document.body.querySelector('.shared-lightbox') as HTMLElement
    expect(dialog.getAttribute('data-sfw-mask')).toBe('true')

    await click(document.body.querySelector('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]'))

    expect(dialog.getAttribute('data-sfw-mask'), 'the picture is visible').toBe('false')
    expect((w.vm as any).videoVolume, 'reveal must not touch the volume').toBe(0)
    expect(videoEl().muted, 'reveal must not touch the element either').toBe(true)
  })

  it('the reveal handler contains no unmute at all', () => {
    // A structural guard: `setVideoVolume` is the only writer of the volume, so
    // a future "helpful" unhide path would be caught here, not in a browser.
    const code = stripComments(LIGHTBOX_SRC)
    const reveal = /function revealCurrent\(\)[^{]*\{[\s\S]*?\n\}/.exec(code)?.[0] ?? ''
    expect(reveal, 'revealCurrent is missing').not.toBe('')
    expect(reveal).toMatch(/revealFile\(/)
    expect(reveal).not.toMatch(/videoVolume|setVideoVolume|\.muted|\.volume/)
  })

  it('a masked video that becomes visible pulses the mute button', async () => {
    setSfwEnabled(true)
    mountLb()
    await nextTick()
    expect(hintOn(), 'nothing pulses before anything happens').toBe(false)

    await click(document.body.querySelector('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]'))

    expect(hintOn(), 'the button is the thing to press, so the button pulses').toBe(true)
  })
})

describe('lightbox video · the hint itself', () => {
  it('is two beats of 220ms and is neutralised under reduced motion', () => {
    const keyframes = TOOLBAR_SRC.match(/@keyframes lb-vol-hint\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(keyframes, 'no lb-vol-hint keyframes').not.toBe('')
    expect(keyframes).toMatch(/scale\(/)
    expect(keyframes).toMatch(/background:/)

    const hint = cssBlock('.lb-vol-btn--hint')
    expect(hint).toContain('animation: lb-vol-hint 220ms')
    expect(hint, 'exactly 2 beats').toMatch(/2;/)

    const gate = reducedMotionBody(TOOLBAR_SRC)
    expect(gate, 'no reduced-motion gate in LightboxToolbar.vue').not.toBe('')
    expect(gate).toContain('.lb-vol-btn--hint')
    expect(gate).toContain('animation: none')
  })

  it('does not even get the class when reduced motion is on', async () => {
    stubMatchMedia(true)
    setSfwEnabled(true)
    mountLb()
    await nextTick()

    await click(document.body.querySelector('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]'))

    const dialog = document.body.querySelector('.shared-lightbox') as HTMLElement
    expect(dialog.getAttribute('data-sfw-mask')).toBe('false')
    expect(hintOn(), 'no motion for a reader who asked for none').toBe(false)
  })

  it('clears itself once the two beats are over', async () => {
    setSfwEnabled(true)
    mountLb()
    await nextTick()
    await click(document.body.querySelector('[data-testid="lightbox-sfw"] [data-testid="sfw-plate"]'))
    expect(hintOn()).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 600))
    await nextTick()
    expect(hintOn(), 'the hint is temporary').toBe(false)
  })
})
