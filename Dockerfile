# syntax=docker/dockerfile:1.7
#
# MediaVault — container image.
#
# Three build stages:
#   py-deps     resolves pyproject.toml + uv.lock into /app/.venv (no dev extras)
#   web         builds the six Vite bundles from static/vue into static/dist
#   runtime     ships the venv, the built dist and the app; no compilers, no
#               node_modules, no build cache
#
# The frontend is BUILT IN THE IMAGE on purpose. `static/dist/` is a gitignored
# build output; copying a locally built directory would bake whatever happened
# to be on the builder's disk into the image. The bun stage makes the image
# reproducible from the committed sources alone.
#
# NOTE: build needs network access. On a host whose Docker bridge has no IPv6
# route to the outside (this machine does not), build with host networking —
# `docker compose build` does exactly that via `build.network: host`.

ARG PYTHON_VERSION=3.13
ARG UV_VERSION=0.13.10
ARG BUN_VERSION=1.4.5
ARG CRYPTOMATOR_CLI_VERSION=0.6.2
ARG CRYPTOMATOR_CLI_SHA256=6c2ac174f94a2ff30fdfa00ac43669703f1bca1fa633a762dc336bf9d794b1cb


# ── Python dependencies ─────────────────────────────────────────────────────
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv-bin

FROM python:${PYTHON_VERSION}-slim-trixie AS py-deps

COPY --from=uv-bin /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project


# ── Frontend bundles (static/dist) ──────────────────────────────────────────
FROM oven/bun:${BUN_VERSION} AS web

WORKDIR /app/static/vue

# Lockfile first: this layer survives every source edit.
COPY static/vue/package.json static/vue/bun.lock ./
RUN bun install --frozen-lockfile

COPY static/vue/ ./
# `bun run build` = vue-tsc --noEmit && vite build && BUILD_STEP=shell vite build
RUN bun run build


# ── cryptomator-cli (only used by the `in-container` vault profile) ─────────
FROM debian:trixie-slim AS cryptomator-cli

ARG CRYPTOMATOR_CLI_VERSION
ARG CRYPTOMATOR_CLI_SHA256

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/cryptomator-cli.zip \
      "https://github.com/cryptomator/cli/releases/download/${CRYPTOMATOR_CLI_VERSION}/cryptomator-cli-${CRYPTOMATOR_CLI_VERSION}-linux-x64.zip" \
 && echo "${CRYPTOMATOR_CLI_SHA256}  /tmp/cryptomator-cli.zip" | sha256sum -c - \
 && unzip -q /tmp/cryptomator-cli.zip -d /opt \
 && rm /tmp/cryptomator-cli.zip \
 && chmod 0755 /opt/cryptomator-cli/bin/cryptomator-cli \
 && /opt/cryptomator-cli/bin/cryptomator-cli --version


# ── Runtime ────────────────────────────────────────────────────────────────
FROM python:${PYTHON_VERSION}-slim-trixie AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/app/.venv/bin:$PATH \
    HOME=/home/mediavault \
    TZ=UTC

# ffmpeg: video probe (ffprobe) and video thumbnails.
# The PIL image libraries are bundled inside the Pillow wheel; they are listed
# anyway because the wheel links against the system copies where present and a
# slim base is free to drop them.
# fuse3 + the fusermount alias: VaultManager's stale-mount fallback execs
# `fusermount -u <mountpoint>`; fuse3 ships only `fusermount3`, so the alias is
# a container compatibility shim, not an application change.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg \
      fuse3 \
      libjpeg62-turbo \
      libwebp7 \
      libtiff6 \
      libopenjp2-7 \
      liblcms2-2 \
      libfreetype6 \
      fonts-dejavu-core \
 && ln -s /usr/bin/fusermount3 /usr/local/bin/fusermount \
 && rm -rf /var/lib/apt/lists/*

# Non-root runtime user. uid/gid 1000 matches the usual desktop account so bind
# mounts created by the host user stay writable; override with `user:` in
# compose if the host account differs.
RUN groupadd --gid 1000 mediavault \
 && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin mediavault

COPY --from=py-deps /app/.venv /app/.venv
COPY --from=cryptomator-cli /opt/cryptomator-cli /opt/cryptomator-cli

WORKDIR /app

COPY pyproject.toml uv.lock README.md ./
COPY src/ ./src/
COPY templates/ ./templates/
COPY static/favicon/ ./static/favicon/
COPY --from=web /app/static/dist ./static/dist
COPY docker/entrypoint.sh /usr/local/bin/mediavault-entrypoint

RUN chmod 0755 /usr/local/bin/mediavault-entrypoint \
 && mkdir -p /media \
 && chown -R mediavault:mediavault /home/mediavault /media

USER mediavault

# The app resolves its DB and settings under $HOME:
#   /home/mediavault/.local/share/MediaVault   (DB + WAL + log + backups)
#   /home/mediavault/.config/MediaVault        (settings.json + session.key)
VOLUME ["/media", "/home/mediavault/.local/share/MediaVault", "/home/mediavault/.config/MediaVault"]

EXPOSE 5050

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["python", "-c", "import sys,urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5050/login', timeout=4).status == 200 else 1)"]

ENTRYPOINT ["/usr/local/bin/mediavault-entrypoint"]
# 0.0.0.0 is required inside a container: run.py otherwise binds 127.0.0.1
# unless settings `deployment` is `public`.
CMD ["python", "/app/src/run.py", "--bind", "0.0.0.0", "--port", "5050"]
