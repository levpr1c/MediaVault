"""Tests for Content Search tag categorization (R34 namespace prefixes + DB lookup).

Covers src/app/routes/content_search.py per-result categorization:

- 'artist:xxx' without DB record → category 'artist' (namespace prefix strip)
- 'character:y' → 'character'
- 'series:z' → 'copyright'
- unknown prefix ('foo:bar') → uncategorized, no crash
- plain tag without prefix → uncategorized as before (no DB record)

The route hits the shared temp DB (conftest) which has no entries for these
tags, so the DB-lookup branch returns nothing — only the prefix heuristic
can produce a category. No network: ``backends.search_tags`` is faked.
"""

import backends

_R34_ITEM = ['artist:xxx', 'character:y', 'series:z', 'plain_tag', 'foo:bar']


def _fake_search(result: dict):
    async def _search(*args, **kwargs):
        return result

    return _search


def test_r34_namespace_prefixes_categorized(auth_client, monkeypatch):
    """'artist:xxx' → artist, 'character:y' → character, 'series:z' → copyright.

    All without any DB record for the tag.
    """
    fake = _fake_search({'results': [{'id': '1', 'tags': _R34_ITEM}], 'total': 1})
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    item = resp.json()['results']['rule34']['results'][0]
    tbc = item['tags_by_category']

    assert tbc.get('artist') == ['artist:xxx']
    assert tbc.get('character') == ['character:y']
    assert tbc.get('copyright') == ['series:z']


def test_plain_tag_without_prefix_stays_uncategorized(auth_client, monkeypatch):
    """Tag without a namespace prefix and without a DB record → uncategorized."""
    fake = _fake_search({'results': [{'id': '1', 'tags': ['plain_tag']}], 'total': 1})
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    item = resp.json()['results']['rule34']['results'][0]
    tbc = item['tags_by_category']

    assert 'plain_tag' in tbc.get('uncategorized', [])
    assert 'artist' not in tbc
    assert 'copyright' not in tbc


def test_unknown_prefix_goes_uncategorized_no_crash(auth_client, monkeypatch):
    """Unmapped prefix ('foo:bar') → uncategorized, no crash."""
    fake = _fake_search({'results': [{'id': '1', 'tags': ['foo:bar']}], 'total': 1})
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    item = resp.json()['results']['rule34']['results'][0]
    tbc = item['tags_by_category']

    assert 'foo:bar' in tbc.get('uncategorized', [])
    assert tbc.get('uncategorized') == ['foo:bar']


def test_categorized_via_typed_field_wins_over_prefix(auth_client, monkeypatch):
    """Tag already in a typed field (tag_artist) keeps its category — no dupes.

    The 'artist:xxx' tag stays a single entry under 'artist' even though the
    prefix heuristic would produce the same category.
    """
    fake = _fake_search({
        'results': [{'id': '1', 'tags': ['artist:xxx'], 'tag_artist': ['artist:xxx']}],
        'total': 1,
    })
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    item = resp.json()['results']['rule34']['results'][0]
    tbc = item['tags_by_category']

    assert tbc.get('artist') == ['artist:xxx']
    assert 'uncategorized' not in tbc
