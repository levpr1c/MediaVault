"""Regression tests: the 'meta' tag-category group must always exist.

Incident history: the only seeder of the 'meta' row in tag_categories was
_ensure_common_meta (app/database.py), reachable exclusively through
_ensure_categories / _ensure_r34_categories — both early-return until a
tagfetch actually ran, and the Alembic baseline seeds nothing. A fresh
install therefore rendered no 'meta' group on the Categories page
(GET /api/categories reads strictly FROM tag_categories). Additionally,
POST add_tag inserted tag_category_members rows without creating the parent
category row, producing invisible orphan members.

Coverage:
- lifespan seeding: entering the TestClient context fires the app lifespan,
  so GET /api/categories must list 'meta' (#999999) on the suite's fresh DB;
- _ensure_common_meta idempotency on a throwaway fresh DB (called twice);
- add_tag auto-creates the parent category row alongside the member row.
"""

import asyncio
import sqlite3
import sys
from pathlib import Path

from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from alembic import command

# Registered by tests/conftest.py (importlib-loaded from src/app/config.py
# with _DB_PATH patched to the suite-wide temp DB). Same access pattern as
# tests/test_migrations.py — plain `import app.config` would NOT work here.
_APP_CONFIG = sys.modules['app.config']


def _alembic_config() -> Config:
    """Mirror tests/conftest.py: script_location is read (memoized) BEFORE
    config_file_name is cleared, else env.py fileConfig() disables loggers."""
    cfg = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    return cfg


def test_get_categories_includes_meta_after_startup(auth_client):
    """Given the suite's fresh temp DB, When GET /api/categories after lifespan,
    Then 'meta' is listed with color #999999.

    GET /api/categories требует auth со времён F-14 (e67cfe5 закрыл открытые
    /api/* гейты), поэтому используем auth_client как соседние тесты."""
    resp = auth_client.get('/api/categories')
    assert resp.status_code == 200
    data = resp.json()
    names = {c['name'] for c in data['categories']}
    assert 'meta' in names, f"'meta' missing after startup seeding: {names}"
    assert data['cat_colors']['meta'] == '#999999'


async def test_ensure_common_meta_is_idempotent_on_fresh_db(tmp_path, monkeypatch):
    """Given a brand-new migrated DB, When _ensure_common_meta runs twice,
    Then exactly one 'meta' row exists with all common members and no orphans."""
    from app.database import _COMMON_META_TAGS, _ensure_common_meta

    db_path = tmp_path / 'fresh_meta.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    # env.py calls asyncio.run() internally → must leave the running loop
    # (same trick as lifespan's migration step).
    await asyncio.to_thread(command.upgrade, _alembic_config(), 'head')

    engine = create_async_engine(f'sqlite+aiosqlite:///{db_path}')
    maker = async_sessionmaker(bind=engine, expire_on_commit=False)
    try:
        for _ in range(2):
            async with maker() as session:
                await _ensure_common_meta(session)
                await session.commit()

        async with maker() as session:
            cats = (await session.execute(
                text("SELECT name, color FROM tag_categories WHERE name = 'meta'")
            )).fetchall()
            members = (await session.execute(
                text("SELECT tag_name FROM tag_category_members WHERE category = 'meta'")
            )).fetchall()
            orphans = (await session.execute(
                text("""
                    SELECT m.tag_name FROM tag_category_members m
                    LEFT JOIN tag_categories c ON m.category = c.name
                    WHERE c.name IS NULL
                """)
            )).fetchall()
    finally:
        await engine.dispose()

    assert len(cats) == 1, f"expected single 'meta' row, got {cats}"
    assert cats[0][1] == '#999999'
    assert {row[0] for row in members} == set(_COMMON_META_TAGS)
    assert orphans == []


async def test_add_tag_auto_creates_parent_category(auth_client):
    """Given a never-seen category name, When POST add_tag targets it,
    Then BOTH the member and the parent row exist and GET shows the group."""
    cat = 'autocat-regression'
    tag = 'autocat_probe_tag'

    def _cleanup():
        conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
        try:
            conn.execute('DELETE FROM tag_category_members WHERE category = ?', [cat])
            conn.execute('DELETE FROM tag_categories WHERE name = ?', [cat])
            conn.commit()
        finally:
            conn.close()

    try:
        resp = auth_client.post('/api/categories', json={
            'action': 'add_tag',
            'tag_name': tag,
            'cat_name': cat,
        })
        assert resp.status_code == 200, resp.text
        assert resp.json().get('ok') is True

        listing = auth_client.get('/api/categories').json()
        names = {c['name'] for c in listing['categories']}
        assert cat in names, f'parent category row missing after add_tag: {names}'
        assert listing['cat_colors'][cat] == '#999999'
        assert tag in listing['members'].get(cat, [])
    finally:
        _cleanup()
