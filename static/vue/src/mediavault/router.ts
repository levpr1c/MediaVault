import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'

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
  return createRouter({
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
}

export default createMediaVaultRouter()
