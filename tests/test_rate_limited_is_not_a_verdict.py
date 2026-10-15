"""A rate-limited answer is NOT a verdict that the post does not exist.

Rule34 answers HTTP 429 when the caller is throttled. The host is perfectly
reachable, so the TCP/TLS probe `source_reachable()` returns True and a gate
built only on that probe treats the site as "asked and answered" — writing a
permanent `tags_found = 0`. Measured on the live corpus: 39 distinct md5 got
429 and 40 negative verdicts were written, with zero `UNREACHABLE` lines.

The booru clients already stamp an `'error'` key on the payload (see
`src/backends/api_raw.py`): `None` on a genuine HTTP-200-empty miss, a short
string like `'http_429'` when the request could not be answered. That key is
the real reachability signal for a lookup that actually ran.
"""

import pytest

import app.services.tagfetch_scan as scan_mod
import app.tasks.tagfetch_gallery as gallery_mod

REL = 'Downloads/Rule34/deadbeefdeadbeefdeadbeefdeadbeef.jpg'
MD5 = 'deadbeefdeadbeefdeadbeefdeadbeef'


def _payload(**over):
    p = {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}, 'error': None}
    p.update(over)
    return p


@pytest.fixture(autouse=True)
def _no_pacing(monkeypatch):
    monkeypatch.setattr(gallery_mod, 'API_DELAY', 0)


def _item(tmp_path):
    f = tmp_path / 'x.jpg'
    f.write_bytes(b'\x00' * 16)
    return {
        'rel_path': REL,
        'filepath': str(f),
        'md5': MD5,
        'fname_md5': MD5,
        'idx': 1,
        'settings': {'credentials': {}},
    }


async def test_a_rate_limited_source_is_not_reported_as_reachable(
    tmp_path, monkeypatch
):
    """RED today: 429 leaves `unreachable` empty and the verdict is written."""
    import backends

    async def fake_fetch(site, md5, settings):
        if site == 'rule34':
            return _payload(error='http_429')
        return _payload()

    monkeypatch.setattr(backends, 'fetch_tags', fake_fetch)

    async def reachable(_site):
        return True

    monkeypatch.setattr(scan_mod, 'source_reachable', reachable)

    res = await gallery_mod._do_lookup(_item(tmp_path))

    assert 'rule34' in res['unreachable']
    assert res['has_tags'] is False


async def test_a_genuine_empty_answer_still_counts_as_reachable(
    tmp_path, monkeypatch
):
    """Counterweight: 200-with-empty is a real miss and MUST stay recordable."""
    import backends

    async def fake_fetch(_site, _md5, _settings):
        return _payload()

    monkeypatch.setattr(backends, 'fetch_tags', fake_fetch)

    async def reachable(_site):
        return True

    monkeypatch.setattr(scan_mod, 'source_reachable', reachable)

    res = await gallery_mod._do_lookup(_item(tmp_path))

    assert res['unreachable'] == []
    assert res['has_tags'] is False
