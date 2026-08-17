# Быстрый старт

Как установить и запустить MediaVault.

## Требования

- **Python 3.11+** (для запуска из исходников) или установленный пакет
- **FFmpeg** — нужен для миниатюр видео: `sudo apt install ffmpeg` (Linux) / `brew install ffmpeg` (macOS)
- **python3-keyring** *(опционально)* — хранение API-ключей в системной связке. Если не установлен — ключи хранятся в `settings.json`

## Способ 1: AUR (Arch Linux)

```bash
yay -S mediavault-bin
# или
paru -S mediavault-bin
mediavault
# → http://localhost:5050
```

FFmpeg и GNOME Keyring ставятся автоматически зависимостями пакета.

## Способ 2: запуск из исходников (uv)

```bash
git clone https://github.com/levpr1c/MediaVault
cd MediaVault
uv sync
uv run python src/run.py
# → http://localhost:5050
```

С флагом `--debug` — подробные логи:

```bash
uv run python src/run.py --debug
```

Параметры запуска:

| Параметр | По умолчанию | Описание |
|----------|--------------|----------|
| `--port` | `5050` | Порт HTTP |
| `--bind` | из settings.json | Адрес привязки: `0.0.0.0` при `deployment: public`, иначе `127.0.0.1`. Явный `--bind` переопределяет settings.json |
| `--debug` | выкл | Подробные логи |

Пример — доступ из локальной сети на порту 8080:

```bash
uv run python src/run.py --port 8080 --bind 0.0.0.0
```

Режим развёртывания (`personal` / `public`) задаётся на `/setup` и в админке: **Права доступа → Доступность** (`/admin/access`), см. [Админка](user-guide/admin.md).

## Способ 3: вручную (любой дистрибутив)

```bash
git clone https://github.com/levpr1c/MediaVault
cd MediaVault
python3 -m venv venv
venv/bin/pip install -r requirements.txt
venv/bin/python src/run.py
# → http://localhost:5050
```

> **Примечание:** старый запуск через `src/legacy/web_app.py` больше не актуален — монолит мигрирован в `src/app/` (FastAPI).

## После запуска

1. Открой `http://localhost:5050` — попадёшь на страницу входа
2. Первый зарегистрированный пользователь становится **админом**
3. В админке (`/admin/`) укажи `media_dir` (папку с файлами) и запусти сканирование
4. Готово — файлы появятся в галерее `/mediavault/`

## Где что лежит

| Данные | Путь |
|--------|------|
| База данных (теги, кеш, комиксы) | `~/.local/share/MediaVault/MediaVaultDataBase.db` |
| Настройки (тема, media_dir, ключи) | `~/.config/MediaVault/settings.json` |
| Плагины | `{DB_DIR}/plugins/` |
| Debug-лог | `~/.local/share/MediaVault/mediavault.log` |

## Дальше

- [Просмотр галереи](user-guide/mediavault.md)
- [Теги: как добавлять и удалять](user-guide/tags.md)
- [Поиск тегов из интернета (tagfetch)](user-guide/tagfetch.md)
