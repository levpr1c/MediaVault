<script setup lang="ts">
import { RouterView, RouterLink, useRoute } from 'vue-router'

const route = useRoute()

const navItems = [
  { path: '/ping', label: 'Ping Test', icon: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z' },
]
</script>

<template>
  <div class="admin-shell">
    <!-- Sidebar -->
    <aside class="admin-sidebar">
      <div class="admin-brand">
        <svg class="admin-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
          <polyline points="22 4 12 14.01 9 11.01" />
        </svg>
        <span class="admin-brand-text">MediaVault</span>
      </div>

      <nav class="admin-nav">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="admin-nav-item"
          :class="{ 'admin-nav-item--active': route.path === item.path }"
        >
          <svg class="admin-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path :d="item.icon" />
          </svg>
          <span class="admin-nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="admin-sidebar-footer">
        <a href="/admin" class="admin-back-link">
          <svg class="admin-back-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
          <span>Legacy Admin</span>
        </a>
      </div>
    </aside>

    <!-- Main content -->
    <main class="admin-main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* ─── Layout ─── */
.admin-shell {
  display: flex;
  height: 100vh;
  background: #121212;
  color: #e0e0e0;
  font-family: 'IBM Plex Sans', sans-serif;
}

/* ─── Sidebar ─── */
.admin-sidebar {
  width: 220px;
  min-width: 220px;
  background: #1a1a1a;
  border-right: 1px solid #2a2a2a;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}

.admin-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 20px 18px;
  border-bottom: 1px solid #2a2a2a;
}

.admin-brand-icon {
  width: 22px;
  height: 22px;
  color: #64b5f6;
  flex-shrink: 0;
}

.admin-brand-text {
  font-size: 16px;
  font-weight: 700;
  color: #e0e0e0;
}

/* ─── Navigation ─── */
.admin-nav {
  flex: 1;
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.admin-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  color: #999;
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.15s ease;
}

.admin-nav-item:hover {
  background: #2a2a2a;
  color: #e0e0e0;
}

.admin-nav-item--active {
  background: rgba(100, 181, 246, 0.12);
  color: #64b5f6;
}

.admin-nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.admin-nav-label {
  white-space: nowrap;
}

/* ─── Sidebar footer ─── */
.admin-sidebar-footer {
  padding: 12px 8px;
  border-top: 1px solid #2a2a2a;
}

.admin-back-link {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  color: #777;
  text-decoration: none;
  font-size: 13px;
  transition: all 0.15s ease;
}

.admin-back-link:hover {
  background: #2a2a2a;
  color: #ef5350;
}

.admin-back-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

/* ─── Main content ─── */
.admin-main {
  flex: 1;
  overflow-y: auto;
  position: relative;
}
</style>
