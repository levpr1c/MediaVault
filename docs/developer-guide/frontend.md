# Фронтенд

Два поколения кода: **Vue 3** (новое) и **legacy vanilla JS** (старое).

## Vue 3 — `static/vue/`

| Компонент | Путь | Описание |
|---|---|---|
| **Lightbox** | `static/vue/src/components/Lightbox*.vue` | Полноэкранный просмотр: Shell/Panel/Toolbar/Gallery/Manga |
| **ContentSearch** | `static/vue/src/components/ContentSearch.vue` | Поиск контента из интернета |
| **Admin** | `static/vue/src/admin/` | Vue admin panel (страницы на `/admin`, API `/api/admin-vue/*`) |
| **Settings** | `static/vue/src/settings/` | Страница `/settings` — standalone-сборка `vite.settings.config.ts` (свой `settings.js` + `settings.css`, без lightbox/legacy) |
| **Entry** | `static/vue/src/main.ts` | Lightbox singleton + условные монтирования |

Стек: Vue 3, Vue Router, @phosphor-icons/vue, @primeicons/vue, @yeger/vue-masonry-wall, Tailwind CSS v4. Dev: Vite, Vitest, Playwright, vue-tsc, TS 5.7.

Сборка (5 независимых Vite-сборок):

```bash
cd static/vue && npm run build     # → static/dist/: lightbox.js + admin/ + mediavault/ + content-mgmt/ + settings/
```

## Legacy JS — `static/legacy/`

Vanilla JS без сборщика. Директории:

- `shared/` — общий код (иконки `SiteIcons.getIcon()`, `_i18nData`)
- `content/` — галерея, комиксы, tagfetch-интерфейс
- `mediavault/` — основной интерфейс MV
- `tagfetch/` — интерфейс tagfetch

## Шаблоны (Jinja2) — `templates/`

16 шаблонов:

| Группа | Шаблоны |
|---|---|
| Admin | `admin.html` (Vue SPA) |
| Content-mgmt | `content-mgmt.html` (Vue SPA shell), `content-mgmt/tags.html` (legacy) |
| MediaVault | `mediavault.html` (Vue SPA shell) |
| Shared | `shared/gallery.html`, `shared/macros.html`, `shared/popular_tags.html`, `shared/view.html` |
| Tagfetch | `tagfetch/auto.html`, `tagfetch/manual.html` |
| Прочее | `base.html`, `home.html`, `login.html`, `settings.html`, `nhentai_search.html`, `similar.html` |

## CSS

7 файлов, порядок подключения: **base → content/admin/tagfetch → mediavault**. `!important` — только в `mediavault.css`.

## i18n

- Legacy: `_i18nData` (JS)
- Бэкенд: `LOCALE` dict в `src/app/i18n.py` (EN/RU)

## Мобильная адаптация

**Запрещено** использовать `window.innerWidth` в JS — скрытие элементов только через CSS media query (класс `.desktop-only`).

---

**Дальше:** [Тестирование](testing.md), [Конвенции](conventions.md).
