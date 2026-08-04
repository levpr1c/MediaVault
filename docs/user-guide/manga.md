# Манга

Скачивание манги (галерей NHentai) целиком с сохранением на диск и занесением в базу.

## Как это работает

1. Находишь галерею на NHentai (по ссылке или через [поиск контента](content-search.md))
2. Инициируешь скачивание
3. MediaVault скачивает все страницы галереи в `Downloads/nhentai/{gid}/`
4. Галерея попадает в базу и в список манги/комиксов

## Пути

- Скачанные галереи: `{media_dir}/Downloads/nhentai/{gid}/`
- Страницы: `001.jpg`, `002.jpg`, … (или расширение оригинала)

## Просмотр

Скачанная манга читается как [комикс](comics.md) — режимы Scroll (лента) и Lightbox (постранично).

## Технически

- Модуль: `src/backends/api_raw.py` (nhentai API: `https://nhentai.net/api/gallery/{gid}/`)
- Маршрут: `src/app/routes/misc.py` → `/api/nhentai/search`

---

**Смотри также:** [Поиск контента](content-search.md), [Комиксы](comics.md).
