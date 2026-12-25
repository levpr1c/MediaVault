# src/app/routes/ — HTTP-слой

- 27 `.py` / 9 558 LOC; ~20 верхнеуровневых роутеров + подпакет `comics/` (`comics_router` подключает 3 суб-роутера). Только `realtime` имеет prefix; остальные prefix задаются на include в `src/app/__init__.py`.
- Тонкие обработчики: бизнес-логика в `services/`, фоновые задачи в `tasks/` (через `state.spawn_task`).
- `pages.py`: SPA-оболочки `/mediavault`, `/mediavault/`, `/mediavault/gallery`, `/mediavault/comics/*`, `/mediavault/search`, `/mediavault/new`, портал/логин/setup. Дубли блока 4 маршрутов удалены (2026-12-25) — ровно по одной регистрации.
- Удалённые роуты, которые НЕ возвращать: `/api/admin/plugins*`, `/api/admin/plugin-credentials`, `/api/content-mgmt/plugin-*`, `/api/tags/resolve`, `tag_aliases.py`, `tag_resolver.py`.
- `comics/` — `common.py`, `crud.py`, `metadata.py`, `tags.py`, `__init__.py` (5 файлов / 882 LOC).

## СОГЛАШЕНИЯ
- Проверка прав — `Depends(require_permission('...'))` / `require_admin`; единая таблица ролей в `auth.py`/`admin.py`.
- Ошибки — `{'error': snake_case}` через handlers в `src/app/__init__.py`; `str(exc)` наружу не утекает. Валидация — Pydantic-схемы (`schemas.py`), 422 отдаёт FastAPI `{'detail': [...]}`.
- CSRF: любой новый mutating `/api/*` автоматически требует `X-CSRF-Token` (кроме явного allow-list в `csrf.py`); не расширять Exempt без причины.
- Медиа-ответы — только через `services/media_serve.py`; не отдавать файлы напрямую `FileResponse`.
- `pages.py` — рендер шаблонов через `render_template`; SPA-оболочки `mediavault.html` для gallery/comics/search/new.

## АНТИ-ПАТТЕРНЫ
- Не дублировать маршруты/имена функций (ловятся `ruff F811`).
- Не возвращать legacy-роуты `/mediavault/gallery-v2`, `/mediavault/gallery-legacy`, `/gallery-vue` (404 by design).
- Не ослаблять `_mv_shell_auth`, setup-gate и проверку прав при рефакторинге.
