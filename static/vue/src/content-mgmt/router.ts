import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'

/**
 * Фабрика роутера — история инжектится снаружи, чтобы тесты могли
 * подсунуть createMemoryHistory(), а боевое приложение использует
 * createWebHistory('/content-mgmt/') — SPA живёт на /content-mgmt
 * (B4 держит backend-рендер shell с 200, чтобы deep-ссылки работали).
 *
 * Deep-link `/search?site=nhentai` → SearchView сам читает route.query.site
 * и преселектит источник (F5, мигрированный ContentSearch).
 */
export function createContentMgmtRouter(history: RouterHistory = createWebHistory('/content-mgmt/')) {
  return createRouter({
    history,
    routes: [
      {
        path: '/',
        redirect: '/tags',
      },
      {
        path: '/tags',
        name: 'tags',
        // Легаси deep-links из base.html/home.html/admin.py:303 живут и после F6 (pages.py отдаёт shell).
        alias: '/tags-manage',
        component: () => import('./views/TagManagerView.vue'),
      },
      {
        path: '/tag-categories',
        name: 'tag-categories',
        alias: '/tags-group',
        component: () => import('./views/TagCategoriesView.vue'),
      },
      {
        path: '/tag-aliases',
        name: 'tag-aliases',
        component: () => import('./views/TagAliasesView.vue'),
      },
      {
        path: '/comics',
        name: 'comics',
        alias: '/comics-edit',
        component: () => import('./views/ComicsEditorView.vue'),
      },
      {
        path: '/tagfetch',
        name: 'tagfetch',
        component: () => import('./views/TagFetchView.vue'),
      },
      {
        path: '/tagfetch/manual',
        name: 'tagfetch-manual',
        component: () => import('./views/TagFetchManualView.vue'),
      },
      {
        path: '/tagfetch/auto',
        name: 'tagfetch-auto',
        component: () => import('./views/TagFetchAutoView.vue'),
      },
    ],
  })
}

export default createContentMgmtRouter()
