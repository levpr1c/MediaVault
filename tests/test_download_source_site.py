"""Stamp source_site at download-save time (gallery-vue W5-T20, recon branch A).

Covers the single choke point app.services.db_index.index_downloaded_file
plus pass-through of the raw `source` at all 5 twin families
(sync/async single-file, sync/async manga, joyreactor, plugin):

- canonical_source_site(): known raws map (r34->rule34, dan->danbooru,
  nhentai, eh->ehentai, realbooru/gelbooru/e621, joyreactor); plugin site
  passes through lowercased; unknown -> None (stored as NULL).
- INSERT branch writes source_site; unknown/absent source -> NULL.
- UPDATE branch backfills via COALESCE (never clobbers a set value);
  unknown source leaves the column untouched.
- content_rating is NOT written here (unavailable at write time).
- download_original.py / tagfetch_save.py are separate writers (recon 2f)
  and are explicitly out of scope — not touched, not tested here.

No real HTTP: httpx is faked per twin; no real DB writes in twin tests
(index writer + session are faked, real files land in tmp_path only).
"""

import pytest

from app.services.db_index import canonical_source_site, index_downloaded_file

# ── Fakes ────────────────────────────────────────────────────────────────


class _FakeResult:
    lastrowid = 1

    def fetchone(self):
        return None


class _FakeSession:
    """Captures (sql, params); never touches a real DB."""

    def __init__(self):
        self.calls = []

    async def execute(self, sql, params=None):
        self.calls.append((str(sql), dict(params or {})))
        return _FakeResult()

    async def commit(self):
        return None


class _FakeSessionCM:
    def __init__(self, session):
        self._session = session

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, *exc_info):
        return False


def _probe_file(tmp_path, name='probe.bin'):
    p = tmp_path / name
    p.write_bytes(b'w5t20-probe-bytes')
    return str(p)


async def _run_index(tmp_path, **kwargs):
    session = _FakeSession()
    target = _probe_file(tmp_path)
    kwargs.setdefault('rel_path', 'Downloads/Rule34/probe.bin')
    kwargs.setdefault('target_path', target)
    kwargs.setdefault('ftype', 'video')
    res = await index_downloaded_file(session, **kwargs)
    return session, res


def _index_capture():
    captured = {}

    async def _fake(session, **kwargs):
        captured.update(kwargs)
        return {'merged': 'x', 'added': 1, 'width': 0, 'height': 0, 'size': 3}

    return captured, _fake


def _tmp_settings(tmp_path):
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / '.keep').write_text('mounted', encoding='utf-8')
    return {
        'media_dir': str(tmp_path),
        'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery',
        'comics_dir': 'Comics',
    }


class _FakeStreamResp:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    def raise_for_status(self):
        return None

    async def aiter_bytes(self, chunk_size=8192):
        yield b'fake-bytes'


class _FakeSingleClient:
    """httpx.AsyncClient stand-in for the single-file twins (stream GET)."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    def stream(self, *args, **kwargs):
        return _FakeStreamResp()


class _FakeMangaResp:
    status_code = 200
    content = b'fake-page-bytes'

    def raise_for_status(self):
        return None

    def json(self):
        return {'tags': [{'name': 'tag_a', 'type': 'tag'}], 'pages': [{'path': 'galleries/1/1.jpg'}]}


class _FakeMangaClient:
    """httpx.AsyncClient stand-in for the manga twins (api GET + page GET)."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def get(self, *args, **kwargs):
        return _FakeMangaResp()


# ── canonical_source_site() ──────────────────────────────────────────────


@pytest.mark.parametrize(('raw', 'expected'), [
    ('r34', 'rule34'),
    ('dan', 'danbooru'),
    ('nhentai', 'nhentai'),
    ('eh', 'ehentai'),
    ('realbooru', 'realbooru'),
    ('gelbooru', 'gelbooru'),
    ('e621', 'e621'),
    ('joyreactor', 'joyreactor'),
    ('R34', 'rule34'),
    (' Dan ', 'danbooru'),
    ('rule34', 'rule34'),
    ('hentailive', 'hentailive'),
    ('SomePlugin9', 'someplugin9'),
])
def test_canonical_maps_known_and_plugin_passthrough(raw, expected):
    assert canonical_source_site(raw) == expected


