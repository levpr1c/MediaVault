"""Rule34/E621 category gap closures (GAP-1/2/4/6 audit follow-up).

Covers the four backend gaps where fetched tag categories were dropped:
- GAP-1: comics auto-tagfetch sink stores typed rows (tag_info threaded)
- GAP-2: find_originals response carries tag_info + rows eagerly stored
- GAP-4: e621 tags_by_category persisted on download (both twins);
  realbooru/gelbooru stay heuristic-only (no invented types)
- GAP-6: GET download honors post_id/id (no md5 re-lookup needed)

All HTTP via httpx.MockTransport — no real network, no real keys.
"""

import sqlite3

import httpx
import pytest

from app.config import _DB_PATH

_REAL_ASYNC_CLIENT = httpx.AsyncClient


@pytest.fixture
def install_transport(monkeypatch):
    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))
        return transport

    return _install


@pytest.fixture(autouse=True)
def _clean_r34cg_rows():
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34cg_%'")
        conn.execute("DELETE FROM files WHERE path LIKE '%r34cg%'")
        conn.execute("DELETE FROM auto_scan WHERE path LIKE '%r34cg%'")
        conn.execute("DELETE FROM scan_results WHERE path LIKE '%r34cg%'")
        conn.commit()
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34cg_%'")
        conn.execute("DELETE FROM files WHERE path LIKE '%r34cg%'")
        conn.execute("DELETE FROM auto_scan WHERE path LIKE '%r34cg%'")
        conn.execute("DELETE FROM scan_results WHERE path LIKE '%r34cg%'")
        conn.commit()


def _row(tag):
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT category, source FROM tag_category_members WHERE tag_name = ?', [tag]
        ).fetchone()


def _file_tags(path):
    with sqlite3.connect(_DB_PATH) as conn:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', [path]).fetchone()
        return row[0] if row else None


def _r34_payload(tags, info):
    return httpx.Response(200, json=[{
        'tags': ' '.join(tags), 'file_url': 'https://example.test/full.jpg',
        'preview_url': 'https://example.test/prev.jpg', 'tag_info': info,
    }])


def _booru_handler(r34_tags, r34_info):
    """Rule34 JSON with tag_info; Danbooru empty list (no tags)."""
    def handler(request):
        host = request.url.host
        if 'rule34' in host:
            return _r34_payload(r34_tags, r34_info)
        return httpx.Response(200, json=[])

    return handler


def _patch_media_settings(tmp_path):
    """Point state.settings at tmp media dir + r34 creds; return restore fn."""
    from app import state as app_state

    media_root = tmp_path / 'mv'
    media_root.mkdir(exist_ok=True)
    (media_root / '.keep').write_text('mounted', encoding='utf-8')
    old_media = app_state.settings.get('media_dir')
    old_creds = app_state.settings.get('credentials')
    app_state.settings['media_dir'] = str(media_root)
    app_state.settings['credentials'] = {'rule34': {'uid': '1', 'key': 'k'}}

    def _restore():
        app_state.settings['media_dir'] = old_media
        if old_creds is None:
            app_state.settings.pop('credentials', None)
        else:
            app_state.settings['credentials'] = old_creds

    return media_root, _restore


async def test_gap1_comics_sink_stores_typed_rows(install_transport, tmp_path, monkeypatch):
    """Given r34 fetch with tag_info, When comics bg runs, Then typed rows stored."""
    from app import state as app_state
    from app.tasks import tagfetch_comics as comics_mod
    from app.tasks.tagfetch_comics import _comics_auto_tagfetch_bg

    tags = ['r34cg_comic_a', 'r34cg_comic_b']
    info = [
        {'tag': 'r34cg_comic_a', 'type': 'artist', 'count': 5},
        {'tag': 'r34cg_comic_b', 'type': 'tag', 'count': 9},
    ]
    install_transport(_booru_handler(tags, info))
    media_root, restore = _patch_media_settings(tmp_path)
    rel = 'Comics/r34cg_comic.jpg'
    (media_root / 'Comics').mkdir(exist_ok=True)
    (media_root / rel).write_bytes(b'r34cg-comic-bytes')
    # Neutralize the unrelated restricted-path gate (config._safe_media_path
    # rejects ANY path under Comics/ when allow_restricted=False): GAP-1 is
    # about tag_info threading, not path gating — resolve straight through.
    monkeypatch.setattr(
        comics_mod, '_safe_media_path', lambda rel_path, settings: str(media_root / rel_path))
    try:
        await _comics_auto_tagfetch_bg(str(media_root))
    finally:
        restore()
        import hashlib

        content_md5 = hashlib.md5(b'r34cg-comic-bytes').hexdigest()
        app_state.md5_cache.pop(rel, None)
        app_state.api_cache.pop(f'{content_md5}_r34', None)
        app_state.api_cache.pop(f'{content_md5}_dan', None)
    stored = _file_tags(rel)
    assert stored is not None and all(t in stored for t in tags)
    assert _row('r34cg_comic_a') == ('artist', 'rule34')
    assert _row('r34cg_comic_b') == ('general', 'rule34')


