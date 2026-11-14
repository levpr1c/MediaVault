# Фронтенд

Два поколения кода: **Vue 3** (новое) и **legacy vanilla JS** (старое).

## Vue 3 — `static/vue/`

| Компонент | Путь | Описание |
|---|---|---|
| **Lightbox** | `static/vue/src/components/Lightbox*.vue` | Полноэкранный просмотр: Shell/Panel/Toolbar/Gallery/Manga |
| **ContentSearch** | `static/vue/src/components/ContentSearch.vue` | Поиск контента из интернета |
| **Admin** | `static/vue/src/admin/` | Vue admin panel (страницы на `/admin`, API `/api/admin-vue/*`) |
| **MediaVault SPA** | `static/vue/src/mediavault/` | Галерея `/mediavault/`: router/store/hooks/views |
| **Content-mgmt SPA** | `static/vue/src/content-mgmt/` | Тегирование и комиксы на `/content-mgmt/` (см. ниже) |
| **Portal** | `static/vue/src/portal/` | Login / Home / Setup (`LoginApp`, `HomeApp`, `SetupApp`) — три шаблона, один билд |
| **Settings** | `static/vue/src/settings/` | Страница `/settings` — standalone-сборка `vite.settings.config.ts` (свой `settings.js` + `settings.css`, без lightbox/legacy) |
| **Entry** | `src/{admin,mediavault,content-mgmt,settings,portal}.ts` | по входу на SPA; лайтбокс монтируют сами входы через `mountLightbox()` (`src/main.ts` удалён 2026-11-15) |

Стек: Vue 3, Vue Router, @phosphor-icons/vue, @primeicons/vue, @yeger/vue-masonry-wall, Tailwind CSS v4. Dev: Vite, Vitest, Playwright, vue-tsc, TS 5.7.

Сборка (один `vite.config.ts`, два шага `BUILD_STEP` — `apps` и `shell`):

```bash
cd static/vue && bun run build     # → static/dist/: admin/ + mediavault/ + content-mgmt/ + settings/ + portal/ + shell/boot.js
```

## Content Management: архитектура

SPA `static/vue/src/content-mgmt/` разделена по слоям:

```
content-mgmt/
├── content-mgmt.ts        # точка входа
├── router.ts / stores/    # маршрутизация и состояние
├── api/                   # обёртки над /api/*
├── composables/           # переиспользуемая логика
│   ├── useAutoScan.ts, useComicsTagging.ts,
│   ├── useFileFilters.ts, useFolderTree.ts
│   └── fx/                # анимации (motion-v), все под prefers-reduced-motion
└── views/                 # страницы-роуты
    ├── TagManagerView.vue     # shell ~280 строк: раскладка + вкладки
    ├── ComicsEditorView.vue   # редактор комикса
    └── ...
```

**TagManagerView** больше не монолит: это shell, который собирает вкладки из `components/tabs/`:

| Файл | Роль |
|---|---|
| `views/TagManagerView.vue` (~282 строки) | shell: тулбар, выбор вкладки, общие данные |
| `components/tabs/TabSwitcher.vue` | переключатель вкладок |
| `components/tabs/FilesTab.vue` | вкладка файлов: фильтры, таблица, массовые операции |
| `components/tabs/ComicsTaggerTab.vue` | вкладка тегирования комиксов |
| `components/tabs/tab-types.ts` | типы вкладок |

Правило: новая функциональность вкладки живёт в её компоненте или в composable, shell только оркестрирует.

## Portal: namespacing стилей `.m3p-*`

Страницы входа и настройки (`login.html`, `setup.html`) используют Material 3 Expressive рестайл. Все его стили живут в `static/vue/src/portal/style.css` и **обязаны** быть в пространстве имён:

- классы — префикс `.m3p-` (`.m3p-card`, `.m3p-field`, ...)
- скоуп-обёртка `.m3p-scope`
- CSS-переменные — `--m3p-*` (`--m3p-accent`, `--m3p-r-panel`, ...)