@pytest.mark.parametrize('raw', [None, '', '   ', '!!!', 'a b', 'site/x', 123])
def test_canonical_unknown_is_none(raw):
    assert canonical_source_site(raw) is None


# ── Writer: INSERT branch ────────────────────────────────────────────────


async def test_insert_carries_canonical_site(tmp_path):
    """Given: new file + source='r34'. When: INSERT. Then: source_site='rule34'."""
    session, _res = await _run_index(tmp_path, existing=None, source='r34')
    assert len(session.calls) == 1
    sql, params = session.calls[0]
    assert sql.startswith('INSERT INTO files')
    assert params['source_site'] == 'rule34'


async def test_insert_plugin_site_as_is(tmp_path):
    session, _res = await _run_index(tmp_path, existing=None, source='HentaiLive')
    _sql, params = session.calls[0]
    assert params['source_site'] == 'hentailive'


async def test_insert_unknown_source_is_null(tmp_path):
    """Given: source='!!!'. When: INSERT. Then: source_site NULL (None)."""
    session, _res = await _run_index(tmp_path, existing=None, source='!!!')
    _sql, params = session.calls[0]
    assert params['source_site'] is None


async def test_insert_without_source_keeps_old_behavior(tmp_path):
    """Given: caller passes no source (additive default). Then: NULL, no crash."""
    session, _res = await _run_index(tmp_path, existing=None)
    _sql, params = session.calls[0]
    assert params['source_site'] is None


async def test_insert_never_writes_content_rating(tmp_path):
    session, _res = await _run_index(tmp_path, existing=None, source='r34')
    sql, params = session.calls[0]
    assert 'content_rating' not in sql
    assert 'content_rating' not in params
    assert 'content_class' not in sql


# ── Writer: UPDATE branch ────────────────────────────────────────────────


async def test_update_backfills_null_site(tmp_path):
    """Given: existing row w/o site (plugin-twin shape) + source='dan'.
    When: UPDATE. Then: COALESCE backfill to 'danbooru'."""
    existing = {'tags': '', 'width': 0, 'height': 0}
    session, _res = await _run_index(tmp_path, existing=existing, source='dan')
    assert len(session.calls) == 1
    sql, params = session.calls[0]
    assert sql.startswith('UPDATE files SET')
    assert 'COALESCE(source_site, :source_site)' in sql
    assert params['source_site'] == 'danbooru'


async def test_update_backfill_never_clobbers(tmp_path):
    """COALESCE form proves a set value survives re-index (no overwrite)."""
    existing = {'tags': 'a', 'width': 1, 'height': 1, 'source_site': 'rule34'}
    session, _res = await _run_index(tmp_path, existing=existing, source='r34')
    sql, params = session.calls[0]
    assert 'COALESCE(source_site, :source_site)' in sql
    assert 'source_site=:source_site' not in sql.replace('COALESCE(source_site, :source_site)', '')
    assert params['source_site'] == 'rule34'


async def test_update_unknown_source_leaves_column_untouched(tmp_path):
    """Given: source='!!!'. When: UPDATE. Then: no source_site in SQL at all."""
    existing = {'tags': '', 'width': 0, 'height': 0}
    session, _res = await _run_index(tmp_path, existing=existing, source='!!!')
    sql, _params = session.calls[0]
    assert 'source_site' not in sql


# ── Twins pass raw source through ────────────────────────────────────────


async def test_single_file_sync_passes_raw_source(tmp_path, monkeypatch):
    from app.services import content_search_download as mod

    captured, fake = _index_capture()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'find_file_in_db', _no_existing)
    monkeypatch.setattr(mod, 'load_settings', lambda: _tmp_settings(tmp_path))
    monkeypatch.setattr(mod.httpx, 'AsyncClient', _FakeSingleClient)

    res = await mod._download_content('http://x/f.jpg', 'r34', 'tag1', {})
    assert not isinstance(res, dict) or res.get('tags_saved') is True
    assert captured['source'] == 'r34'


async def test_single_file_async_twin_passes_raw_source(tmp_path, monkeypatch):
    from app.tasks import content_search_dl_file as mod

    captured, fake = _index_capture()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'find_file_in_db', _no_existing)
    monkeypatch.setattr(mod, 'load_settings', lambda: _tmp_settings(tmp_path))
    monkeypatch.setattr(mod.httpx, 'AsyncClient', _FakeSingleClient)

    res = await mod.bg_download_file('http://x/f.jpg', 'dan', 'tag1', {})
    assert res['tags_saved'] is True
    assert captured['source'] == 'dan'


