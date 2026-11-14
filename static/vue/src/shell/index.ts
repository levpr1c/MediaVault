/**
 * Shell bundle — what is LEFT of the twelve legacy vanilla-JS modules the
 * authenticated HTML shells used to load as separate `<script src="/static/legacy/…">`
 * tags.
 *
 * WHY IT IS THIS SMALL. Ten of the twelve were page modules for the three
 * template-only pages (`templates/base.html` and its only three extenders:
 * `shared/popular_tags.html`, `tagfetch/auto.html`, `tagfetch/manual.html`).
 * Those pages are DELETED (owner, 2026-11-15: «популярные теги УДАЛЯЕМ, шаблона
 * УДАЛЯЕМ -> портируем на ts vue»): the popular-tags page was an anonymous leak
 * with no inbound link, and both tagfetch screens were already covered by the
 * content-mgmt SPA portal at `/content-mgmt/tagfetch`. With `base.html` gone,
 * NOTHING extends it and no template loads `dist/lightbox.js`, so the
 * `data-action` dispatcher (`actions.ts`), the `window.Shared` toolkit
 * (`utils.ts`), the tagfetch API/UI globals (`tagfetchApi.ts`, `tagfetch.ts`,
 * `mvApi.ts`, `galleryTags.ts`, `auto.ts`, `autoFetchButtons.ts`, `manualV2.ts`)
 * and the page switch (`init.ts`) had no consumer left.
 *
 * WHAT SURVIVES, AND WHAT EACH WAS FOR:
 *   · `logger.ts`     — defines `window.MV_LOGGER`; `bootConfig.ts` warns
 *     through it when the JSON block is unparsable.
 *   · `bootConfig.ts` — turns the `#mv-boot-config` JSON block into
 *     `window.CONFIG`.
 *
 * ⚠ THIS FILE NOW HAS NO IMPORTER IN ANY BUILD. Its only one was
 * `src/main.ts` (the `BUILD_STEP=lightbox` step), deleted 2026-11-15 with
 * `templates/base.html` — the only page that ever emitted `#mv-boot-config` and
 * the only one that loaded `dist/lightbox.js`. The two SPA-side readers went the
 * same day: `components/Lightbox.vue` now derives `isAdmin` from the mount
 * element's `data-role` and `composables/useMediaUrl.ts` no longer appends a
 * `&cb=` suffix, because both reads saw `undefined` on every SPA page and always
 * had. So `window.CONFIG` currently has ZERO writers and ZERO readers in
 * production, and the file survives only because `ShellBundle.test.ts` imports it
 * directly and `tests/test_csp_policy.py` deliberately keeps a boot block legal
 * (re-adding one is allowed to be a decision, not an accident). Delete this file,
 * `logger.ts` and `bootConfig.ts` together if that decision is dropped — nothing
 * else references them.
 *
 * ORDER IS STILL THE CONTRACT for as long as the pair exists: `bootConfig.ts`
 * must precede anything that reads `window.CONFIG`, and `logger.ts` must precede
 * `bootConfig.ts`.
 *
 * `boot.ts` + `csrfFetch.ts` are deliberately NOT imported here. They are the
 * separate CLASSIC entry `prepaint.ts` → `/static/dist/shell/boot.js`, which
 * every surviving shell loads in `<head>` before the first paint. See
 * `static/vue/vite.config.ts` and `static_cache.py:UNAUTHENTICATED_STATIC_FILES`.
 */
import './logger'
import './bootConfig'
