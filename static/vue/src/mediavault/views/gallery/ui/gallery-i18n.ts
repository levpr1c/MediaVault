// The gallery's one `t()`.
//
// ── WHY NOT `useI18n()` ───────────────────────────────────────────────────────
// Because it would turn ~20 green suites red without changing one byte of
// behaviour. Every gallery suite mounts its component with
// `global: { plugins: [pinia] }` and nothing else, and vue-i18n's `useI18n()`
// throws `Need to install with app.use function` when the plugin is absent from
// the app under test — so a composer obtained inside `setup()` is a hard
// dependency the test harness does not satisfy.
//
// `i18n.global` is the SAME instance `mediavault.ts` installs with `app.use(i18n)`
// (`src/i18n/index.ts` is a single shared instance for all six builds), so the
// runtime behaviour is identical: same locale, same messages, same fallback chain.
// It also tracks locale changes when read inside a render or a `computed`, for the
// same reason a composer would — `t()` reads the composer's own `locale` ref.
//
// This is the shared instance and not a local catalogue on purpose: keys live in
// `i18n/locales/{en,ru}.json` under `mv.gallery`, next to the ones this gallery
// already inherits, and both files are held to identical key sets by
// `__tests__/i18nGalleryParity.test.ts`.
import i18n from '@/i18n'

/** Named-interpolation values (`{n}`, `{count}`, `{label}`, …). */
export type GalleryNamed = Readonly<Record<string, unknown>>

export function t(key: string, named?: GalleryNamed): string {
  return named === undefined ? i18n.global.t(key) : i18n.global.t(key, named)
}
