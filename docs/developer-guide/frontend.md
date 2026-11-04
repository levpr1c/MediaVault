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
| **Entry** | `static/vue/src/main.ts` | Lightbox singleton + условные монтирования |

Стек: Vue 3, Vue Router, @phosphor-icons/vue, @primeicons/vue, @yeger/vue-masonry-wall, Tailwind CSS v4. Dev: Vite, Vitest, Playwright, vue-tsc, TS 5.7.

Сборка (6 независимых Vite-сборок):

```bash
cd static/vue && bun run build     # → static/dist/: lightbox.js + admin/ + mediavault/ + content-mgmt/ + settings/ + portal/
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

## Legacy JS — `static/legacy/`

Vanilla JS без сборщика. Директории:

- `shared/` — общий код (иконки `SiteIcons.getIcon()`, `_i18nData`)
- `content/` — галерея, комиксы, tagfetch-интерфейс
- `mediavault/` — основной интерфейс MV
- `tagfetch/` — интерфейс tagfetch

## Шаблоны (Jinja2) — `templates/`

14 шаблонов:

| Группа | Шаблоны |
|---|---|
| Admin | `admin.html` (Vue SPA) |
| Content-mgmt | `content-mgmt.html` (Vue SPA shell) |
| MediaVault | `mediavault.html` (Vue SPA shell) |
| Portal | `login.html`, `home.html`, `setup.html` |
| Shared | `shared/gallery.html`, `shared/macros.html`, `shared/popular_tags.html` |
| Tagfetch | `tagfetch/auto.html`, `tagfetch/manual.html` |
| Прочее | `base.html`, `similar.html`, `settings.html` |

## CSS

7 файлов, порядок подключения: **base → content/admin/tagfetch → mediavault**. `!important` — только в `mediavault.css`.

## i18n

- Legacy: `_i18nData` (JS)
- Бэкенд: `LOCALE` dict в `src/app/i18n.py` (EN/RU)

## Мобильная адаптация

**Запрещено** использовать `window.innerWidth` в JS — скрытие элементов только через CSS media query (класс `.desktop-only`).

---

**Дальше:** [Тестирование](testing.md), [Конвенции](conventions.md).
