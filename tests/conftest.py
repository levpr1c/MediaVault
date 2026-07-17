"""Shared pytest fixtures for MediaVault test suite."""

from __future__ import annotations

import sqlite3
import sys
from collections.abc import Generator
from pathlib import Path
from unittest.mock import patch

import pytest
from flask import Flask
from flask.testing import FlaskClient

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
            path TEXT PRIMARY KEY, name TEXT, type TEXT, size INTEGER,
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
    with (
        patch.object(web_app, "_DB_PATH", db_path),
        patch.object(web_app, "_DB_DIR", str(tmp_path)),
        patch.object(web_app, "SETTINGS_DIR", str(tmp_path)),
        patch.object(web_app, "SETTINGS_FILE", str(tmp_path / "settings.json")),
        patch.object(web_app, "_has_users_cached", None),
    ):
        web_app.app.config["TESTING"] = True
        web_app.app.secret_key = "test-secret-key-do-not-use-in-prod"
        yield web_app.app


@pytest.fixture()
def client(app: Flask) -> FlaskClient:
    """Flask test client."""
    return app.test_client()
