"""Shared pytest fixtures for MediaVault test suite."""

from __future__ import annotations

import io
import os
import sqlite3
import sys
from collections.abc import Generator
from pathlib import Path
from unittest.mock import patch

import pytest
from flask import Flask
from flask.testing import FlaskClient
from PIL import Image
from werkzeug.security import generate_password_hash

# ── App & Client ────────────────────────────────────────────────────────────


@pytest.fixture()
def app(tmp_path: Path) -> Generator[Flask, None, None]:
    """Create a Flask app configured for testing.

    Patches DB path to a temporary file so tests never touch the real database.
    """
    # Import here to avoid module-level side effects in collection
    src_path = str(Path(__file__).resolve().parent.parent / "src")
    if src_path not in sys.path:
        sys.path.insert(0, src_path)

    import web_app  # noqa: E402 — imported after sys.path fix

    db_path = str(tmp_path / "test.db")

    # Create schema in temp DB
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL,
            name TEXT, type TEXT, size INTEGER,
            mtime INTEGER, tags TEXT, width INTEGER DEFAULT 0,
            height INTEGER DEFAULT 0, created_at INTEGER,
            folder_type TEXT DEFAULT 'gallery'
        );
        CREATE TABLE IF NOT EXISTS tag_categories (name TEXT PRIMARY KEY, color TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS tag_category_members (
            tag_name TEXT PRIMARY KEY, category TEXT NOT NULL, source TEXT DEFAULT 'auto',
            site_id TEXT DEFAULT '', last_updated INTEGER DEFAULT 0, data TEXT DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS thumbnail_cache (path TEXT PRIMARY KEY, data BLOB NOT NULL, mtime INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS comics (
            id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
            cover_path TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            source TEXT DEFAULT '', source_id TEXT DEFAULT '', tags TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS comic_pages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, comic_id INTEGER NOT NULL,
            page_number INTEGER NOT NULL, file_path TEXT NOT NULL,
            FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL, role TEXT DEFAULT 'user',
            created_at INTEGER DEFAULT (strftime('%s', 'now'))
        );
        CREATE TABLE IF NOT EXISTS file_tags (
            path TEXT NOT NULL, tag TEXT NOT NULL, source TEXT DEFAULT 'nhentai',
            PRIMARY KEY (path, tag)
        );
        """
    )
    conn.close()

    # Patch DB path and settings file for test isolation
    test_settings = {
        "media_dir": str(tmp_path),
        "theme": "dark",
        "language": "en",
    }
    with (
        patch.object(web_app, "_DB_PATH", db_path),
        patch.object(web_app, "_DB_DIR", str(tmp_path)),
        patch.object(web_app, "SETTINGS_DIR", str(tmp_path)),
        patch.object(web_app, "SETTINGS_FILE", str(tmp_path / "settings.json")),
        patch.object(web_app, "_has_users_cached", None),
        patch.object(web_app, "settings", test_settings),
    ):
        web_app.app.config["TESTING"] = True
        web_app.app.secret_key = "test-secret-key-do-not-use-in-prod"
        yield web_app.app


@pytest.fixture()
def client(app: Flask) -> FlaskClient:
    """Flask test client."""
    return app.test_client()


# ── Media fixtures ──────────────────────────────────────────────────────────


@pytest.fixture()
def sample_image(tmp_path: Path) -> Path:
    """Create a small PNG image in the temp media directory."""
    img_path = tmp_path / "test_image.png"
    img = Image.new("RGB", (64, 48), color=(255, 0, 0))
    img.save(str(img_path), format="PNG")
    return img_path


@pytest.fixture()
def sample_image_in_db(app: Flask, client: FlaskClient, sample_image: Path) -> Path:
    """Insert the sample image into the files table and return its path."""
    import web_app

    conn = sqlite3.connect(web_app._DB_PATH)
    conn.execute(
        "INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)",
        [sample_image.name, sample_image.name, "image", sample_image.stat().st_size, int(sample_image.stat().st_mtime), "test_tag,example"],
    )
    conn.commit()
    conn.close()
    return sample_image


# ── Tag category fixtures ───────────────────────────────────────────────────


@pytest.fixture()
def sample_categories(app: Flask) -> None:
    """Insert sample tag categories and members into the test DB."""
    import web_app

    conn = sqlite3.connect(web_app._DB_PATH)
    conn.execute("INSERT INTO tag_categories (name, color) VALUES (?, ?)", ["artist", "#ff6600"])
    conn.execute("INSERT INTO tag_categories (name, color) VALUES (?, ?)", ["copyright", "#cc00cc"])
    conn.execute("INSERT INTO tag_category_members (tag_name, category, source) VALUES (?, ?, ?)",
                 ["some_artist", "artist", "auto"])
    conn.execute("INSERT INTO tag_category_members (tag_name, category, source) VALUES (?, ?, ?)",
                 ["some_series", "copyright", "auto"])
    conn.commit()
    conn.close()


# ── Admin auth fixtures ─────────────────────────────────────────────────────


@pytest.fixture()
def admin_client(app: Flask, tmp_path: Path) -> Generator[FlaskClient, None, None]:
    """Create an admin user in the test DB, log in, and return an authenticated client."""
    import web_app

    pw_hash = generate_password_hash("testpass")
    conn = sqlite3.connect(web_app._DB_PATH)
    conn.execute(
        "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)",
        ["admin", pw_hash, "admin"],
    )
    conn.commit()
    conn.close()
    web_app._invalidate_users_cache()

    c = app.test_client()
    resp = c.post("/api/login", json={"username": "admin", "password": "testpass"})
    assert resp.status_code == 200, f"Login failed: {resp.get_json()}"
    yield c
