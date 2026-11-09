import { createRouter, createWebHistory, type RouterHistory, type RouteLocationNormalized } from 'vue-router'
import { can, readShellPerms } from '@/shared/perms'

/**
 * Фабрика роутера — история инжектится снаружи, чтобы тесты могли
 * подсунуть createMemoryHistory(), а боевое приложение использует
 * createWebHistory('/mediavault/') — SPA живёт на /mediavault/ (D1:
 * поиск переехал из CM на /mediavault/search).
 *
 * Роуты: '/' → каталог, 'search' → поиск (SearchView), 'comics/:id' → ридер.
 * 'comics/' → каталог (глубокий deep-link /mediavault/comics/ стабилен:
 * URL не переписывается на '/'). Имя роуту НЕ даём — 'catalog' занято '/' (vue-router 4
 * запрещает дубликаты name).
 */
export function createMediaVaultRouter(history: RouterHistory = createWebHistory('/mediavault/')) {
  const router = createRouter({
    history,
    routes: [
      {
        path: '/',
        name: 'catalog',
        // Наполняется в F3
        component: () => import('./views/ComicsCatalogView.vue'),
      },
      {
        path: '/comics/',
        component: () => import('./views/ComicsCatalogView.vue'),
      },
      {
        path: '/comics/:id',
        name: 'reader',
        // Наполняется в F3
        component: () => import('./views/ComicReaderView.vue'),
      },
      {
        path: '/search',
        name: 'search',
        component: () => import('./views/search/SearchView.vue'),
      },
      {
        // Search v2 — «что нового по тегу». BESIDE `/search`, never a replacement:
        // `/search` asks the LOCAL library and opens local files, this asks the
        // SOURCES and opens their pages. The shell is `/mediavault/new`
        // (`src/app/routes/pages.py`), same `mediavault.html` as `/search`.
        path: '/new',
        name: 'new',
        component: () => import('./views/new/NewSearchView.vue'),
      },
      {
        // Canonical gallery address: `/mediavault/gallery` (owner, 2026-11-08).
        // One address, no migration aliases: `/gallery-v2` and `/gallery-vue` are
        // removed here AND in `routes/pages.py` — the owner asked for no
        // compatibility layer, so a stale link is a 404, not a redirect.
        path: '/gallery',
        name: 'gallery',
        component: () => import('./views/gallery/GalleryView.vue'),
      },
    ],
  })

  router.beforeEach(authorizeRoute)
  return router
}

/**
 * Permission each MediaVault route needs, mirroring the SERVER gate in
 * `src/app/routes/pages.py` (`require_permission('view' | 'comics' | 'search')`).
 *
 * A plain table instead of `meta:` on the route records, because no router in this
 * repository uses `meta` — one mechanism per concern.
 */
const ROUTE_PERMS: Readonly<Record<string, string>> = {
  catalog: 'view',
  reader: 'comics',
  search: 'search',
  new: 'search',
  gallery: 'view',
}

function permFor(to: RouteLocationNormalized): string | null {
  if (to.name && typeof to.name === 'string' && to.name in ROUTE_PERMS) return ROUTE_PERMS[to.name]!
  // The unnamed `/comics/` deep link renders the catalog, so it needs `view`; the
  // reader's own deep links are matched by name above.
  if (to.path === '/comics/') return 'view'
  return null
}

/**
 * Route-level guard — UX ONLY. The server stays the authority.
 *
 * `pages.py` already refused to render a shell the role may not use, so this can only
 * fire on a client-side navigation inside a shell the server DID serve. Its job is to
 * keep the reader on a page it can actually use instead of navigating into a screen
 * whose every request would 403.
 *
 * Do NOT "strengthen" this into the only defence: it runs in the browser, it can be
 * skipped by disabling JS, and the data it reads (`data-role` / `data-permissions` on
 * `#app`) is rendered per request by the server. Any change here must keep
 * `require_permission` in `src/app/routes/` as the thing that actually enforces.
 *
 * Two deliberate non-redirects:
 *   - `unknown` shell payload → allow. We do not know the role yet, and the server
 *     already authorised the request that produced this document.
 *   - a denied `view` → allow. `view` is the permission that guards the catalog, which
 *     is where every other redirect lands; bouncing again would loop.
 */
function authorizeRoute(to: RouteLocationNormalized): true | { path: string } {
  const perm = permFor(to)
  if (perm === null) return true
  const snapshot = readShellPerms()
  if (snapshot.state === 'unknown') return true
  if (can(snapshot, perm)) return true
  if (perm === 'view') return true
  return { path: '/' }
}

export default createMediaVaultRouter()
