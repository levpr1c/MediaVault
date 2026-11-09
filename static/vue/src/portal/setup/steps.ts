/**
 * The step machine: pure functions, no Vue, no DOM.
 *
 * Ported verbatim from `setup-mockup/src/core/steps.ts`, comments included,
 * because those comments are the reason the port exists: everything that decides
 * WHETHER the wizard may move lives here rather than inside a component. It is
 * the part a spec can pin without mounting anything, and it is the part that was
 * wrong in the screen this replaces.
 *
 * DEPARTURE 1 — one validator, two callers. `SetupApp.vue` (747 lines, replaced
 * by this wizard) gated only its own forward button with `accountValid` and
 * re-ran a second, DIFFERENT check inside `finish()`. The two disagreed about
 * ordering, so the error a user saw depended on the path they took: pressing
 * Next on an empty step 1 said "Username is required"; pressing Finish three
 * steps later with a mismatched confirmation said nothing at all until the
 * click, then jumped them back to step 1.
 */
import type { AccountBlocker, SetupForm, Step } from './types'

/**
 * The backend's rule, not a design opinion: `misc.py` rejects
 * `len(password) < 8` with `400 invalid_input`.
 *
 * DEPARTURE 2 — one number, everywhere. The screen this replaces got the number
 * right in its validator (`MIN_PASSWORD_LENGTH = 8`) and wrong in its own help
 * text (`portal.setup.helpPassword` read "At least 4 characters" while
 * `portal.setup.passwordHint` read "Minimum 8 characters"). The hint, the error
 * and the help line are all rendered from this constant through the `{n}` i18n
 * placeholder, so there is no second place for the number to live.
 */
export const MIN_PASSWORD_LENGTH = 8

export function usernameValid(form: SetupForm): boolean {
  return form.username.trim().length > 0
}

export function passwordValid(form: SetupForm): boolean {
  return form.password.length >= MIN_PASSWORD_LENGTH
}

export function passwordMatches(form: SetupForm): boolean {
  return form.confirmPassword === form.password
}

/**
 * The first blocker on step 1, or `null` when the step may be left.
 *
 * Order matters and is the same in the hint, the error and the disabled state:
 * missing username, then a short password, then a mismatch. Reporting "those
 * passwords do not match" while the password is three characters long tells the
 * user nothing they can act on.
 */
export function accountBlocker(form: SetupForm): AccountBlocker | null {
  if (!usernameValid(form)) return 'username'
  if (!passwordValid(form)) return 'passwordShort'
  if (!passwordMatches(form)) return 'mismatch'
  return null
}

/**
 * Whether the current step may be left forwards. Steps 2 and 3 always pass —
 * everything they collect is optional and can be filled in later in Settings,
 * which is exactly what the replaced screen did, and exactly why they have no
 * validator.
 */
export function stepAllowsForward(step: Step, form: SetupForm): boolean {
  return step === 'account' ? accountBlocker(form) === null : true
}

/**
 * Which stepper dot may be clicked.
 *
 * `furthest` is the high-water mark: going back does not lower it, so a user who
 * filled step 1, went to step 3 and pressed Back can still click step 2's dot.
 * It is never allowed to exceed the furthest step actually REACHED, so the
 * stepper cannot be used to skip the validation it exists to protect.
 */
export function canJumpTo(target: number, furthest: number, lastIndex: number): boolean {
  if (target < 0 || target > lastIndex) return false
  return target <= furthest
}
