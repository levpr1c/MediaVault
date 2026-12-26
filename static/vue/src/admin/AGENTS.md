# Admin SPA (`static/vue/src/admin/`)

- Точка входа `src/admin/admin.ts`; единая сборка `vite.config.ts` (`BUILD_STEP=apps`); отдельного `vite.admin.config.ts` больше нет.
- Стили — только `src/admin/style.css`; цвета берутся из `src/shared/theme/theme.css` (`--th-*`), локальные имена токенов только алиасят `--th-*`. Свои цветовые литералы и токены других сборок сюда не переносить; палитру менять в `theme.css`.
- Роутер: `DashboardView`, `AccessView`, `ApiKeysView`, `DatabaseView`, `PingTest`, `TrashView`; графики — `echarts` (`useECharts.ts`).
- Секретные/системные экраны: доступ пользователей, API-ключи, БД/миграции/бэкапы, тест источников, корзина; права проверяются на backend (`require_permission`), UI только скрывает.
- `setupHappyDom.ts` и `MotionPluginWiring` — общие для всех сборок; не дублировать MotionPlugin в admin.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Не хардкодить секреты/API-ключи в тексте/логах; не отключать подтверждения опасных операций (drop/cleanup) без backend-гейта.
- Не использовать токены/классы mediavault в admin CSS.
- Не возвращать удалённые Plugin Manager экраны/endpoints (`/api/admin/plugins*`).
