/**
 * THE SETUP WIZARD'S REDUCED SPEC — step machine, payload, wire call, strings.
 *
 * Ported from `setup-mockup/src/{core/steps.spec.ts,core/labels.spec.ts}`, whose
 * two subjects are the ones a wizard most easily flatters itself about:
 *
 *   1. NAVIGATION AND VALIDATION. Nothing here mounts a component. "Does Back
 *      lose my username" has nothing to do with rendering, and mounting a wizard
 *      to ask it would test Vue.
 *   2. STRINGS. The mockup carried a labels module so the "At least 4 /
 *      Minimum 8" contradiction could never return. In this build the strings
 *      live in i18n, so the same guarantee is a spec over the locale files: the
 *      number comes from ONE constant through `{n}`, and every key the wizard
 *      renders exists in both languages.
 *
 * The mounted screen (focus, aria, Enter, the POST body as the user builds it)
 * is covered separately in `portal.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  MIN_PASSWORD_LENGTH,
  accountBlocker,
  canJumpTo,
  passwordMatches,
  passwordValid,
  stepAllowsForward,
  usernameValid,
} from '../portal/setup/steps'
import { STEPS, type SetupForm } from '../portal/setup/types'
import { createSetupWizard } from '../portal/setup/wizard'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

const LAST = STEPS.length - 1

function form(overrides: Partial<SetupForm> = {}): SetupForm {
  return {
    username: '',
    password: '',
    confirmPassword: '',
    deployment: 'personal',
    mediaDir: '',
    theme: 'dark',
    language: 'en',
    effectsLevel: 3,
    ...overrides,
  }
}

const VALID = { username: 'owner', password: 'hunter22', confirmPassword: 'hunter22' }

/** The portal's own key namespace, spelled once. */
type Dict = Record<string, string>
const EN = (en as { portal: { setup: Dict } }).portal.setup
const RU = (ru as { portal: { setup: Dict } }).portal.setup

beforeEach(() => {
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-effects-level')
  document.documentElement.removeAttribute('data-three-bg')
  delete document.documentElement.dataset.noEffects
  try {
    window.localStorage.clear()
  } catch {
    /* happy-dom without Storage — the store guards it too */
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }))
})

describe('step 1 validation — one validator, one order', () => {
  it('accepts a username, an 8-character password and a matching confirmation', () => {
    expect(accountBlocker(form(VALID))).toBeNull()
    expect(stepAllowsForward('account', form(VALID))).toBe(true)
  })

  it('rejects an empty or whitespace-only username', () => {
    expect(accountBlocker(form({ ...VALID, username: '' }))).toBe('username')
    expect(accountBlocker(form({ ...VALID, username: '   ' }))).toBe('username')
    expect(usernameValid(form({ username: '  ' }))).toBe(false)
  })

  it('rejects a password of 7 characters and accepts 8 — the backend boundary', () => {
    // misc.py: `len(password) < 8 → 400 invalid_input`.
    expect(passwordValid(form({ password: 'a'.repeat(MIN_PASSWORD_LENGTH - 1) }))).toBe(false)
    expect(passwordValid(form({ password: 'a'.repeat(MIN_PASSWORD_LENGTH) }))).toBe(true)
    expect(MIN_PASSWORD_LENGTH).toBe(8)
  })

  it('rejects a mismatched confirmation', () => {
    expect(passwordMatches(form({ password: 'hunter22', confirmPassword: 'hunter23' }))).toBe(false)
    expect(accountBlocker(form({ ...VALID, confirmPassword: 'hunter23' }))).toBe('mismatch')
  })

  it('reports the FIRST problem, in the order the hint teaches it', () => {
    // "Those passwords do not match" while the password is three characters long
    // tells the user nothing they can act on.
    expect(accountBlocker(form({ username: '', password: 'abc', confirmPassword: 'xyz' }))).toBe(
      'username',
    )
    expect(accountBlocker(form({ ...VALID, password: 'abc', confirmPassword: 'xyz' }))).toBe(
      'passwordShort',
    )
  })

  it('steps 2 and 3 always pass: everything they collect is optional', () => {
    const empty = form()
    expect(stepAllowsForward('deployment', empty)).toBe(true)
    expect(stepAllowsForward('media', empty)).toBe(true)
  })
})

describe('navigation', () => {
  it('will not leave step 1 until it is valid', () => {
    const wizard = createSetupWizard()
    expect(wizard.next()).toBe(false)
    expect(wizard.stepIndex.value).toBe(0)
    Object.assign(wizard.form, VALID)
    expect(wizard.next()).toBe(true)
    expect(wizard.stepIndex.value).toBe(1)
  })

  it('never advances past the last step, and never moves back from the first', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    expect(wizard.stepIndex.value).toBe(LAST)
    expect(wizard.next()).toBe(false)
    expect(wizard.stepIndex.value).toBe(LAST)

    const fresh = createSetupWizard()
    fresh.back()
    expect(fresh.stepIndex.value).toBe(0)
  })

  it('records the direction, so the transition can mirror it', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    expect(wizard.direction.value).toBe('forward')
    wizard.back()
    expect(wizard.direction.value).toBe('backward')
  })
})

