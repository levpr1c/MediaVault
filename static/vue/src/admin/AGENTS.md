# AGENTS.md — Vue Admin Panel (static/vue/src/admin/)

Дочерний документ static/vue/AGENTS.md (сборка/vitest/e2e — там). Панель: доступ (users+roles), DB-инструменты, API-ключи, плагины, дашборд, ping-тесты.

## OVERVIEW
SPA на `/admin`, template admin.html (standalone), контейнер #mv-admin-app, свой Vite-билд (es, БЕЗ Tailwind — ручные CSS-переменные style.css «Do not remove»). ~5.5k LOC, все views lazy-loaded. i18n общий ../i18n.

## STRUCTURE
```
src/admin/
├── admin.ts            # createApp(AdminApp) + Pinia + i18n + router → #mv-admin-app
├── AdminApp.vue        # скелет + nav + themeWave-колбэк
├── router.ts           # фабрика createAdminRouter(history) — тесты подсовывают memory history
├── style.css           # :root токены, без Tailwind
├── composables/        # useSSE 105 · useECharts 33 · usePingTest 429 · fx/{ripple 71, tilt 207, countUp 150}
├── stores/useAdminStore.ts  # ЕДИНСТВЕННЫЙ Pinia-store (setup-style)
└── views/              # 6 SFC
```

## ROUTING
`createWebHistory('/admin/')`; `/` → `/dashboard`. Маршруты: /dashboard, /access, /database, /api-keys, /plugins, /ping — все lazy.

## VIEWS
| Файл | LOC | Наполнение |
|------|-----|-----------|
| AccessView.vue | 1308 | CRUD пользователей + роли/права (8 perms); переименован из UsersView |
| PingTest.vue | 1146 | multi-step SSE health-check источников, SVG progress-bar с катана-скосом |
| DatabaseView.vue | 1096 | 13 DB-инструментов: export/import, thumb-regen через SSE, rehash, дубликаты, scan progress |
| DashboardView.vue | 918 | KPI tilt+countUp, 6 ECharts, recent activity из mtime |
| ApiKeysView.vue | 639 | creds 5 сайтов + plugin schema-driven creds, keyring/plain toggle |
| PluginsView.vue | 394 | toggle-таблица, НЕ оптимистичная (только на 200) |

## STATE & API
- useAdminStore: users CRUD, settings, metrics/history/recentActivity, loadDashboard (3 параллельных fetch); тонкие fetchJson/mutateJson бросают Error → view показывает toast.
- Панель ходит во МНОЖЕСТВО роутеров: misc.py (/api/settings, theme, credential_status, set_credential_backend, pick_folder, mount-check), admin.py (users*, dashboard, plugins(+toggle), scan_folder), admin_vue.py (sources + SSE source-test), realtime.py (SSE scan-progress), db_mgmt.py (regenerate_thumbnails*, rehash, export/import_db), dedup.py.

## ANTI-PATTERNS
- Views 37–59% объёма — scoped CSS; SFC >1000 строк ≠ сложная логика.
- Per-source if/elif backend admin_vue зеркалится шаговой логикой usePingTest.ts (429 LOC, state-machine+UI вместе) — новый источник = правка в обоих местах.
- Нет общего компонентного слоя — дублирующиеся модалки/toast/табличные стили в 6 views.
- ApiKeysView/PluginsView/PingTest ходят в сеть напрямую fetch() в обход store-обёрток.