async def test_gap2_find_originals_carries_tag_info_and_stores(install_transport, tmp_path):
    """Given sample file + r34 tag_info, When task runs, Then result has tag_info + rows."""
    from app import state as app_state
    from app.tasks.find_originals import find_sample_originals_task

    md5 = 'c' * 32
    rel = f'Downloads/r34cg_sample_{md5}.jpg'
    tags = ['r34cg_orig_a', 'r34cg_orig_c']
    info = [
        {'tag': 'r34cg_orig_a', 'type': 'artist', 'count': 3},
        {'tag': 'r34cg_orig_c', 'type': 'copyright', 'count': 4},
    ]
    install_transport(_booru_handler(tags, info))
    media_root, restore = _patch_media_settings(tmp_path)
    (media_root / 'Downloads').mkdir(exist_ok=True)
    (media_root / rel).write_bytes(b'r34cg-sample-bytes')
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
            [rel, f'sample_{md5}.jpg', 'image', 18, 0, ''],
        )
        conn.commit()
    task_id = 'r34cg-task'
    try:
        await find_sample_originals_task(task_id)
        progress = app_state.find_originals_progress[task_id]
    finally:
        restore()
        app_state.find_originals_progress.pop(task_id, None)
    assert progress['status'] == 'done'
    originals = progress['results'][md5]['originals']
    r34_entry = next(o for o in originals if o['source'] == 'rule34')
    assert r34_entry['tag_info'] == {'r34cg_orig_a': 'artist', 'r34cg_orig_c': 'copyright'}
    assert _row('r34cg_orig_a') == ('artist', 'rule34')
    assert _row('r34cg_orig_c') == ('copyright', 'rule34')


async def test_gap4_e621_buckets_persisted_on_download(install_transport, tmp_path, monkeypatch):
    """Given e621 buckets, When _download_content runs, Then source='e621' rows."""
    from app.services import content_search_download as mod

    def handler(request):
        return httpx.Response(200, content=b'r34cg-e621-bytes')

    install_transport(handler)
    tmp_path.joinpath('.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(mod, 'load_settings', lambda: {
        'media_dir': str(tmp_path), 'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
    })
    res = await mod._download_content(
        'http://x/r34cg_e621.jpg', 'e621', 'r34cg_e621_a,r34cg_e621_b',
        {'artist': ['r34cg_e621_a'], 'general': ['r34cg_e621_b']},
    )
    assert res['tags_saved'] is True
    assert _row('r34cg_e621_a') == ('artist', 'e621')
    assert _row('r34cg_e621_b') == ('general', 'e621')


async def test_gap4_e621_buckets_persisted_on_bg_twin(install_transport, tmp_path, monkeypatch):
    """Given e621 buckets, When bg_download_file runs, Then source='e621' rows."""
    from app.tasks import content_search_dl_file as mod

    def handler(request):
        return httpx.Response(200, content=b'r34cg-e621-bg-bytes')

    install_transport(handler)
    tmp_path.joinpath('.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(mod, 'load_settings', lambda: {
        'media_dir': str(tmp_path), 'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
    })
    res = await mod.bg_download_file(
        'http://x/r34cg_e621_bg.jpg', 'e621', 'r34cg_e621_c',
        {'character': ['r34cg_e621_c']},
    )
    assert res['tags_saved'] is True
    assert _row('r34cg_e621_c') == ('character', 'e621')


async def test_gap4_realbooru_stays_heuristic_only(install_transport, tmp_path, monkeypatch):
    """Given realbooru buckets, When download runs, Then no typed rows invented."""
    from app.services import content_search_download as mod

    def handler(request):
        return httpx.Response(200, content=b'r34cg-rb-bytes')

    install_transport(handler)
    tmp_path.joinpath('.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(mod, 'load_settings', lambda: {
        'media_dir': str(tmp_path), 'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
    })
    res = await mod._download_content(
        'http://x/r34cg_rb.jpg', 'realbooru', 'r34cg_rb_a',
        {'artist': ['r34cg_rb_a']},
    )
    assert res['tags_saved'] is True
    assert _row('r34cg_rb_a') is None


async def test_gap6_get_download_honors_post_id(install_transport, tmp_path, monkeypatch, auth_client):
    """Given GET download with post_id, When called, Then by-id lookup categorizes."""
    from app.services import content_search_download as mod

    seen_urls = []
    tags = ['r34cg_get_a', 'r34cg_get_c']
    info = [
        {'tag': 'r34cg_get_a', 'type': 'artist', 'count': 2},
        {'tag': 'r34cg_get_c', 'type': 'copyright', 'count': 3},
    ]

    def handler(request):
        seen_urls.append(str(request.url))
        if 'rule34' in request.url.host:
            return _r34_payload(tags, info)
        return httpx.Response(200, content=b'r34cg-get-bytes')

    install_transport(handler)
    tmp_path.joinpath('.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(mod, 'load_settings', lambda: {
        'media_dir': str(tmp_path), 'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
        'credentials': {'rule34': {'uid': '1', 'key': 'k'}},
    })
    resp = auth_client.get('/api/content-mgmt/search/download', params={
        'url': 'http://x/r34cg_get.jpg', 'source': 'r34',
        'tags': ','.join(tags), 'post_id': '777',
    })
    assert resp.status_code == 200
    assert any('id=777' in u and 'fields=tag_info' in u for u in seen_urls), seen_urls
    assert _row('r34cg_get_a') == ('artist', 'rule34')
    assert _row('r34cg_get_c') == ('copyright', 'rule34')
