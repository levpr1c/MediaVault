# Admin SPA (`static/vue/src/admin/`)

**30 код-файлов / 8195 LOC** (29 `.ts`/`.vue` = 7369 LOC, плюс `admin/style.css` 826). Страница плагинов (`views/PluginsView.vue` + маршрут `/plugins` + ключи `admin.plugins.*`) удалена 2026-11-04, а в pass 2c удалён и её бэкенд: `GET /api/admin/plugins`, `POST /api/admin/plugins/{name}/toggle` и `GET /api/admin/plugin-credentials` больше не существуют (404) вместе с плагинной системой — менеджер плагинов в проде всегда был `None`, так что первый из них до этого всегда отвечал `{"plugins": []}`. Теперь `git ls-files` равен `find`, поскольку дерево закоммичено; до 2026-10-16 файл `composables/useDownloadMatrix.ts` (84 строки) был не в git и исключался из этого замера. Раскладка: 5 вьюх, 7 компонентов, 12 композаблов (3 из них под `composables/fx/`), 1 хранилище, 1 util, 3 корневых `.ts`/`.vue`, 1 таблица стилей. Своя сборка (`vite.admin.config.ts` -> `dist/admin/assets/admin.{js,css}`), отдаётся через `templates/admin.html`. Вход `admin.ts` (14 строк): `createApp(AdminApp)` -> `createPinia()` -> общий `i18n` -> router -> `MotionPlugin` -> `mount('#mv-admin-app')` (`:14`). Шелл `AdminApp.vue` (385): навигация сайдбаром + `BrandWordmark` + `<RouterView/>` + `<NotifyHost/>`. Хранилище `useAdminStore` (`defineStore('admin')`). Пара с бэкендом: `routes/admin.py` + `routes/admin_vue.py`.

## ТОКЕНЫ: `admin/style.css`, и только этот файл

**В этой сборке нет Tailwind, нет `tailwind.config.*`, нет `@theme`, нет `postcss.config.*`.** Слой токенов сделан вручную и живёт в `src/admin/style.css`: `:root` на `:23-48` = **24 переменные**, среди них `--accent:#64b5f6` (`:30`), `--radius:8px` (`:46`), `--font:'Medeo Sans',sans-serif` (`:47`); только-цветовое переопределение `[data-theme="light"]` начинается с `:54`. Комментарий `Do not remove.` над `:root` — ТЕХНИЧЕСКИЙ, не украшение: вьюхи сами-ссылаются на собственный токен как `var(--x, fallback)`, поэтому отсутствующий `--x` становится ЦИКЛИЧЕСКИМ `var()` -> гарантированно-невалидным -> всё объявление выбрасывается (прозрачный фон, рамка 0px). Тёмная — базовый `:root`; светлая — опциональная, объявлена ПОСЛЕ, та же специфичность, решает порядок в исходнике. Никогда `prefers-color-scheme` здесь.

Admin НЕ переносим с остальными сборками: `--accent #64b5f6` совпадает с mediavault и settings, но НЕ с порталом (`#6366f1`) и НЕ с content-mgmt (`f59e0b`); admin использует `--text`/`--text2`, как остальные, тогда как портал — `--fg`/`--fg-dim`. Не считай, что имя токена разрулится в этой таблице стилей, потому что разрулится в другой.

## РОУТЕР: 5 маршрутов + 1 редирект

`router.ts` — ФАБРИКА: `createAdminRouter(history = createWebHistory('/admin/'))` (`:8`), чтобы тесты инжектили `createMemoryHistory()`; `export default` — инстанциированный роутер. Все компоненты ленивые `() => import(...)`. Ни один маршрут ни в одном приложении не имеет поля `meta` (включая гарды).

| Путь | name | Вьюха | LOC |
|---|---|---|---|
| `/` | - | redirect -> `/dashboard` (`:14`) | - |
| `/dashboard` | `dashboard` | `DashboardView.vue` | 920 |
| `/access` | `access` | `AccessView.vue` | 916 |
| `/database` | `database` | `DatabaseView.vue` | 563 |
| `/api-keys` | `api-keys` | `ApiKeysView.vue` | 639 |
| `/ping` | `ping-test` | `PingTest.vue` | 917 |

## ГДЕ СМОТРЕТЬ

| Задача | Расположение |
|---|---|
| KPI дашборда (ECharts) | `DashboardView.vue` + `useECharts.ts`, `fx/countUp.ts` |
| Пользователи / роли / deployments | `AccessView.vue` -> `useUserPerms.ts`, `useRolePresets.ts`, `UserAddModal.vue` 69, `DeploymentSelector.vue` 147 |
| Экспорт/импорт/очистка/реген/рехеш БД | `DatabaseView.vue` -> `useDbTools.ts`, `useRegenThumbnails.ts`, `useRehash.ts`, `useDownloadMatrix.ts`, `DuplicatesModal.vue` 173 |
| Превью `sample_<md5>` → оригинал с сайта | `DatabaseView.vue` (тул `find_samples` в сетке) -> `useDbTools.ts` (`kind: 'samples'`) -> `SamplesModal.vue` 405: слева файл на диске + метаданные из БД, справа лениво подгруженный (`GET /api/samples/{id}/original`) оригинал с тегами API, кнопка замены в строке |
| Ping / тестирование источников | `PingTest.vue` -> `usePingTest.ts` 429, `useSourceTestProgress.ts`, `useSSE.ts` 105, `SourceTestBar.vue` 214 (владеет SVG-геометрией) |
| Превью | `FileViewerModal.vue` 260 — тонкая обёртка над `shared/viewer/ComicViewer.vue` |
| Карточки vault | `VaultCard.vue` 201, `VaultBadge.vue` 115 |
| Общий fetch | `useAdminStore.ts:3` импортирует `requestJson as fetchJson` + `mutateJson` из `src/shared/api.ts`; `VaultBadge.vue:11` импортирует `requestJson` напрямую |