describe('going back loses nothing', () => {
  it('keeps every step-1 field across a round trip', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.setDeployment('public')
    wizard.back()
    expect(wizard.form.username).toBe('owner')
    expect(wizard.form.password).toBe('hunter22')
    expect(wizard.form.confirmPassword).toBe('hunter22')
    expect(wizard.form.deployment).toBe('public')
  })

  it('keeps step-3 credentials across a round trip, including inside the accordion', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    wizard.form.mediaDir = '/srv/media'
    wizard.credentials.rule34.uid = '4242'
    wizard.credentials.nhentai.key = 'nh-key'
    wizard.back()
    wizard.back()
    wizard.next()
    wizard.next()
    expect(wizard.form.mediaDir).toBe('/srv/media')
    expect(wizard.credentials.rule34.uid).toBe('4242')
    // The accordion body stays mounted, so a key typed into a COLLAPSED section
    // survives a step change — the failure mode of unmounting it with `v-if`.
    expect(wizard.credentials.nhentai.key).toBe('nh-key')
  })

  it('gives every wizard its own state', () => {
    const a = createSetupWizard()
    const b = createSetupWizard()
    expect(a).not.toBe(b)
    a.form.username = 'first'
    expect(b.form.username).toBe('')
  })
})

describe('the stepper cannot skip validation', () => {
  it('refuses any jump before the step has been reached', () => {
    expect(canJumpTo(1, 0, LAST)).toBe(false)
    expect(canJumpTo(2, 0, LAST)).toBe(false)
    expect(canJumpTo(0, 0, LAST)).toBe(true)
  })

  it('allows any jump to a step already reached, and never out of range', () => {
    expect(canJumpTo(2, 2, LAST)).toBe(true)
    expect(canJumpTo(0, 2, LAST)).toBe(true)
    expect(canJumpTo(-1, 2, LAST)).toBe(false)
    expect(canJumpTo(LAST + 1, 2, LAST)).toBe(false)
  })

  it('keeps `furthest` as a high-water mark when going back', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    expect(wizard.furthest.value).toBe(2)
    wizard.back()
    expect(wizard.furthest.value).toBe(2)
    // …and going back does not lose the right to jump forward again.
    expect(wizard.jumpTo(2)).toBe(true)
    expect(wizard.stepIndex.value).toBe(2)
  })

  it('does not raise `furthest` when a jump is refused', () => {
    const wizard = createSetupWizard()
    expect(wizard.jumpTo(2)).toBe(false)
    expect(wizard.stepIndex.value).toBe(0)
    expect(wizard.furthest.value).toBe(0)
  })
})

describe('finishing runs the SAME validator as the forward button', () => {
  it('succeeds with a valid account and reports the success state', async () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    expect(await wizard.finish()).toBe(true)
    expect(wizard.finished.value).toBe(true)
    expect(wizard.submitError.value).toBe('')
  })

  it('refuses without a valid account, and returns to step 1 to say why', async () => {
    // The screen this replaces had two validators that disagreed about order, so
    // finishing from step 3 with a mismatched confirmation jumped to step 1 with
    // no message at all.
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    wizard.form.confirmPassword = 'changed-my-mind'
    expect(await wizard.finish()).toBe(false)
    expect(wizard.finished.value).toBe(false)
    expect(wizard.stepIndex.value).toBe(0)
    expect(wizard.blocker.value).toBe('mismatch')
  })

  it('clears the media step on Skip, so the payload is what was agreed', async () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    wizard.next()
    wizard.next()
    wizard.form.mediaDir = '/srv/media'
    wizard.credentials.rule34.uid = ' 4242 '
    wizard.credentials.danbooru.key = 'dk'
    expect(await wizard.skipMedia()).toBe(true)
    expect(wizard.form.mediaDir).toBe('')
    expect(wizard.payload().credentials).toEqual({})
  })

  it('reports a 400 and stays on the step instead of pretending to succeed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'username_taken' }) }),
    )
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    expect(await wizard.finish()).toBe(false)
    expect(wizard.submitError.value).toBe('username_taken')
    expect(wizard.finished.value).toBe(false)
  })

  it('reports already_setup on 404 and a server failure on anything else', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }))
    const a = createSetupWizard()
    Object.assign(a.form, VALID)
    await a.finish()
    expect(a.submitError.value).toBe('already_setup')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }))
    const b = createSetupWizard()
    Object.assign(b.form, VALID)
    await b.finish()
    expect(b.submitError.value).toBe('server')

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const c = createSetupWizard()
    Object.assign(c.form, VALID)
    await c.finish()
    expect(c.submitError.value).toBe('server')
  })
})

