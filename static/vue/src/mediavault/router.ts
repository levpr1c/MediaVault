import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'

/**
 * Фабрика роутера — история инжектится снаружи, чтобы тесты могли
 * подсунуть createMemoryHistory(), а боевое приложение использует
 * createWebHistory('/mediavault/') — SPA живёт на /mediavault/ (D1:
 * поиск переехал из CM на /mediavault/search).
 *
 * Роуты: '/' → каталог, 'search' → поиск (SearchView), 'comics/:id' → ридер.
 * 'comics/' → редирект на '/' (старый base /mediavault/comics/ сохраняет
 * закладки вида /mediavault/comics/).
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
        redirect: '/',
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
    ],
  })
}

export default createMediaVaultRouter()