`utils/hasPerm.ts` реэкспортирует `@/shared/perms` (канон). FX: `composables/fx/{countUp,ripple,tilt}.ts` (150/71/207). `fx/ripple.ts` — почти копия волны из `content-mgmt/` — папки РАЗЛИЧАЮТСЯ, не считай их синхронными. Every компонент — осознанный шов разбивки из монолитной вьюхи.

## ОДНА ПОВЕРХНОСТЬ: `.adm-*` (2026-11-25)

Пять вьюх несли пять копий одного и того же кадра: `padding: 28px 32px; height: 100%;
overflow-y: auto`, свой радиус карточки (14 / 12 / 10), два кегля заголовка и два пустых
состояния. Теперь источник один — блок `.adm-*` в `admin/style.css`:

| Класс | Что задаёт |
|---|---|
| `.adm-page` | рамка страницы: `padding: 24px`, колонка с `gap: 16px`, БЕЗ своего скролла |
| `.adm-head` + `.adm-title` | строка заголовка: h1 20px/600 слева, действия справа, `flex-wrap` |
| `.db-card, .adm-card` | карточка: радиус 12, padding 16, одна рамка (`.db-card` — алиас: его держат Trash и VaultCard) |
| `.db-card-title, .adm-card-title` | заголовок панели: 12px, uppercase, `letter-spacing .06em`, `--text2` |
| `.adm-table` | таблица: th 11px uppercase, td 10/12, hairline снизу |
| `.adm-empty` | пустое состояние: 24px, по центру, без курсива |
| `.adm-scroll-x` | таблица скроллится ВНУТРИ коробки, страница — никогда |

**`.admin-main` — единственный скроллер.** Вьюхи больше не ставят себе `height:100%;
overflow-y:auto`; второй скролл давал две полосы и уезжающую шапку на телефоне.

**Телефон (≤720px):** шапка навигации — горизонтальная ЛЕНТА с `overflow-x:auto`,
активный пункт подкручивается в видимую зону (`revealActiveNavItem` в `AdminApp.vue`);
бренд-подпись скрыта; все кнопки ≥44×44. Таблицы Access и Trash на телефоне
СКЛАДЫВАЮТСЯ в записи (thead скрыт, каждая строка — блок), поэтому кнопки действий
видны без бокового свайпа; таблица Ping (`table-layout: fixed`, 5 колонок) остаётся
таблицей и скроллится внутри `.pt-table-wrap`.

**Удалено как мёртвое:** `GET /api/admin/plugin-credentials` (404 с pass 2c) больше не
дёргается из `ApiKeysView` — вместе с ним ушла карточка плагинов, которая не могла
отрисоваться (схема всегда пустая). Инструмент `remove_duplicates` убран из
`useDbTools`: он открывал ТО ЖЕ окно, что `find_duplicates` (`kind: 'findDup'`), то есть
был вторым названием одного действия. Осталось 14 инструментов в 5 подписанных группах.

## СОГЛАШЕНИЯ

- Логика пермишенов `AccessView` зеркалит бэкендовский `normalize_permissions` (`routes/admin.py:38`). Меняй обе в одном коммите.
- Операции БД ходят через `useDbTools` / `useRegenThumbnails` / `useRehash` / `useDownloadMatrix`. Никакого инлайн-`fetch` в `DatabaseView`.
- Split ping — трёхсторонний: `PingTest` владеет потоком SSE, `SourceTestBar` — геометрией SVG, `useSourceTestProgress` — состоянием прогресса.
- `FileViewerModal` остаётся обёрткой. Никогда не отфоркивай логику читалки из `shared/viewer/ComicViewer.vue`.
- Роутер остаётся плоским: новые страницы — записи верхнего уровня в `createAdminRouter`. Переходы между SPA — ПОЛНАЯ ЗАГРУЗКА СТРАНИЦЫ, никогда клиент-роутерная ссылка.

## АНТИ-ПАТТЕРНЫ

- Никаких Tailwind-классов и никакой utility-CSS в этой сборке. Используй только токены `:root` из `src/admin/style.css`; никогда не импортируй ради значения токена стилевой файл другого SPA.
- Не вливай обратно в `AccessView` CRUD пользователей, редактор пермишенов или пикер deployments, и не дублируй разруливание в `DatabaseView`. Не клади SVG-математику в `PingTest`.
- НЕ добавляй новую обёртку `fetchJson`/`mutateJson`: `useAdminStore` уже реэкспортирует `src/shared/api.ts`; старая заметка «консолидируй при касании» выполнена.
- Не добавляй `meta:` к маршрутам — ни одно приложение это не использует.
- Не используй `static/vue/admin.html` как dev-цель. Это ЕДИНСТВЕННЫЙ устаревший mount id в дереве: `admin.html:9` — `id="admin-app"`, тогда как `admin.ts:14` монтирует `#mv-admin-app`, поэтому страница не может стартовать. `mediavault.html`, `content-mgmt.html`, `settings.html` и `portal.html` все проверены как СОВПАДАЮЩИЕ со своими входами — не «чинь» их.
- Не добавляй npm-зависимость без явного одобрения пользователя.