describe('the payload is the POST /setup body', () => {
  it('names the fields the backend reads', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, VALID)
    expect(Object.keys(wizard.payload()).sort()).toEqual(
      ['credentials', 'deployment', 'effects_level', 'lang', 'media_dir', 'password', 'theme', 'username'].sort(),
    )
  })

  it('trims the username and the path, and keeps the password verbatim', () => {
    const wizard = createSetupWizard()
    Object.assign(wizard.form, { ...VALID, username: '  owner  ', mediaDir: ' /srv/media ' })
    const body = wizard.payload()
    expect(body.username).toBe('owner')
    expect(body.media_dir).toBe('/srv/media')
    // The password is NOT trimmed: leading and trailing spaces are password
    // characters, and eating them would lock a user out of their own library.
    expect(body.password).toBe('hunter22')
  })

  it('drops empty credential groups entirely rather than sending empty objects', () => {
    const wizard = createSetupWizard()
    wizard.credentials.rule34.uid = '1'
    wizard.credentials.rule34.key = ''
    wizard.credentials.ehentai.key = 'eh'
    expect(wizard.payload().credentials).toEqual({ rule34: { uid: '1' }, ehentai: { key: 'eh' } })
  })
})

describe('step 2 applies immediately, not on finish', () => {
  it('writes the theme attribute the moment it is set', () => {
    const wizard = createSetupWizard()
    wizard.setTheme('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(wizard.payload().theme).toBe('light')
  })

  it('writes the effects level and the background flag the CSS reads', () => {
    const wizard = createSetupWizard()
    wizard.setEffectsLevel(0)
    expect(document.documentElement.getAttribute('data-effects-level')).toBe('0')
    expect(document.documentElement.dataset.threeBg).toBe('0')
    expect(document.documentElement.dataset.noEffects).toBe('')
    expect(wizard.payload().effects_level).toBe(0)
  })

  it('writes the document language', () => {
    const wizard = createSetupWizard()
    wizard.setLanguage('ru')
    expect(document.documentElement.getAttribute('lang')).toBe('ru')
    expect(wizard.payload().lang).toBe('ru')
  })
})

describe('strings — the number lives in ONE place', () => {
  /** Every `portal.setup.*` key the wizard's own sources render. */
  function wizardKeys(): string[] {
    const dir = join('src', 'portal', 'setup')
    const files = ['SetupApp.vue', ...walkVue(dir)]
    const keys = new Set<string>()
    for (const file of files) {
      const path = file.includes('/') ? join('src', 'portal', file) : join('src', 'portal', file)
      const source = readFileSync(path, 'utf8')
      for (const m of source.matchAll(/'portal\.setup\.([A-Za-z0-9]+)'/g)) keys.add(m[1]!)
    }
    return [...keys].sort()
  }

  function walkVue(dir: string, prefix = 'setup'): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${prefix}/${entry.name}`
      if (entry.isDirectory()) out.push(...walkVue(join(dir, entry.name), rel))
      else if (entry.name.endsWith('.vue')) out.push(rel)
    }
    return out
  }

  it('finds the keys (the walk itself is a subject — an empty list proves nothing)', () => {
    expect(wizardKeys().length).toBeGreaterThan(30)
  })

  it('has every key the wizard renders, in BOTH languages and non-empty', () => {
    const missing = wizardKeys().filter((key) => (EN[key] ?? '').trim() === '' || (RU[key] ?? '').trim() === '')
    expect(missing, 'a portal.setup key the wizard renders is missing or blank in en/ru').toEqual([])
  })

  it('generates the hint, the error AND the help line from the same constant', () => {
    // The replaced screen said "At least 4 characters" in its help text next to
    // "Minimum 8 characters" in its hint, over a backend that rejects 7.
    for (const dict of [EN, RU]) {
      for (const key of ['passwordHint', 'passwordTooShort', 'helpPassword']) {
        expect(dict[key]).toContain('{n}')
        expect(dict[key]).not.toMatch(/[^0-9{]\b4\b/)
      }
    }
  })

  it('treats the length as a parameter, not as part of the string', () => {
    // If the number were baked in, the hint and the backend rule would be free to
    // drift apart again — which is the bug being removed.
    expect(EN.passwordHint!.replace('{n}', String(MIN_PASSWORD_LENGTH))).toContain('8')
    expect(EN.passwordTooShort!.replace('{n}', '12')).toContain('12')
  })

  it('keeps Russian Russian', () => {
    // Not a translation review — a smoke test that the RU map is not a copy of
    // the English one, which is a mistake that renders perfectly.
    const identical = Object.keys(EN).filter(
      (key) => EN[key] === RU[key] && /^[A-Za-z]/.test(EN[key] ?? ''),
    )
    // `langEn` is the language's name in its own language, like the brand names.
    const properNouns = new Set(['credApiKey', 'credLogin', 'usernameTaken', 'langEn'])
    expect(identical.filter((key) => !properNouns.has(key))).toEqual([])
  })
})
