# Сборка и релиз

Как собрать, запустить и выпустить MediaVault.

## Запуск из исходников

```bash
uv sync                       # установить зависимости
uv run python src/run.py      # запуск Granian на 127.0.0.1:5050
uv run python src/run.py --debug
```

## Миграции БД

```bash
cd src && uv run alembic upgrade head
```

Приложение само выполняет миграции при старте (`lifespan`). Ручной запуск — для отладки/прод-инсталляций.

## Пакет для AUR

- Спека: `packaging/aur/PKGBUILD` → пакет `mediavault-bin`
- Установка: `yay -S mediavault-bin` / `paru -S mediavault-bin`
- При обновлении версии: обнови `pkgver` и контрольные суммы в `PKGBUILD`, проверь сборку в чистом окружении

## Сборка фронтенда

```bash
cd static/vue && bun run build   # → static/dist/{admin,mediavault,content-mgmt,settings,portal}/ + static/dist/shell/boot.js
```

Перед релизом не забывай пересобирать фронтенд (`static/dist/`), если менял `static/vue/`.

## Чек-лист релиза

- [ ] `uv run pytest tests/ -v` — зелёный
- [ ] `cd static/vue && bun run build` — свежая сборка
- [ ] Документация в `docs/` обновлена
- [ ] Коммиты на русском, теги/релиз на GitHub

---

**Дальше:** [API Reference](../api-reference/index.md).
