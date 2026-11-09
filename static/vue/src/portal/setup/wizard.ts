/**
 * The wizard store: one reactive object, one set of actions, no DOM fetching.
 *
 * Ported from `setup-mockup/src/store/setup.ts`. The mockup's store ended at
 * `payload()` because it had no backend; here the same object also owns the
 * `POST /setup` call, so the payload a spec reads back is the payload that goes
 * on the wire (one function, `submit()`, and no second body built anywhere else).
 *
 * Everything the three steps collect lives in a SINGLE `form` object that
 * outlives every step. That is what makes "Back from step 2 must not lose what
 * was typed on step 1" true by construction rather than by remembering to lift
 * state in and out of a component on the way out.
 *
 * The three behaviours worth checking, because each is a place a wizard is most
 * likely to quietly flatter itself:
 *
 *  1. The stepper cannot skip validation. `furthest` is a high-water mark that
 *     only ever rises, so going back does not lose the right to jump forward
 *     again — and it never rises past a step whose validator did not pass.
 *  2. Theme, language and effects level apply the moment they are clicked, not
 *     on Finish. The page repaints under the user's finger, which is the whole
 *     point of step 2.
 *  3. Finish runs the SAME validator as the forward button (`accountBlocker`),
 *     so the error a user sees does not depend on which path they took to
 *     reach it.
 */
import { computed, inject, provide, reactive, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue'

import { accountBlocker, canJumpTo, stepAllowsForward } from './steps'
import {
  STEPS,
  type AccountBlocker,
  type Credentials,
  type Deployment,
  type EffectsLevel,
  type Language,
  type SetupForm,
  type SetupPayload,
  type Step,
  type SubmitError,
  type Theme,
} from './types'

const LAST_INDEX = STEPS.length - 1

/** The replaced screen's redirect delay, kept: the success panel stays readable. */
export const SUCCESS_REDIRECT_MS = 600

/** The portal's theme key — the same one `PortalToolbar.vue` writes. */
const THEME_KEY = 'mv-theme'

/** A fresh credential map, per the backend schema in misc.py. */
function emptyCredentials(): Credentials {
  return {
    rule34: { uid: '', key: '' },
    danbooru: { login: '', key: '' },
    nhentai: { key: '' },
    ehentai: { key: '' },
    joyreactor: { username: '', password: '' },
  }
}

/** `<html data-effects-level>`, else 3 (the level the shell rendered). */
function initialEffectsLevel(): EffectsLevel {
  const raw = document.documentElement.dataset.effectsLevel
  const parsed = raw === undefined ? NaN : Number(raw)
  return parsed === 0 || parsed === 1 || parsed === 2 || parsed === 3 ? parsed : 3
}

/** The persisted theme wins, so step 2 opens on the value the page renders. */
function initialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_KEY)
    if (stored === 'dark' || stored === 'light') return stored
  } catch {
    /* private mode — fall through to the attribute the server rendered */
  }
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

export interface SetupWizard {
  readonly form: SetupForm
  readonly credentials: Credentials
  readonly stepIndex: Ref<number>
  readonly step: ComputedRef<Step>
  readonly furthest: Ref<number>
  readonly blocker: ComputedRef<AccountBlocker | null>
  readonly forwardDisabled: ComputedRef<boolean>
  readonly showPassword: Ref<boolean>
  readonly otherSourcesOpen: Ref<boolean>
  readonly finished: Ref<boolean>
  readonly pending: Ref<boolean>
  readonly submitError: Ref<SubmitError>
  readonly showErrors: Ref<boolean>
  readonly direction: Ref<'forward' | 'backward'>
  readonly theme: ComputedRef<Theme>
  readonly language: ComputedRef<Language>
  readonly effectsLevel: ComputedRef<EffectsLevel>
  next: () => boolean
  back: () => void
  jumpTo: (index: number) => boolean
  setDeployment: (value: Deployment) => void
  setTheme: (value: Theme) => void
  setLanguage: (value: Language) => void
  setEffectsLevel: (value: EffectsLevel) => void
  togglePassword: () => void
  toggleOtherSources: () => void
  clearError: () => void
  markTouched: () => void
  finish: () => Promise<boolean>
  skipMedia: () => Promise<boolean>
  payload: () => SetupPayload
  dispose: () => void
}

/**
 * Build an independent wizard.
 *
 * `provideWizard()` is the singleton the screen uses; this factory exists so the
 * specs get isolation. Two tests that both navigate to step 3 would otherwise
 * share one `furthest` and one `form`, and every assertion after the first would
 * depend on the order tests happen to run in.
 */
