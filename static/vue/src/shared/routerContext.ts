import { getCurrentInstance } from 'vue'
import type { Router } from 'vue-router'

/**
 * `useRouterMaybe` — the router if one is installed, `null` otherwise.
 *
 * ── WHY NOT `useRouter()` ────────────────────────────────────────────────────
 * `useRouter()` is `inject(routerKey)!`: with no router installed it emits a Vue
 * "injection not found" warning and hands back `undefined`, which callers then
 * dereference. Several of this repo's suites mount gallery / content-mgmt
 * components WITHOUT a router (the pager's geometry and CSS suites do), and a
 * warning per mount is noise that hides real ones.
 *
 * `$router` on the app's global properties is the documented public surface
 * vue-router itself writes on install, so reading it here is not a private API
 * grab — and asking for it is a question with a legitimate `null` answer.
 *
 * ── WHY THE ROUTE IS READ OFF THE ROUTER, NOT CAPTURED ───────────────────────
 * `$route` hands back `currentRoute.value` at the moment of access; holding that
 * object means holding a stale route after the next navigation. Every caller
 * here reads `router.currentRoute.value.query` inside a getter, which stays
 * reactive because `currentRoute` is a ref.
 */
export function useRouterMaybe(): Router | null {
  const instance = getCurrentInstance()
  if (instance === null) return null
  const router = instance.appContext.config.globalProperties.$router as Router | undefined
  return router ?? null
}
