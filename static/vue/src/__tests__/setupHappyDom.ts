/**
 * Test-environment shims for TWO happy-dom 21 regressions. Loaded via
 * `test.setupFiles` in `vitest.config.ts`, so it touches no production module.
 *
 * DEFECT 1 — `Animation#finished` eager rejection.
 * happy-dom 21.0.4 creates `Animation#finished` EAGERLY in the constructor
 * (`lib/animation/Animation.js:36`) and `cancel()` rejects that promise (`:161`).
 * Nothing in this tree ever reads it: motion-dom drives WAAPI through
 * `animation.onfinish` and `playState`, and its own `finished` promise
 * lives in `WithPromise`. So the rejection has no handler and vitest reports it
 * as a run-level unhandled error — 331 of them across the 15 suites that mount
 * motion (`SettingsApp`, `AccessView`, `HomeApp`, `WarningBanner`, …) — which
 * fails the run with exit code 1 even though every test passes. Browsers create
 * `finished` LAZILY, so cancelling an animation nobody awaits is silent there;
 * this is a happy-dom-only regression, not a defect of ours to fix in code.
 *
 * SHIM 1. Mark the promise as handled where it is born. A no-op `catch`
 * cannot change behaviour: `cancel()` still clears the timer, sets
 * `playState: 'idle'` and dispatches `cancel`, and any caller that genuinely
 * awaits `finished` still receives the same AbortError (one handler does not
 * consume a rejection for the others). Nothing else is patched or mocked.
 *
 * DEFECT 2 — `on*` event handlers lose their `this` binding.
 * `EventTarget.#callDispatchEventListeners` (`lib/event/EventTarget.js:308`)
 * calls the `onfinish` / `oncancel` handler as a bare function
 * (`eventListener(event)`), whereas the DOM spec invokes event handler IDL
 * attributes with `this` set to the event target. motion-dom 15's pooled WAAPI
 * `onNativeFinish` (`motion-dom/dist/es/animation/MultiValueAnimation.mjs:783`)
 * reads `this.tracks`, so every finished WAAPI animation throws
 * `TypeError: Cannot read properties of undefined (reading 'tracks')` —
 * 2162 unhandled errors once `motion-v` moves to `motion-dom` 15.
 *
 * SHIM 2. Bind `onfinish` / `oncancel` to their `Animation` instance when
 * assigned, via the existing prototype accessors. Setting the handler to
 * `null` (which motion-dom does to detach) still flows straight through, so
 * detaching behaves exactly as it does in a browser.
 */

type AnimateFn = (keyframes: unknown, options?: unknown) => { finished: Promise<unknown> }

const proto = window.Element.prototype as unknown as { animate: AnimateFn }
const originalAnimate = proto.animate

proto.animate = function patchedAnimate(
  this: Element,
  keyframes: unknown,
  options?: unknown,
): ReturnType<AnimateFn> {
  const animation = originalAnimate.call(this, keyframes, options)
  void animation.finished.catch(() => { /* see the module docstring */ })
  return animation
}

for (const name of ['onfinish', 'oncancel'] as const) {
  // happy-dom defines the IDL attributes on a base prototype one level up.
  let holder: object | null = window.Animation.prototype
  let descriptor: PropertyDescriptor | undefined
  while (holder && !descriptor) {
    descriptor = Object.getOwnPropertyDescriptor(holder, name)
    holder = Object.getPrototypeOf(holder)
  }
  if (!descriptor?.get || !descriptor?.set) continue
  Object.defineProperty(window.Animation.prototype, name, {
    ...descriptor,
    set(this: Animation, handler: unknown) {
      descriptor!.set!.call(
        this,
        typeof handler === 'function' ? handler.bind(this) : handler,
      )
    },
  })
}
