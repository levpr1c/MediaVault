"""Tests for the comics catalogue language bucket.

`GET /api/comics/list` derives `language` from existing `comics.tags` and
`comics.source` columns (no schema migration). The pure helper is asserted
directly and the endpoint is checked against real seeded rows.
"""

from __future__ import annotations

import pytest

from app.services.comic_language import detect_comic_language


@pytest.mark.parametrize(
    ('tags', 'source', 'expected'),
    [
        # Source defaults (no language tags).
        ('', 'hentaichan', 'russian'),
        ('', 'hentailive', 'russian'),  # legacy plugin-era token, same site
        ('', 'nhentai', 'english'),
        ('', 'comics', 'other'),
        ('', 'local', 'other'),
        (None, 'hentaichan', 'russian'),
        # nhentai's own tags.
        ('big breasts,english,translated', 'nhentai', 'english'),
        ('japanese,sole male', 'nhentai', 'other'),
        ('russian,translated', 'nhentai', 'russian'),
        # Namespaced / language:* variants and Russian spellings.
        ('language:russian,comedy', 'nhentai', 'russian'),
        ('lang:en,drama', 'hentaichan', 'english'),
        ('language/ru', 'comics', 'russian'),
        ('язык:русский', 'nhentai', 'russian'),
        ('Язык: Английский', 'hentaichan', 'english'),
        ('language:ja', 'nhentai', 'other'),
        # Explicit tags override the source default in both directions.
        ('english', 'hentaichan', 'english'),
        ('russian', 'nhentai', 'russian'),
        ('chinese', 'nhentai', 'other'),
        # Ordinary tags that merely resemble a language code are ignored.
        ('ru,id,it,on,sole male', 'comics', 'other'),
    ],
)
def test_detect_comic_language(tags, source, expected):
    assert detect_comic_language(tags, source) == expected


@pytest.mark.parametrize('tags', [
    'english,RUSSIAN',
    'language:english,language:russian',
])
def test_russian_wins_a_conflict_deterministically(tags):
    assert detect_comic_language(tags, 'comics') == 'russian'


def _add_comic(auth_client, title: str, source: str) -> int:
    resp = auth_client.post(
        '/api/comics/add',
        json={
            'title': title,
            'paths': [f'Comics/language_test/{title}/001.jpg'],
            'source': source,
            'source_id': '',
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def test_api_comics_list_exposes_language(auth_client):
    hentaichan_id = _add_comic(auth_client, 'LangHC', 'hentaichan')
    legacy_id = _add_comic(auth_client, 'LangLegacy', 'hentailive')
    nhentai_id = _add_comic(auth_client, 'LangNH', 'nhentai')
    tagged_id = _add_comic(auth_client, 'LangTagged', 'nhentai')
    local_id = _add_comic(auth_client, 'LangLocal', 'comics')

    resp = auth_client.post(f'/api/comics/{tagged_id}/tags', json={'tags': 'japanese,comedy'})
    assert resp.status_code == 200, resp.text

    listing = auth_client.get('/api/comics/list')
    assert listing.status_code == 200, listing.text
    by_id = {row['id']: row for row in listing.json()}
    assert by_id[hentaichan_id]['language'] == 'russian'
    assert by_id[legacy_id]['language'] == 'russian'
    assert by_id[nhentai_id]['language'] == 'english'
    assert by_id[tagged_id]['language'] == 'other'
    assert by_id[local_id]['language'] == 'other'