export function createSetupWizard(initialLanguage: Language = 'en'): SetupWizard {
  const form = reactive<SetupForm>({
    username: '',
    password: '',
    confirmPassword: '',
    deployment: 'personal',
    mediaDir: '',
    theme: initialTheme(),
    language: initialLanguage,
    effectsLevel: initialEffectsLevel(),
  })

  const credentials = reactive<Credentials>(emptyCredentials())

  const stepIndex = ref(0)
  const furthest = ref(0)
  const direction = ref<'forward' | 'backward'>('forward')
  const showPassword = ref(false)
  const otherSourcesOpen = ref(false)
  const finished = ref(false)
  const pending = ref(false)
  const submitError = ref<SubmitError>('')
  /**
   * The one pending navigation this module can create.
   *
   * The success screen is shown for 600 ms before `/login`, and that timer used
   * to be fire-and-forget. It outlived the wizard: the
   * `portal.test.ts > shows username_taken error on 400` case failed because a
   * PREVIOUS test's redirect fired inside it (the location stub is shared), and
   * in the app the same timer navigates a user who has already left the page.
   * So the id is kept and `dispose()` clears it — `SetupApp` calls it on unmount.
   */
  let redirectTimer: number | undefined
  /**
   * Set by the shell when the user TRIES to leave an invalid step (Enter on a
   * step whose forward button is disabled). It turns the step's own error on, so
   * the attempt produces a reason instead of silence — the button can be
   * disabled, but a key press still deserves an answer.
   */
  const showErrors = ref(false)

  const step = computed<Step>(() => STEPS[stepIndex.value] ?? 'account')
  const blocker = computed<AccountBlocker | null>(() => accountBlocker(form))
  const forwardDisabled = computed<boolean>(() => pending.value || !stepAllowsForward(step.value, form))

  function reach(index: number): void {
    stepIndex.value = index
    showErrors.value = false
    if (index > furthest.value) furthest.value = index
  }

  function next(): boolean {
    if (forwardDisabled.value) return false
    direction.value = 'forward'
    if (stepIndex.value >= LAST_INDEX) return false
    reach(stepIndex.value + 1)
    return true
  }

  function back(): void {
    direction.value = 'backward'
    if (stepIndex.value === 0) return
    reach(stepIndex.value - 1)
  }

  function jumpTo(index: number): boolean {
    if (!canJumpTo(index, furthest.value, LAST_INDEX)) return false
    direction.value = index > stepIndex.value ? 'forward' : 'backward'
    reach(index)
    return true
  }

  /**
   * `form.theme` is written here and nowhere else, and the three places that
   * read it — `data-theme`, `localStorage`, the payload — are all updated in
   * this function, so none of them can drift from the others.
   */
  function applyTheme(value: Theme): void {
    form.theme = value
    document.documentElement.dataset.theme = value
    try {
      window.localStorage.setItem(THEME_KEY, value)
    } catch {
      /* private mode — the attribute is already applied */
    }
    void fetch('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: value }),
    }).catch(() => {
      /* fire-and-forget: a failed save must not block the switch */
    })
  }

  /**
   * The store is the single writer of the language: `form.language`, `<html
   * lang>`, the `mediavault_lang` cookie and the `languageChanged` event all move
   * here. vue-i18n's own `locale` mirrors `form.language` from the shell's
   * watcher, so a component never assigns it.
   */
  function applyLanguage(value: Language): void {
    form.language = value
    document.documentElement.lang = value
    try {
      window.localStorage.setItem('mediavault_lang', value)
    } catch {
      /* private mode — the cookie still works */
    }
    document.cookie = `mediavault_lang=${value};path=/;max-age=31536000`
    document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: value } }))
  }

  /** The effects level is a set of real attributes on <html>; the CSS reads them. */
  function applyEffectsLevel(value: EffectsLevel): void {
    form.effectsLevel = value
    document.documentElement.dataset.effectsLevel = String(value)
    document.documentElement.dataset.threeBg = value >= 3 ? '1' : '0'
    if (value <= 1) document.documentElement.dataset.noEffects = ''
    else delete document.documentElement.dataset.noEffects
    document.cookie = `mv-effects-level=${value};path=/;max-age=31536000`
  }

  /** Exactly the body `POST /setup` reads, per misc.py's setup handler. */
  function payload(): SetupPayload {
    const cleaned: Record<string, Record<string, string>> = {}
    for (const [source, fields] of Object.entries(credentials)) {
      const nonEmpty: Record<string, string> = {}
      for (const [key, value] of Object.entries(fields)) {
        const trimmed = value.trim()
        if (trimmed.length > 0) nonEmpty[key] = trimmed
      }
      if (Object.keys(nonEmpty).length > 0) cleaned[source] = nonEmpty
    }
    return {
      username: form.username.trim(),
      password: form.password,
      deployment: form.deployment,
      media_dir: form.mediaDir.trim(),
      theme: form.theme,
      effects_level: form.effectsLevel,
      lang: form.language,
      credentials: cleaned,
    }
  }

  /**
   * The one place the wizard talks to the server.
   *
   * Contract (misc.py): 200 `{ok:true, redirect:'/login'}` · 400
   * `{error: username_taken | invalid_input}` · 404 `{error: already_setup}`.
   * A 400/404 is reported as a code and the user stays where they are — only a
   * successful create moves them on.
   */
  async function submit(): Promise<boolean> {
    if (pending.value || finished.value) return false
    submitError.value = ''
    pending.value = true
    try {
      const res = await fetch('/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()),
      })
      if (res.ok) {
        finished.value = true
        redirectTimer = window.setTimeout(() => {
          window.location.href = '/login'
        }, SUCCESS_REDIRECT_MS)
        return true
      }
      if (res.status === 404) {
        submitError.value = 'already_setup'
        return false
      }
      if (res.status === 400) {
        const data = (await res.json()) as { error?: string }
        submitError.value = data.error === 'username_taken' ? 'username_taken' : 'invalid_input'
        return false
      }
      submitError.value = 'server'
      return false
    } catch {
      submitError.value = 'server'
      return false
    } finally {
      pending.value = false
    }
  }

  /**
   * Finish: the SAME validator as the forward button. A blocked account sends
   * the wizard back to step 1 — which is only honest because step 1 now renders
   * the specific reason (`blocker`) rather than nothing at all.
   */
  async function finish(): Promise<boolean> {
    submitError.value = ''
    if (!stepAllowsForward('account', form)) {
      direction.value = 'backward'
      reach(0)
      return false
    }
    return submit()
  }

  /**
   * Skip on step 3: finish with an empty media directory and no credentials.
   *
   * It CLEARS them rather than merely ignoring them, so the payload a spec reads
   * back is the payload that would have been sent — a wizard that skipped but
   * still held half-typed keys in its state would be reporting something the
   * user never agreed to.
   */
  async function skipMedia(): Promise<boolean> {
    form.mediaDir = ''
    for (const fields of Object.values(credentials)) {
      for (const key of Object.keys(fields)) {
        fields[key] = ''
      }
    }
    return finish()
  }

  return {
    form,
    credentials,
    stepIndex,
    step,
    furthest,
    blocker,
    forwardDisabled,
    showPassword,
    otherSourcesOpen,
    finished,
    pending,
    submitError,
    showErrors,
    direction,
    theme: computed(() => form.theme),
    language: computed(() => form.language),
    effectsLevel: computed(() => form.effectsLevel),
    next,
    back,
    jumpTo,
    setDeployment: (value: Deployment): void => {
      form.deployment = value
    },
    setTheme: applyTheme,
    setLanguage: applyLanguage,
    setEffectsLevel: applyEffectsLevel,
    togglePassword: (): void => {
      showPassword.value = !showPassword.value
    },
    toggleOtherSources: (): void => {
      otherSourcesOpen.value = !otherSourcesOpen.value
    },
    clearError: (): void => {
      submitError.value = ''
    },
    markTouched: (): void => {
      showErrors.value = true
    },
    finish,
    skipMedia,
    payload,
    /** Cancel the pending `/login` redirect. Called when the wizard unmounts. */
    dispose: (): void => {
      if (redirectTimer !== undefined) {
        window.clearTimeout(redirectTimer)
        redirectTimer = undefined
      }
    },
  }
}

const WIZARD_KEY: InjectionKey<SetupWizard> = Symbol('portal-setup-wizard')

/**
 * Own the wizard.
 *
 * `SetupApp.vue` creates ONE instance and provides it; every step reads it back
 * with `useWizard()`. The alternative — a module-level singleton — is wrong
 * twice over: the components that need it do not declare that they need it, and
 * (because the instance survives the mount) a second `mount(SetupApp)` in a test
 * inherits the first one's step index and typed values.
 */
export function provideWizard(initialLanguage: Language = 'en'): SetupWizard {
  const wizard = createSetupWizard(initialLanguage)
  provide(WIZARD_KEY, wizard)
  return wizard
}

export function useWizard(): SetupWizard {
  const wizard = inject(WIZARD_KEY)
  if (wizard === undefined) {
    throw new Error('useWizard() called outside of the wizard tree — wrap it in <SetupApp>')
  }
  return wizard
}