async def test_manga_sync_passes_nhentai(tmp_path, monkeypatch):
    from app.services import content_search_download as mod

    captured, fake = _index_capture()
    fake_session = _FakeSession()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'find_file_in_db', _no_existing)
    monkeypatch.setattr(mod, 'load_settings', lambda: _tmp_settings(tmp_path))
    monkeypatch.setattr(mod, 'get_async_session', lambda: _FakeSessionCM(fake_session))
    monkeypatch.setattr(mod.httpx, 'AsyncClient', _FakeMangaClient)

    res = await mod.download_manga('99', '1', 1, 'T', 'front')
    assert res['ok'] is True
    assert captured['source'] == 'nhentai'


async def test_manga_async_twin_passes_nhentai(tmp_path, monkeypatch):
    from app.tasks import content_search_dl_manga as mod

    captured, fake = _index_capture()
    fake_session = _FakeSession()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'find_file_in_db', _no_existing)
    monkeypatch.setattr(mod, 'load_settings', lambda: _tmp_settings(tmp_path))
    monkeypatch.setattr(mod, 'get_async_session', lambda: _FakeSessionCM(fake_session))
    monkeypatch.setattr(mod.httpx, 'AsyncClient', _FakeMangaClient)

    res = await mod.bg_download_manga('99', '1', 1, 'T', 'front')
    assert res['ok'] is True
    assert captured['source'] == 'nhentai'


async def test_joyreactor_twin_passes_joyreactor(tmp_path, monkeypatch):
    from app.tasks import content_search_dl_joyreactor as mod

    captured, fake = _index_capture()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'find_file_in_db', _no_existing)

    async def _fake_factory(_settings):
        return _FakeJRClient()

    monkeypatch.setattr(mod, 'get_joyreactor_client', _fake_factory)
    monkeypatch.setattr(mod.httpx, 'AsyncClient', _FakeJoyClient)

    res = await mod.bg_download_joyreactor('42', 'T', 'fate', _tmp_settings(tmp_path), mode='files')
    assert res['ok'] is True
    assert captured['source'] == 'joyreactor'


async def test_plugin_twin_passes_site_through(tmp_path, monkeypatch):
    from app.tasks import content_search_dl_plugin as mod

    captured, fake = _index_capture()
    fake_session = _FakeSession()
    monkeypatch.setattr(mod, 'index_downloaded_file', fake)
    monkeypatch.setattr(mod, 'load_settings', lambda: _tmp_settings(tmp_path))
    monkeypatch.setattr(mod, 'get_async_session', lambda: _FakeSessionCM(fake_session))

    res = await mod.bg_download_plugin('hentailive', 'http://x/m/1', 'T', 'front', _FakeScraper())
    assert res['ok'] is True
    assert captured['source'] == 'hentailive'
    assert canonical_source_site(captured['source']) == 'hentailive'


# ── Twin fakes (module-level so tests stay flat) ─────────────────────────


async def _no_existing(_path):
    return None


class _FakeJoyContent:
    url = 'http://x/pic.jpg'
    content_type = 'image'


class _FakeJoyPost:
    numeric_id = 42
    title = 'T'
    tags = []


class _FakeJoyDetails:
    post = _FakeJoyPost()
    contents = [_FakeJoyContent()]


class _FakeJoyClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def get(self, *args, **kwargs):
        return _FakeJoyBytesResp()

    @staticmethod
    def _build_slug(post):
        return 'probe'


class _FakeJoyBytesResp:
    content = b'fake-joy-bytes'

    def raise_for_status(self):
        return None


class _FakeJRClient(_FakeJoyClient):
    async def login(self):
        return True

    async def get_post(self, post_id):
        return _FakeJoyDetails()


class _FakeScraper:
    def get_pages(self, _url):
        return [{'page_number': 1, 'type': 'image', 'cdn_url': 'http://x/1.jpg'}]

    def get_details(self, _url):
        return None

    def download_image(self, _url):
        return b'fake-plugin-bytes'

    def _extract_manga_id(self, _url):
        return '7'
