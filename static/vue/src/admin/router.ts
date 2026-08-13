import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'

/**
 * Фабрика роутера — история инжектится снаружи, чтобы тесты могли
 * подсунуть createMemoryHistory(), а боевое приложение использует
 * createWebHistory('/admin/') — SPA живёт на /admin (T15).
 */
export function createAdminRouter(history: RouterHistory = createWebHistory('/admin/')) {
  return createRouter({
    history,
    routes: [
      {
        path: '/',
        redirect: '/dashboard',
      },
      {
        path: '/dashboard',
        name: 'dashboard',
        // Заглушка — наполняется в T8
        component: () => import('./views/DashboardView.vue'),
      },
      {
        path: '/users',
        name: 'users',
        // Заглушка — наполняется в T7
        component: () => import('./views/UsersView.vue'),
      },
      {
        path: '/database',
        name: 'database',
        // Плейсхолдер — наполняется в W3/W4
        component: () => import('./views/DatabaseView.vue'),
      },
      {
        path: '/api-keys',
        name: 'api-keys',
        // Плейсхолдер — наполняется в W3/W4
        component: () => import('./views/ApiKeysView.vue'),
      },
      {
        path: '/plugins',
        name: 'plugins',
        // Плейсхолдер — наполняется в W3/W4
        component: () => import('./views/PluginsView.vue'),
      },
      {
        path: '/ping',
        name: 'ping-test',
        component: () => import('./views/PingTest.vue'),
      },
      {
        path: '/settings',
        name: 'settings',
        component: () => import('./views/SettingsView.vue'),
      },
    ],
  })
}

export default createAdminRouter()
