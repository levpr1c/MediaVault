# MediaVault в Docker

Контейнер — тонкая упаковка того же приложения: `src/run.py`, один воркер
Granian, `EXPOSE 5050`. Внутри нет keyring, системных пакетов кроме `ffmpeg`,
`fuse3` и библиотек Pillow.

## Быстрый старт (профиль host-mount, по умолчанию)

```bash
mkdir -p secrets
cp secrets/mediavault.env.example secrets/mediavault.env
chmod 600 secrets/mediavault.env          # VAULT_PASSWORD=... (можно пустой)

# Пути можно переопределить; без них берутся bare-metal-пути из $HOME.
export MV_MEDIA_DIR="$HOME/MediaVault"            # расшаренная папка media_dir
export MV_DATA_DIR="$HOME/.local/share/MediaVault"
export MV_CONFIG_DIR="$HOME/.config/MediaVault"
export MV_PORT=5050

# Каталоги должны существовать ДО `up`: иначе Docker создаст их от root.
mkdir -p "$MV_MEDIA_DIR" "$MV_DATA_DIR" "$MV_CONFIG_DIR"

docker compose build
docker compose up -d
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:${MV_PORT}/login"   # 200
```

Первый запуск: откройте `http://localhost:5050/setup` и создайте god-аккаунт
(до этого `/login` отвечает 303 на `/setup` — это поведение приложения, не
контейнера).

> `static/dist` **собирается внутри образа** (стадия `oven/bun`), а не
> копируется с диска. Поэтому в образ не может попасть устаревшая сборка.
> Сборке нужен интернет; на этой машине у docker-bridge нет IPv6-маршрута,
> поэтому `build.network: host`.

## Секреты

| Секрет | Где лежит |
|---|---|
| Пароль хранилища (`VAULT_PASSWORD`) | `secrets/mediavault.env`, режим `0600`, не в git |
| API-ключи сайтов | `settings.json` на томе `MV_CONFIG_DIR`, режим `0600` |
| Ключ подписи сессий | `session.key` рядом с `settings.json`, `0600` |

`credential_backend` принудительно `plain`: keyring в контейнере не нужен и не
работает. Это осознанный обмен — ключи лежат открытым текстом на 0600-томе.

## Чем отличается от bare-metal

- **Нет keyring.** Вместо него `VAULT_PASSWORD` и `credential_backend: plain`.
- **Кэш превью — в БД** (`thumbnail_cache`), а не в файлах; он переживает
  перезапуск только вместе с томом `MV_DATA_DIR`.
- **`media_dir` задаёт compose** (`MV_MEDIA_DIR` → `/media`), а не UI: точка
  монтирования фиксируется при создании контейнера и перезаписывается на
  каждом старте.
- **`flock` на каталоге БД.** Второй процесс/контейнер с тем же `MV_DATA_DIR`
  получает `server.lock_busy` и выходит с кодом 2. Никогда не запускайте два
  контейнера на одной БД и не держите bare-metal-сервер на ней одновременно.
- **`fusermount`** — алиас на `fusermount3` (fuse3 иначе не даёт имени, которое
  вызывает `VaultManager` при снятии зависшего монтирования).
- **Остановка**: `stop_grace_period: 60s`, потому что lock-sequence хранилища
  ждёт `vault_grace_seconds` (30 с) и ещё до 5 с на фоновые задачи.

## Два профиля хранилища

### host-mount (по умолчанию, сервис `mediavault`)

Уже расшифрованный каталог монтируется в `/media` **read-write**. Read-only
нельзя: корзина живёт внутри `media_dir` как `.mv-trash`, удаление писалось бы
в него. Ни `cryptomator-cli`, ни `/dev/fuse`, ни capability не нужны —
разблокировкой владеет хост.

```bash
docker compose up -d
```

### in-container (`--profile in-container`)

Монтируется **зашифрованный** каталог, приложение само делает unlock через
`cryptomator-cli` и FUSE.

```bash
mkdir -p /path/to/vault            # внутри лежит vault.cryptomator
export MV_VAULT_ENC_DIR=/path/to/vault
export VAULT_PASSWORD=...           # в secrets/mediavault.env
docker compose --profile in-container up -d
```

Что это стоит: контейнеру нужны `/dev/fuse` и `SYS_ADMIN`; пароль хранилища
лежит в его окружении; FUSE-монтирование умирает вместе с контейнером (после
рестарта — повторный unlock, открытые файлы рвутся). Если нужен доступ с хоста
к расшифрованным файлам, этот профиль не подходит — берите host-mount.

## Полезное

```bash
docker compose logs -f
docker stats --no-stream mediavault
docker compose down                 # данные остаются на томах
docker compose build --no-cache     # после смены uv.lock/bun.lock
```

`MV_MEDIA_DIR`/`MV_DATA_DIR`/`MV_CONFIG_DIR`/`MV_PORT` — переменные compose,
не приложения. `VAULT_PASSWORD` — единственная переменная, которую читает само
приложение (`src/app/__init__.py`).

Healthcheck (и Dockerfile, и compose) делает **GET** `/login`: FastAPI-роуты
страниц объявлены только как `GET`, поэтому `curl -I` (HEAD) отдаёт 405.
Проверяйте так: `curl -s -o /dev/null -w '%{http_code}\n' http://localhost:5050/login`.
