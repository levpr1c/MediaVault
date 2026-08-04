# Теги

Теги — главный способ организации файлов в MediaVault. Позволяют мгновенно находить нужное: художника, персонажа, сюжет, тип файла.

## Категории тегов

Каждый тег принадлежит категории. У категорий свои цвета и смысл:

| Категория | Примеры | Цвет |
|---|---|---|
| **Artist** | `artist:john_smith` | свой цвет |
| **Character** | `character:hatsune_miku` | свой цвет |
| **Copyright** | `copyright:vocaloid` | свой цвет |
| **General** | `blue_eyes`, `school_uniform` | свой цвет |

Точные цвета — в `static/legacy/shared/` и в настройках категорий `/content-mgmt/tags.html`.

## Как добавлять теги

1. Открой файл в **лайтбоксе**
2. В панели справа введи тег в поле
3. Выбери из подсказок (`/api/tags/autocomplete`) или добавь новый
4. Тег сохранится в БД

Массовое добавление — через интерфейс Content Management (`/content-mgmt/tags.html`):

- bulk-применение тегов к выбранным файлам (`/api/tags/bulk`)
- поиск и замена тегов

## Теги автоматически

- **Аспект-теги** — теги вроде `aspect_ratio:16:9`, проставляются автоматически при сканировании/просмотре
- **Tagfetch** — поиск тегов на Rule34/Danbooru по MD5, см. [отдельную страницу](tagfetch.md)
- **Tag Resolver** — сервис `src/app/services/tag_resolver.py` — разрешение тегов по файлам

## Поиск по тегам

В галерее: `artist:ник`, `character:имя`, `copyright:франшиза` или просто общий тег. Операторы уточнить по факту — *TODO: сверить синтаксис с gallery.js.*

## API

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/tags` | Список тегов (с фильтрами) |
| POST | `/api/tags/bulk` | Bulk-операции с тегами |
| GET | `/api/tags/autocomplete` | Подсказки при вводе |
| GET/POST | `/api/tags/resolve` | Tag Resolver |
| GET | `/api/categories` | Категории тегов |

---

**Смотри также:** [Tagfetch](tagfetch.md), [Лайтбокс](lightbox.md).
