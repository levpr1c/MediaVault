# templates/ — Jinja2 шаблоны

**LOC:** ~3026 (17 файлов, 3 поддиректории) | **Базовый шаблон:** `base.html`

## Структура

```
templates/
├── base.html               # Базовый шаблон (DOCTYPE, head, header, scripts)
├── home.html                # Главная страница
├── login.html               # Страница входа
├── settings.html            # Настройки приложения
├── content-search.html      # Поиск контента
├── kemono_import.html       # Импорт с Kemono
├── nhentai_search.html      # Поиск NHentai
├── similar.html             # Похожие файлы
├── shared/
│   ├── gallery.html         # Галерея (shared)
│   ├── comics-list.html     # Список комиксов
│   ├── macros.html          # Jinja2 макросы
│   ├── popular_tags.html    # Кнопки популярных тегов
│   └── view.html            # Просмотр файла
├── admin/
│   └── admin.html           # Панель администратора
├── content-mgmt/
│   └── tags.html            # Страница тегов (CM)
└── tagfetch/                # Tagfetch страницы (auto + manual)
```

## base.html — Ядро

### Блоки (порядок критичен!)
- `{% block head %}` — мета-теги, заголовок
- `{% block content %}` — **рендерится ПЕРВЫМ** (до scripts)
- `{% block scripts %}` — **рендерится ВТОРЫМ** (ES модули)

**Важно:** ошибки верхнего уровня в ES модулях блокируют все остальные скрипты

### Включает
- CSS: shared.css → mediavault.css (порядок важен)
- Three.js фон на главной и логине
- Sidebar (десктоп) / нижняя панель (мобильная)

### Mobile
- `.desktop-only` элементы скрыты через CSS media query
- Mobile не получает HTML сайдбара/панели поиска/тулбара
- **Нет `window.innerWidth` в JS** — всё через CSS

## Ключевые шаблоны

### gallery.html (shared/)
- Основной шаблон галереи — фильтры, layout переключатель
- Включает `popular_tags.html`

### comics-list.html (shared/)
- Список комиксов — карточки, модалка создания/редактирования
- Двойной режим: view (MV) и edit (CM)

### macros.html (shared/)
- `render_tags(tags)` — рендер тегов с цветами
- `render_pagination(...)` — пагинация
- Переиспользуются во многих шаблонах

### admin.html (admin/)
- 6 секций: Users, Database, API Keys, Scan, Mount, Plugins
- Инициализация: `AdminDashboard.init()` (inline script)

### tags.html (content-mgmt/)
- SPA shell для CM — загружает `main.js` ES модуль
- Секции: tags, files, tagsGroup, comics, comics-tags

## i18n в шаблонах

```jinja
{{ _('mvGallery') }}                          <!-- Jinja2 рендер -->
data-i18n="mvGallery"                         <!-- JS re-l10n attribute -->
data-i18n-placeholder="mvSearchPlaceholder"   <!-- для input -->
```

Двойная локализация: Jinja2 для начального рендера + `data-i18n` для client-side переключения

## ПРАВИЛА

- **Коммиты на русском:** коммиты пишем на русском языке
- **Универсальность плагинов:** при работе с плагинами код должен быть универсальным и не упоминать названия конкретных плагинов в коде MediaVault

## ТЕХДОЛГ

1. **Inline JS в шаблонах** — часть логики в `{% block scripts %}`, не линтится
2. **Порядок загрузки критичен** — ошибка в ES модуле блокирует все скрипты
3. **Мобильная версия через CSS** — HTML грузится, но скрыт (лишний трафик)
4. **Нет компонентного подхода** — макросы (`macros.html`) частично решают

### Что НЕ трогать
- `base.html` — ядро, менять только с регрессионным тестированием
- Порядок CSS файлов — ломает всю стилизацию
- `{% if session.role == 'admin' %}` — нужны, но стоит вынести в helper
