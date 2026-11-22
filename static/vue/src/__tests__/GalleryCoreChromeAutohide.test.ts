/**
 * GUARD — the direction rule behind the chrome bar's auto-hide.
 *
 * The owner's sentence, and the two halves that must both hold:
 *
 *   «Если я скроллю вниз, то тулбар убирается, я чуток вверх поднимаю — тулбар
 *    показывается. …не надо закреплять, просто показывать сразу, когда скроллю
 *    вверх.»
 *
 * DOWN has a threshold, UP has none, and the top of the scroller is a third,
 * separate rule (always visible). Every case below is a function call, not a
 * scroll: `core/chrome-autohide.ts` has no DOM, no Vue and no timers, which is
 * exactly why this half of the feature can be pinned without a layout engine.
 * happy-dom has none, so a mounted test could not prove a hide happens at 16px.
 */

import { describe, expect, it } from 'vitest'

import {
  CHROME_HIDE_AFTER_PX,
  CHROME_SHOWN,
  CHROME_TOP_ZONE_PX,
  chromeShownAt,
  resolveChromeAutohide,
  type ChromeAutohideState,
} from '../mediavault/views/gallery/core/chrome-autohide'

/** Feed the resolver a run of scroll offsets, in order, and return the last state. */
function travelled(
  offsets: number[],
  from: ChromeAutohideState = CHROME_SHOWN,
  topZone = CHROME_TOP_ZONE_PX,
  hideAfter = CHROME_HIDE_AFTER_PX,
): ChromeAutohideState {
  return offsets.reduce((state, top) => resolveChromeAutohide(state, top, topZone, hideAfter), from)
}

describe('chrome auto-hide · the thresholds are the design, so they are pinned', () => {
  it('uses the two documented numbers, not a magic value at the call site', () => {
    // 24px is the spacing ladder's step and describes the FIRST SCREEN, not the
    // bar: inside it the bar is always there. 16px is the downward travel that
    // dismisses it — deliberately smaller than the bar's 101px column, because the
    // owner refused "wait until you have scrolled its own height".
    expect(CHROME_TOP_ZONE_PX).toBe(24)
    expect(CHROME_HIDE_AFTER_PX).toBe(16)
  })
})

describe('chrome auto-hide · the top of the scroller', () => {
  it('never leaves inside the top zone', () => {
    for (const top of [0, 1, 12, CHROME_TOP_ZONE_PX]) {
      expect(travelled([top]).hidden, `hidden at the top zone (${top}px)`).toBe(false)
    }
  })

  it('comes back when the reader reaches the top, from anywhere', () => {
    const away = travelled([0, 900, 2400])
    expect(away.hidden).toBe(true)
    expect(resolveChromeAutohide(away, 0).hidden).toBe(false)
    expect(resolveChromeAutohide(away, CHROME_TOP_ZONE_PX).hidden).toBe(false)
  })

  it('does not dismiss on a jump that is still within the zone', () => {
    // A 20px wheel nudge from rest is inside the first screen, so the bar stays —
    // the owner's «первый экран не меняется» is a requirement, not a nicety.
    expect(travelled([0, 20]).hidden).toBe(false)
  })
})

describe('chrome auto-hide · downwards', () => {
  it('dismisses after exactly the threshold, and not one pixel sooner', () => {
    // `topZone` 0 isolates the direction rule from the first-screen rule.
    const shown = chromeShownAt(100)
    expect(resolveChromeAutohide(shown, 115, 0).hidden, '15px down').toBe(false)
    expect(resolveChromeAutohide(shown, 116, 0).hidden, '16px down').toBe(true)
  })

  it('dismisses on the first downward tick once the zone is behind the reader', () => {
    // Measured shape of a real wheel tick: one event carries ~100px, so the bar
    // leaves on that single event rather than on a second one.
    expect(travelled([0, 30, 130]).hidden).toBe(true)
  })

  it('stays away while the reader keeps going down', () => {
    const away = travelled([0, 400, 800])
    expect(away.hidden).toBe(true)
    expect(travelled([1200, 1800, 2600], away).hidden).toBe(true)
  })
})

describe('chrome auto-hide · upwards', () => {
  it('returns on the FIRST upward pixel', () => {
    const away = travelled([0, 1000])
    expect(away.hidden).toBe(true)
    const back = resolveChromeAutohide(away, 999)
    expect(back.hidden, 'one pixel up must be enough').toBe(false)
    expect(back.shown, 'the down-baseline moves to where it came back').toBe(999)
  })

  it('does not wait for the bar’s own height to be re-scrolled', () => {
    // The complaint this replaces: the bar is ~101px tall, so a return measured in
    // the bar's height needs 101px of upward travel. 1px is the whole rule.
    const deep = travelled([0, 2000])
    expect(deep.hidden).toBe(true)
    expect(resolveChromeAutohide(deep, 1999).hidden).toBe(false)
  })

  it('a wobble smaller than the threshold never dismisses it', () => {
    // Down 10, up 1, down 10, up 1 … each downward run restarts at the point the
    // bar came back, so 30px of drift made of 10px nudges hides nothing. This is
    // the accumulator that a "remember the distance since it left" implementation
    // gets wrong, and jitter at the threshold is how that shows up.
    let state = chromeShownAt(100)
    for (const top of [110, 109, 119, 118, 128, 127, 137]) {
      state = resolveChromeAutohide(state, top, 0)
      expect(state.hidden, `hidden by the wobble at ${top}px`).toBe(false)
    }
  })

  it('re-dismisses after the full threshold once it has come back', () => {
    // Hysteresis, not a one-way latch: after a return, the next dismissal costs the
    // same 16px, so the bar cannot be dragged on and off by 1px of jitter.
    const away = travelled([0, 500])
    const back = resolveChromeAutohide(away, 499)
    expect(resolveChromeAutohide(back, 514, 0).hidden).toBe(false)
    expect(resolveChromeAutohide(back, 515, 0).hidden).toBe(true)
  })
})

describe('chrome auto-hide · total, and anchored where the reader is', () => {
  it('treats a restored scroll position as a starting point, not as travel', () => {
    // A container restored at 800 must not read as an 800px downward jump that
    // dismisses the bar before the reader has touched anything.
    const restored = chromeShownAt(800)
    expect(restored.hidden).toBe(false)
    expect(resolveChromeAutohide(restored, 810, 0).hidden).toBe(false)
    expect(resolveChromeAutohide(restored, 816, 0).hidden).toBe(true)
  })

  it('answers for every offset a browser can report', () => {
    // Fractional offsets are normal on a trackpad; a detached box can produce NaN,
    // and iOS reports a negative offset during rubber-band overscroll.
    expect(resolveChromeAutohide(CHROME_SHOWN, 16.5).hidden).toBe(false)
    expect(resolveChromeAutohide(travelled([0, 900]), 899.5).hidden).toBe(false)
    expect(resolveChromeAutohide(travelled([0, 900]), Number.NaN).hidden).toBe(false)
    expect(resolveChromeAutohide(travelled([0, 900]), -40).hidden).toBe(false)
  })

  it('hides on the first downward pixel when the threshold is zero', () => {
    // The resolver is the rule, not the numbers: a caller that asks for no threshold
    // gets no threshold, and the defaults stay where the design put them.
    expect(resolveChromeAutohide(chromeShownAt(60), 61, 0, 0).hidden).toBe(true)
  })
})
