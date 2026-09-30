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
cd static/vue && npm run build     # → static/dist/: lightbox.js + admin/ + mediavault/ + content-mgmt/ + settings/ + portal/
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

## Gallery v4: слой токенов

Галерея v4 (`static/vue/src/mediavault/views/gallery-v4/`) — **третье** поколение
галереи во Vue. Данные, поиск, сортировка и лайтбокс у неё те же, что у
предыдущих поколений (общий read-only стор `stores/useGallery.ts`),
отличается только визуальный слой.

Токены v4 живут в `static/vue/src/mediavault/style.css` и добавляются
**ТОЛЬКО** — три точки вставки, ни одна существующая строка не меняется:

| # | Куда | Что | Источник значений |
|---|---|---|---|
| 1 | `:root` (`style.css:32`), **в конец блока** | 23 тёмных `--gv4-*` (цвета, радиусы, тени, кривые, длительности) | `desing-v2.md` §4 |
| 2 | `[data-theme="light"]` (`style.css:113`), **в конец блока** | 13 светлых `--gv4-*` — **только цвет** | `desing-v2.md` §5 |
| 3 | `.gv4` в `<style scoped>` `GalleryV4View.vue` | производный `--gv4-card-radius` | `desing-v2.md` §8 |

**Правило «только добавлять».** В `:root` живут 24 исходных объявления и 15
токенов слоя `--v2c-*` / `--glass-*` / `--input-*` / `--font-display`. Удаление
или переименование любого из них — фатально, а не косметично: вьюхи ссылаются
на собственный токен как на фолбэк, и без объявления `var()` становится
циклическим. `GalleryV4View.test.ts` запинит каждое исходное
`--имя: значение` и требует, чтобы добавлялись только имена с префиксом
`--gv4-`.

**Производный токен на самом элементе — можно.** `.gv4 { --gv4-card-radius:
var(--gv4-radius-tile) }` легитимно (`desing-v2.md` §8 правило 2): токен
объявлен в этом же правиле, на этом же элементе. Запрет касается только
самоссылок в `:root` и выше: там
`var(--x, fallback)` превращается в guaranteed-invalid и браузер отбрасывает
объявление целиком (баг `portal/style.css:649`).

**Ловушка слияния опций `window.Lb`.** `openGalleryLightbox`
(`components/gallery/useLightboxBridge.ts:287`) передаёт в `Lb.open` пакет из
7 ключей плюс условный `onSaveTags`. Но `lightbox/mount.ts:136-142` **мержит**
опции в реактивный стейт и пропускает только `undefined` — сброса пакета между
открытиями нет. Значит сессия, открывшая галерею админом, получит
`onSaveTags` и после переключения на пользователя без права `tag`, хотя v4 его
не передаёт. Проверено тестом `GalleryV4Lightbox.test.ts` («window.Lb option
MERGE trap»). Починка принадлежит общему синглтону, а не галерее: v4 этот
пакет не форкает.

**Что v4 НЕ делает.** Не трогает `window.innerWidth` (только медиазапросы и
`ResizeObserver` по `clientWidth`); не добавляет Tailwind в сборку
`mediavault`; не использует `prefers-color-scheme`; не вешает `backdrop-filter`
на карточки; не заводит слой уведомлений; не придумывает новый вид контрола
(только текстовое поле, выпадающий список, сегменты, кнопка — `desing-v2.md`
§10). Единственный брейкпоинт — `@media (max-width: 900px)`.

## i18n

- Legacy: `_i18nData` (JS)
- Бэкенд: `LOCALE` dict в `src/app/i18n.py` (EN/RU)

## Мобильная адаптация

**Запрещено** использовать `window.innerWidth` в JS — скрытие элементов только через CSS media query (класс `.desktop-only`).

---

**Дальше:** [Тестирование](testing.md), [Конвенции](conventions.md).