Причина: `HomeApp` рендерится на той же странице, что и дропдаун аккаунта; неймспейс не даёт стилям login/setup протечь на домашнюю половину портала. Новые стили для login/setup добавлять только под `.m3p-*`; глобальные селекторы запрещены.

## Shell-скрипты — `static/vue/src/shell/`

Ванильного JS без сборщика в дереве больше НЕТ: `static/legacy/` удалён в `9a213de`, а его
выжившие модули были перенесены в TypeScript под `static/vue/src/shell/`, и собирается из них
теперь только `dist/shell/boot.js` (шаг `BUILD_STEP=shell`): `dist/lightbox.js` и его вход
`src/main.ts` удалены 2026-11-15 вместе с шагом `BUILD_STEP=lightbox`.

С 2026-11-15 из 16 файлов осталось 6, и это всё, что грузит хоть один шаблон:

- `prepaint.ts` → `dist/shell/boot.js` — единственный файл, который шаблоны подключают в `<head>`.
  Внутри `boot.ts` (тема / `effects_level` / уровень логов из cookie, трекинг скрытого таба) и
  `csrfFetch.ts` (подписанный double-submit: кука `csrf` → заголовок `X-CSRF-Token`).
- `index.ts` — импортирует ровно `logger.ts` и `bootConfig.ts` (последний превращает
  `#mv-boot-config` в `window.CONFIG`). Остальные десять модулей были страничными и ушли вместе с
  `templates/base.html`. С 2026-11-15 у `index.ts` нет ни одного сборочного импортёра (им был
  `src/main.ts`), и `window.CONFIG` больше никто не читает: `isAdmin` лайтбокс берёт из `data-role`
  на маунт-элементе, а `cacheBuster`-суффикс удалён.

Новый мутирующий вызов мимо `shared/api.ts` обязан отправить `X-CSRF-Token`, иначе 403 `csrf_failed`.

## Шаблоны (Jinja2) — `templates/`

9 шаблонов:

| Группа | Шаблоны |
|---|---|
| Admin | `admin.html` (Vue SPA) |
| Content-mgmt | `content-mgmt.html` (Vue SPA shell) |
| MediaVault | `mediavault.html` (Vue SPA shell) |
| Portal | `login.html`, `home.html`, `setup.html` |
| Settings | `settings.html` (Vue SPA) |
| Shared | `shared/macros.html` (только `extra_stylesheets`), `shared/csrf.html` |

`base.html` УДАЛЁН 2026-11-15 вместе с тремя страницами, которые его наследовали и
рендерились из шаблона без Vue-маунта: `shared/popular_tags.html`, `tagfetch/auto.html`,
`tagfetch/manual.html`. Причина — владелец: «популярные теги УДАЛЯЕМ, шаблона УДАЛЯЕМ ->
портируем на ts vue»; обе tagfetch-страницы уже были покрыты порталом content-mgmt
(`/content-mgmt/tagfetch`), а `/popular-tags` был единственным роутом без auth-зависимости
и ниоткуда не слинкован.

## CSS

Отдельных файлов CSS нет: `static/css/` удалён 2026-11-15 вместе с `base.html` (единственным
его потребителем), а каждая Vue-сборка несёт свой `style.css` (`src/<app>/style.css`), который
Vite собирает в `dist/<app>/assets/<app>.css`. Шрифты так же: `@fontsource/unbounded` +
npm-пакеты, инлайнятся в бандл.

## i18n

- Legacy: `_i18nData` (JS)
- Бэкенд: `LOCALE` dict в `src/app/i18n.py` (EN/RU)

## Мобильная адаптация

**Запрещено** использовать `window.innerWidth` в JS — скрытие элементов только через CSS media query (класс `.desktop-only`).

---

**Дальше:** [Тестирование](testing.md), [Конвенции](conventions.md).
