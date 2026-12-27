# MediaVault

[![RU](https://img.shields.io/badge/lang-RU-blue.svg)](README.ru.md)
[![CI](https://github.com/levpr1c/MediaVault/actions/workflows/ci.yml/badge.svg)](https://github.com/levpr1c/MediaVault/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**MediaVault** is a local, self-hosted web application for collecting, tagging, organizing and viewing media — images, videos, comics and manga. It scans your media folders, resolves tags for files on booru sites (Rule34, Danbooru, Yandere, JoyReactor and others), and presents everything through a unified SPA interface with gallery, search, comics catalog and a full-screen lightbox.

The project is designed for a single owner / home server: everything runs locally, the database and settings live on your machine, and there are no cloud dependencies.

## Features

| Area | What it does |
|---|---|
| **Gallery** | Obsidian-themed row-major masonry wall, tag search with booru-style autocomplete, page-scoped tag sidebar, sorting, folder/site/kind filters, density and card-style controls, pagination |
| **Lightbox** | Full-screen viewer with zoom/pinch, navigation, slideshow, fullscreen, download, tag panel grouped by category, tag selection for gallery/site search, tag editing for admins |
| **Comics** | Comics catalog with covers, language filter, search and sorting; page reader in scroll / lightbox modes; metadata export/import |
| **MediaVault Search** | Unified content search across booru sources with colored tag categories, AI metadata filter, send to gallery / download with tag indexing |
| **New** | Feed of new posts from selected artist/source feeds; download queue and history |
| **Upload** | Staged multi-file upload with local preview, source/tag editing and duplicate handling |
| **Tags** | Categories with colors (artist, copyright, character, general, meta), aliases-free taxonomy, autotags (`photo`, `video`, `gif`, `animated`, `sound`), aspect-ratio tags, bulk tagging |
| **Tagfetch** | Manual and automatic tag lookup by MD5 on supported booru sources, with SSE progress and retry job |
| **SFW / NSFW** | Local WD tagger + NudeNet region classifier, automatic and manual classification, SFW masking in gallery/comics/search |
| **Content kind** | Art vs photo vs comic classification model with per-file result and fallback |
| **Duplicates / trash** | Perceptual-hash duplicates view, safe delete to `.mv-trash` with restore and retention purge |
| **Vault** | Optional Cryptomator vault unlock/lock (`host-mount` and `in-container` Docker profiles) |
| **Admin / Settings** | Users and role permissions, TOTP 2FA, API keys, database backup/restore, metadata/thumbnails tools, metrics, runtime settings |
| **UI** | Obsidian dark/light theme, unified SPA theme tokens, responsive desktop/mobile layouts, RU/EN i18n, reduced-motion support |

## Tech stack

| Layer | Technology |
|---|---|
| Server | Python 3.13 (≥3.11.5), FastAPI / Starlette, Granian (single Rust ASGI worker) |
| Database | SQLite (WAL) + SQLAlchemy 2 async + aiosqlite + Alembic migrations |
| HTTP | httpx (with proxy/SSRF pinning), BeautifulSoup/lxml parsers |
| Frontend | Vue 3.5 + TypeScript + Vite 8 + Bun, Pinia, Vue Router, vue-i18n, motion-v |
| Styling | CSS custom properties with one canonical color theme for all SPA apps (`static/vue/src/shared/theme/theme.css`) |
| Thumbnails | AVIF for images (Pillow) and video frames (FFmpeg) |
| AI (optional) | ONNX Runtime + NumPy for SFW, art/real and model tagging (`uv sync --extra tagger`) |
| Tests | pytest + pytest-asyncio; Vitest + happy-dom; Playwright e2e |

## Quick start

### Source (recommended)

Requirements: [uv](https://docs.astral.sh/uv/), Python 3.11.5+ (3.13 recommended), Bun 1.4.5+, FFmpeg.

```bash
git clone https://github.com/levpr1c/MediaVault.git
cd MediaVault
uv sync
# optional AI features:
# uv sync --extra tagger
cd static/vue && bun install --frozen-lockfile && bun run build && cd ../..
uv run python src/run.py
# → http://localhost:5050
```

On first launch open `http://localhost:5050/setup`, create the owner account and choose the media directory. The server uses one Granian worker and holds a lock file to prevent two instances from using the same database.

Optional system packages: `ffmpeg` for video thumbnails/probing; a Secret Service provider (GNOME Keyring / KDE Wallet) for encrypted API-key storage — otherwise keys are stored in `settings.json` with restricted permissions. On Debian/Ubuntu: `sudo apt install ffmpeg python3-keyring`.

### Docker

Build and run the container image:

```bash
mkdir -p secrets
cp secrets/mediavault.env.example secrets/mediavault.env
chmod 600 secrets/mediavault.env
docker compose up -d --build
# → http://localhost:5050
```

The default `host-mount` profile bind-mounts your already-unlocked media directory, database and config. The optional `in-container` profile mounts an encrypted Cryptomator vault and unlocks it inside the container (`docker compose --profile in-container up -d --build`; needs `/dev/fuse` and `SYS_ADMIN`). See [DOCKER.md](DOCKER.md) for details and security notes.

### AUR (Arch Linux)

```bash
yay -S mediavault-bin
# or
paru -S mediavault-bin
mediavault
```

## Documentation

The documentation is a local MkDocs Material site built from `docs/`:

| Document | Contents |
|---|---|
| [User guide](docs/user-guide/index.md) | Gallery, lightbox, comics, tags, tagfetch, search, manga, admin, settings |
| [Developer guide](docs/developer-guide/index.md) | Architecture, API map, database models, frontend, testing, security gates |
| [API reference](docs/api-reference/index.md) | HTTP API generated from route docstrings |
| [Quick start](docs/quickstart.md) | Installation and first configuration |
| [AGENTS.md](AGENTS.md) | Repository conventions and architecture notes |

Build/serve locally:

```bash
uv sync --only-group dev
uv run mkdocs serve -f docs/mkdocs.yml
# → http://localhost:8000
# production build:
uv run mkdocs build -f docs/mkdocs.yml   # output in ./site
```

## Project layout

```text
src/
  run.py                  # Granian entry point (one worker, lock file)
  app/                    # create_app, routers, services, tasks, auth/CSRF, models
  backends/               # source API/scraper clients (Rule34, Danbooru, …)
  sources/                # source registry
  alembic/                # database migrations (Alembic is the only schema owner)
templates/                # Jinja shell templates for SPA pages
static/vue/               # Vue 3 + Vite SPA builds (gallery/search/comics/new/admin/content-mgmt/settings/portal)
  src/shared/theme/       # canonical color tokens for every SPA build
docs/                     # MkDocs documentation
packaging/                # AUR package
Dockerfile, docker-compose.yml, DOCKER.md
tests/                    # pytest backend tests; static/vue has Vitest and Playwright tests
```

## Development commands

```bash
# backend
uv run python src/run.py
uv run pytest tests/ -q --no-header --no-cov
uv run ruff check tests/

# frontend
cd static/vue
bun run type-check
bunx vitest run
bun run build
bun run test:e2e        # requires a running server on :5050

# docs
uv run mkdocs build -f docs/mkdocs.yml
```

GitHub Actions workflows in `.github/workflows/`:

- `ci.yml` — backend lockfile/lint/tests, frontend audit/type-check/tests/build, Docker image build;
- `docker.yml` — builds the container image and publishes it to GHCR on pushes/tags (PRs build without pushing);
- `docs.yml` — builds the local documentation site and uploads it as an artifact (no GitHub Pages deployment).

## Data locations

| Data | Default path |
|---|---|
| Database (files, tags, comics, sessions, metrics) | `~/.local/share/MediaVault/MediaVaultDataBase.db` |
| Settings, API keys, session key | `~/.config/MediaVault/settings.json`, `session.key` |
| Log / backups | `~/.local/share/MediaVault/mediavault.log`, `db_backup/` |
| App media directory | configured at `/setup`; files, uploads and `.mv-trash` live inside it |

Useful environment variables: `MEDIAVAULT_ALEMBIC_DB_PATH`, `MEDIAVAULT_LOG_LEVEL`, `VAULT_PASSWORD`; Docker compose also supports `MV_MEDIA_DIR`, `MV_DATA_DIR`, `MV_CONFIG_DIR`, `MV_PORT`, `MV_DEPLOYMENT`.

## Security notes

- Authentication: server-side session cookie + CSRF double-submit (`X-CSRF-Token` on mutating `/api/*` calls), roles `god/admin/moderator/user`, optional TOTP 2FA.
- The server binds to `127.0.0.1` unless configured otherwise. Do not expose port 5050 directly to the internet without TLS/reverse proxy.
- API keys live in `settings.json` (0600) and optionally in the system keychain; never commit real `secrets/mediavault.env` or settings files.
- Media paths are containment-checked; outbound HTTP goes through SSRF protection and optional proxy.
- AI features are optional extras; without them the app degrades gracefully to tag-based fallbacks.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 MediaVault Contributors.
