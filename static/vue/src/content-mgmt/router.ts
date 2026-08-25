import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'

/**
 * Фабрика роутера — история инжектится снаружи, чтобы тесты могли
 * подсунуть createMemoryHistory(), а боевое приложение использует
 * createWebHistory('/content-mgmt/') — SPA живёт на /content-mgmt.
 *
 * NO legacy aliases — old paths (/tags-manage, /tags-group, /comics-edit)
 * are removed. Backend pages.py still serves the shell for deep-links.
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
        component: () => import('./views/TagManagerView.vue'),
      },
      {
        path: '/tag-categories',
        name: 'tag-categories',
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
        component: () => import('./views/ComicsEditorView.vue'),
      },
      {
        path: '/comics/wizard',
        name: 'comics-wizard',
        component: () => import('./views/ComicsWizardView.vue'),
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
