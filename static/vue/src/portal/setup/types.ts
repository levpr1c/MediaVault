/**
 * Domain types for the first-run setup wizard.
 *
 * Ported from `/home/mediavault/Projects/setup-mockup/src/core/types.ts` with two
 * changes only: the credential source id is a named type (it was inline) and the
 * wire shape gained nothing — because the mockup deliberately mirrored
 * MediaVault's `POST /setup` body (src/app/routes/misc.py), so the payload drops
 * into this shape without a rename.
 */

/** The three steps, in order. The ids double as the progress-bar segment keys. */
export const STEPS = ['account', 'deployment', 'media'] as const
export type Step = (typeof STEPS)[number]

export type Deployment = 'personal' | 'public'
export type Theme = 'dark' | 'light'
export type Language = 'en' | 'ru'

/** Effects level 3 is the portal's default (`data-effects-level` on <html>). */
export type EffectsLevel = 0 | 1 | 2 | 3
export const EFFECTS_LEVELS: readonly EffectsLevel[] = [3, 2, 1, 0]

/**
 * The five tag sources a credential can belong to. Closed union because the
 * backend schema is (`_SETUP_PER_SITE_KEYS` in misc.py): rule34 [uid, key] ·
 * danbooru [login, key] · nhentai [key] · ehentai [key] · joyreactor
 * [username, password].
 */
export type CredentialSourceId = 'rule34' | 'danbooru' | 'nhentai' | 'ehentai' | 'joyreactor'

/** `Record<source, Record<field, value>>` — the state, not the schema. */
export type Credentials = Record<CredentialSourceId, Record<string, string>>

/** Everything the wizard collects. One object, never split across components. */
export interface SetupForm {
  username: string
  password: string
  confirmPassword: string
  deployment: Deployment
  mediaDir: string
  theme: Theme
  language: Language
  effectsLevel: EffectsLevel
}

/** Why the forward button on step 1 is blocked. `null` means it may proceed. */
export type AccountBlocker = 'username' | 'passwordShort' | 'mismatch'

/** What went wrong on the wire, as a code; the view turns it into a sentence. */
export type SubmitError = '' | 'username_taken' | 'invalid_input' | 'already_setup' | 'server'

/**
 * The wire shape — written out, not derived, so the contract is visible in one
 * place and a spec can pin it. These are exactly the keys the backend reads.
 */
export interface SetupPayload {
  username: string
  password: string
  deployment: Deployment
  media_dir: string
  theme: Theme
  effects_level: EffectsLevel
  lang: Language
  credentials: Record<string, Record<string, string>>
}
