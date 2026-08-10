# AGENTS.md — Vue Admin Panel (`static/vue/src/admin/`)

Дочерний документ `static/vue/AGENTS.md` (сборка, vitest, e2e — там). Панель админа: users, DB-инструменты, API-ключи, плагины, дашборд, ping-тесты.

## OVERVIEW
- 3-й Vue-маунт-таргет (`#mv-admin-app`), отдельный SPA на `/admin` — НЕ наследует `base.html`, без legacy JS, рендерит `templates/admin.html`.
- Свой Vite-билд (`vite.admin.config.ts`, ES-формат, NO Tailwind — ручные CSS-переменные в `style.css`).
- `~5000+ LOC` в 6 views, всё lazy-loaded. i18n — общий `../i18n` (vue-i18n, делится с settings-приложением).

## STRUCTURE
```
src/admin/
├── admin.ts            # createApp(AdminApp) + Pinia + i18n + router → mount('#mv-admin-app')
├── AdminApp.vue        # скелет + nav + themeWave-колбэк (fetch POST /api/theme)
├── router.ts           # фабрика createAdminRouter(history) — тесты подсовывают memory history
├── style.css           # ручные CSS-переменные, без Tailwind
├── composables/        # useSSE.ts, useECharts.ts, usePingTest.ts (429 LOC)
│   └── fx/             # визуальные эффекты: ripple, themeWave, tilt, countUp
├── stores/useAdminStore.ts  # ЕДИНСТВЕННЫЙ Pinia-store
└── views/              # 6 SFC (см. таблицу)
```

## ROUTING
`createWebHistory('/admin/')`; `/` → redirect `/dashboard`. Маршруты: `/dashboard`, `/users`, `/database`, `/api-keys`, `/plugins`, `/ping` — все `() => import()` lazy. Тесты инжектят `createMemoryHistory()` через фабрику.

## VIEWS
| Файл | LOC (style %) | Наполнение |
|------|--------------|-----------|
| `DashboardView.vue` | 863 (37%) | KPI-карточки tilt+countUp, 6 ECharts (requests/latency/errors/sources/devices/downloads), recent activity из mtime |
| `UsersView.vue` | 705 (54%) | CRUD-модалки пользователей, toast на ошибки |
| `DatabaseView.vue` | 1155 (39%) | 13 DB-инструментов: export/import, thumbnail regen через SSE, rehash, find duplicates, scan progress |
| `ApiKeysView.vue` | 696 (46%) | creds rule34/danbooru/nhentai/ehentai/joyreactor + plugin schema-driven creds, keyring/plain backend toggle |
| `PluginsView.vue` | 457 (59%) | toggle-таблица, НЕ-оптимистичный (строка меняется только на 200) |
| `PingTest.vue` | 1146 (55%) | multi-step SSE health-check источников, SVG progress-bar с катана-скосом, раскрываемые шаги |

## COMPOSABLES
- `fx/ripple.ts` — клик-рипл на `[data-ripple]`.
- `fx/themeWave.ts` — View Transitions API, круговое раскрытие темы.
- `fx/tilt.ts` — 3D-наклон под курсор + spotlight, общий rAF-цикл.
- `fx/countUp.ts` — счётчики через IntersectionObserver.
- `useSSE.ts` — EventSource (GET) + fetch/ReadableStream (POST), без авто-reconnect.
- `useECharts.ts` — init/setOption/ResizeObserver/dispose.
- `usePingTest.ts` — state-machine теста источников (выбор источников/тестов, runner).

## STATE (Pinia)
`stores/useAdminStore.ts` — единственный store (setup-style, `defineStore('admin')`): users CRUD, settings, metrics/history/recentActivity, `loadDashboard` (3 параллельных fetch), тонкие `fetchJson`/`mutateJson`-обёртки. Мутации бросают Error → view показывает toast. ⚠ Рутовый `static/vue/AGENTS.md` когда-то писал «no Pinia» — для admin это НЕВЕРНО, Pinia используется.

## API INTEGRATION
Панель ходит в МНОЖЕСТВО роутеров, не только admin_vue.py:
| Endpoint | Backend router |
|----------|---------------|
| `/api/settings`, `/api/theme` | misc.py |
| `/api/admin/users*`, `/api/admin/metrics(+history)`, `/api/admin/dashboard`, `/api/admin/plugins(+toggle)`, `/api/scan_folder` | admin.py |
| `/api/admin-vue/sources`, SSE `/api/admin-vue/source-test` | admin_vue.py |
| SSE `/api/scan-progress` | realtime.py |
| `/api/regenerate_thumbnails(/stream)`, `/api/cancel_regen`, `/api/generate_missing_thumbnails`, `/api/rehash(+progress)`, `/api/export_db`, `/api/import_db` | db_mgmt.py |
| `/api/clear_*`, `/api/delete_all`, `/api/clear_all`, `/api/deduplicate`, `/api/find-duplicates`, `/api/remove-duplicates` | db_mgmt.py / dedup.py |
| `/api/credential_status`, `/api/set_credential_backend`, `/api/admin/plugin-credentials`, `/api/pick_folder`, `/api/mount-check` | misc.py / admin.py |

## ANTI-PATTERNS
- **Views 37-59% — scoped CSS**: PingTest 641/1146, DatabaseView 461/1155 — SFC >1000 строк НЕ значит сложная логика; это в основном стили.
- **Per-source if/elif в backend** `admin_vue.py` зеркалится per-source шаговой логикой в `usePingTest.ts` — при добавлении источника править нужно оба места.
- **Нет общего компонентного слоя** — 6 views с дублирующимися модалками/toast/табличными стилями.
- **Дублирование fetch-обёрток**: store имеет `fetchJson`/`mutateJson`, но ApiKeysView/PluginsView/PingTest ходят в сеть напрямую `fetch()`.
- **usePingTest.ts 429 LOC** — state-machine + UI-логика в одном composable.
