# Конвенции

Правила проекта, стиль и антипаттерны. **Нарушение = баг в коде.**

## Бэкенд (FastAPI)

| Правило | Пример |
|---|---|
| App factory | `create_app()` — единственный способ создания приложения |
| Router | APIRouter в `src/app/routes/` → регистрация в `create_app()` |
| Импорты роутов | Внутри `create_app()` — против circular imports |
| Auth | `Depends(require_auth)` / `Depends(require_admin)` — async Depends |
| БД sync | `get_db()` → `sqlite3.Connection` (WAL + busy_timeout=30000) |
| БД async | `async_engine` + `get_async_session()` → AsyncSession (aiosqlite) |
| Логирование | `log_debug/info/error()` из `src/app/helpers.py` — **не** `print()`/`logging` |
| Ошибки | глобальные exception handlers в `create_app()` → JSON для `/api/` |
| Пароли | Werkzeug `generate_password_hash` / `check_password_hash` |
| Новые роуты | Только в `src/app/routes/` |

## Фронтенд

| Правило | Описание |
|---|---|
| Vue 3 (новое) | `static/vue/src/` — lightbox, content-search, admin |
| Legacy JS | `static/legacy/` — vanilla JS без bundler |
| CSS-порядок | base → content/admin/tagfetch → mediavault |
| i18n | `_i18nData` (legacy) / `LOCALE` dict (backend) |
| Иконки | `SiteIcons.getIcon()` в `static/legacy/shared/icons.js` |
| Mobile | нет `window.innerWidth` в JS — `.desktop-only` через CSS media query |

## Антипаттерны (этот проект — НЕ повторяй)

- **Lightbox без try-catch** — всегда оборачивай `window.Lb.open()`/`.close()` в try-catch
- **Пустые `catch(e) {}`** — запрещены
- **CSS `!important`** — только в `mediavault.css` (есть нарушения вне файла)
- **`MobileSearch.register()`** — бросает "is not a function", обёрнуто в try-catch
- **gallery-dl** — только CLI субпроцесс (Kemono/Coomer), не Python API
- **`DROP TABLE`** — запрещено: `DELETE FROM` + `VACUUM`

## Git

- Коммиты **на русском**
- Автор в истории: `MediaVault Contributors` (личные данные в коммиты не попадают)
- Ветки по фичам; сообщение — краткое, по сути

## Документация

- После обновления/нового функционала — писать документацию в `docs/` (см. `docs/AGENTS.md`)

## Известные проблемы (не регрессии)

| Проблема | Файл | Статус |
|---|---|---|
| `SELECT id, tags FROM files` — колонки `id` нет (path TEXT PK) → 500 | `routes/tags.py`, `routes/comics.py` | pre-existing |
| `api_find_duplicates` вызывает async без `await` → 500 на stale rows | `routes/dedup.py` | открыт |
| `wal_checkpoint(TRUNCATE)` внутри open transaction → SQLITE_BUSY | `routes/db_mgmt.py` | исправлено (commit перед checkpoint) |

---

**Дальше:** [Разработка плагинов](plugins-dev.md), [Сборка](build.md).
