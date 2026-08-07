# Сборка и релиз

Как собрать, запустить и выпустить MediaVault.

## Запуск из исходников

```bash
uv sync                       # установить зависимости
uv run python src/run.py      # запуск Granian на 127.0.0.1:5050
uv run python src/run.py --debug
```

## Бинарник (PyInstaller)

```bash
uv run pyinstaller mediavault.spec --clean --noconfirm
```

Спека: `mediavault.spec` в корне. Результат — исполняемый файл (одна папка или onefile — по спеке).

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
cd static/vue && npm run build   # → static/dist/lightbox.js
```

Бинарник включает `static/dist/lightbox.js` — **не забывай пересобирать Vue** перед релизом, если менял `static/vue/`.

## Чек-лист релиза

- [ ] `uv run pytest tests/ -v` — зелёный
- [ ] `cd static/vue && npm run build` — свежая сборка
- [ ] `uv run pyinstaller mediavault.spec --clean --noconfirm` — бинарник собирается
- [ ] Документация в `docs/` обновлена
- [ ] Коммиты на русском, теги/релиз на GitHub

---

**Дальше:** [API Reference](../api-reference/index.md).
