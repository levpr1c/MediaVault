import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory('/admin-vue/'),
  routes: [
    {
      path: '/',
      redirect: '/ping',
    },
    {
      path: '/ping',
      name: 'ping-test',
      component: () => import('./views/PingTest.vue'),
    },
  ],
})

export default router
