/**
 * Test-environment shim for ONE happy-dom 21 regression. Loaded via
 * `test.setupFiles` in `vitest.config.ts`, so it touches no production module.
 *
 * THE DEFECT. happy-dom 21.0.4 creates `Animation#finished` EAGERLY in the
 * constructor (`lib/animation/Animation.js:36`) and `cancel()` rejects that
 * promise (`:161`). Nothing in this tree ever reads it: motion-dom drives WAAPI
 * through `animation.onfinish` and `playState`, and its own `finished` promise
 * lives in `WithPromise`. So the rejection has no handler and vitest reports it
 * as a run-level unhandled error — 331 of them across the 15 suites that mount
 * motion (`SettingsApp`, `AccessView`, `HomeApp`, `WarningBanner`, …) — which
 * fails the run with exit code 1 even though every test passes. Browsers create
 * `finished` LAZILY, so cancelling an animation nobody awaits is silent there;
 * this is a happy-dom-only regression, not a defect of ours to fix in code.
 *
 * THE SHIM. Mark the promise as handled where it is born. A no-op `catch`
 * cannot change behaviour: `cancel()` still clears the timer, sets
 * `playState: 'idle'` and dispatches `cancel`, and any caller that genuinely
 * awaits `finished` still receives the same AbortError (one handler does not
 * consume a rejection for the others). Nothing else is patched or mocked.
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
