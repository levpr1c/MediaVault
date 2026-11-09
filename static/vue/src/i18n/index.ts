import { watch } from 'vue'
import { createI18n } from 'vue-i18n'
/* ─── WHY ONLY ONE LOCALE IS EAGER ───────────────────────────────────────────
   `en.json` (40 694 B) + `ru.json` (58 337 B) used to be static imports, so BOTH
   shipped in EVERY one of the five SPA bundles and every user paid for the
   language they were not in (~141 KB of JSON, duplicated per build). Now the
   fallback locale below is the only eager one; the other arrives as its own
   lazy chunk, keyed on the language the SHELL already rendered
   (`document.documentElement.lang`, set by the backend from settings) and on
   every later switch of `i18n.global.locale` — which is the one hook that
   catches all of them, because the header, both admin/mediavault shells, the
   portal and settings each assign `locale.value` directly.

   THE CONTRACT IS UNCHANGED: same default export, same `createI18n(...)`
   options shape, same `locale` ref, same DOM `languageChanged` CustomEvent
   (dispatched by the components, never here).

   SYNCHRONY, STATED PLAINLY: a static `import` is the only way to have the
   active locale's strings on the very first render, and a lazy `import()`
   cannot replace it — so a NON-default locale paints one round-trip of English
   before its own strings land. That is why `fallbackLocale` stays explicit
   (`'en'`: a known language, never raw `key.path` output). The default locale
   is unaffected: it is still synchronous. A top-level `await` would hide the
   gap but make a failed chunk 404 boot to a blank page instead of English,
   which is the worse failure. */
import en from './locales/en.json'

export type AppLocale = 'en' | 'ru'
export type LocaleMessages = Record<string, unknown>

/** Also the eager one, and the explicit `fallbackLocale` (see above). */
const DEFAULT_LOCALE: AppLocale = 'en'

const LOADERS: Record<AppLocale, () => Promise<{ default: LocaleMessages }>> = {
  en: () => import('./locales/en.json'),
  ru: () => import('./locales/ru.json'),
}

/** Shell `lang` → a locale we ship. Anything else keeps vue-i18n's fallback. */
export function normalizeLocale(raw: string | null | undefined): AppLocale | null {
  const tag = (raw ?? '').trim().toLowerCase()
  if (!tag) return null
  const base = tag.split(/[-_]/)[0] ?? ''
  return base === 'ru' || base === 'en' ? base : null
}

const shellLocale = normalizeLocale(document.documentElement.lang)

/**
 * Единый i18n-инстанс для Vue-компонентов.
 * Локаль берётся из <html lang="..."> (backend рендерит по settings),
 * fallback — 'en'. В админ-бандле (T6) и в основном (T9) используется
 * один и тот же инстанс, чтобы переводы жили в одном месте.
 */
/* The non-eager locale enters `messages` as an EMPTY declaration, never as a
   bundled copy: that keeps the message schema (and therefore the `locale` ref,
   which is `'en' | 'ru'` at every call site) exactly as wide as it was when
   both JSONs were static imports, while the strings themselves arrive from
   `loadLocaleMessages()`. Until they do, an empty `ru` message set resolves
   through the explicit `fallbackLocale` above — English, not raw key paths. */
const i18n = createI18n({
  legacy: false,
  locale: shellLocale ?? DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages: { en, ru: {} },
})

/** In-flight/settled loads, so a locale is fetched at most once per page. */
const loaded = new Map<AppLocale, Promise<void>>()

/**
 * Fetch one locale's messages and install them into the shared instance.
 * Idempotent and safe to call from anywhere; callers inside a test that needs
 * the strings synchronously should await it (a `locale.value = 'ru'` assignment
 * only QUEUES this load, because `import()` always resolves asynchronously).
 */
export function loadLocaleMessages(locale: AppLocale): Promise<void> {
  const cached = loaded.get(locale)
  if (cached) return cached
  const pending = LOADERS[locale]()
    .then((mod) => {
      i18n.global.setLocaleMessage(locale, mod.default as never)
    })
    .catch(() => {
      // Offline / chunk 404: the explicit fallback locale still renders a
      // real language, so the page never shows raw key paths.
      loaded.delete(locale)
    })
  loaded.set(locale, pending)
  return pending
}

// Cold load of a non-default shell locale. The default is already here.
if (shellLocale && shellLocale !== DEFAULT_LOCALE) void loadLocaleMessages(shellLocale)

// Every switch path (`locale.value = next`) funnels through the same ref, so
// one watcher covers the header, both shells, the portal and settings.
watch(i18n.global.locale, (next) => {
  const target = normalizeLocale(String(next))
  if (target && target !== DEFAULT_LOCALE) void loadLocaleMessages(target)
})

export default i18n
