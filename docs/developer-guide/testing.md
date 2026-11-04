# Тестирование

Три уровня тестов: **pytest** (бэкенд), **Vitest** (Vue unit), **Playwright** (Vue e2e).

## Бэкенд — pytest

```bash
uv run pytest tests/ -v
```

- 9 тест-файлов + `tests/conftest.py`
- Контекст: FastAPI `TestClient`
- Файлы тестов в `tests/` — полный список в `tests/AGENTS.md`

## Vue unit — Vitest

```bash
cd static/vue && bunx vitest run
```

## Vue e2e — Playwright

```bash
cd static/vue && bunx playwright test
```

## Линтинг

```bash
uv run ruff check tests/        # Ruff — ТОЛЬКО tests/ (src/ исключён — legacy)
uv run ruff format tests/
```

> **Важно:** `src/` исключён из ruff-проверки намеренно (legacy-код). Не «чинить» файлы `src/` под ruff без задачи.

## Стратегия тестов в проекте

- Тесты покрывают роуты через TestClient: auth, галерея, теги, комиксы, dedup, db_mgmt
- При добавлении нового роута — пиши тест в `tests/` (см. `tests/AGENTS.md`)
- Регрессии: перед изменениями фиксируй зелёный батч, любой новый fail — регрессия
