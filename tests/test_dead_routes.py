"""C6 regression: dead routes return 404, live SPA paths stay 200.

Plan: post-b-fixes-permissions-setup.md, todo 6 (C6 — Удаление мёртвых
роутов). Removed in C6: /mediavault/view, /nhentai-search,
/content-mgmt/search, /content-mgmt/search-legacy, /content-mgmt/comics-tags.

The catchall at pages.py (content_mgmt_catchall) now serves the SPA shell
only for a whitelist of live routes and raises HTTP 404 for anything else.
"""

import re
from pathlib import Path

# ── Deleted URLs (C6) ─────────────────────────────────────────────────

DEAD_URLS = [
    '/mediavault/view',
    '/nhentai-search',
    '/content-mgmt/search',
    '/content-mgmt/search-legacy',
    '/content-mgmt/comics-tags',
]

# ── Live SPA paths that must keep returning the shell (200) ───────────

LIVE_SPA_PATHS = [
    '/content-mgmt/',
    '/content-mgmt/tags',
    '/content-mgmt/tags-manage',
    '/content-mgmt/tag-categories',
    '/content-mgmt/tags-group',
    '/content-mgmt/tag-aliases',
    '/content-mgmt/comics',
    '/content-mgmt/comics-edit',
    '/content-mgmt/tagfetch',
]


def test_dead_routes_return_404(auth_client):
    """GET each deleted URL → 404 (no redirect, no SPA shell)."""
    for url in DEAD_URLS:
        response = auth_client.get(url, follow_redirects=False)
        assert response.status_code == 404, f'{url} → {response.status_code}'


def test_live_spa_paths_return_200(auth_client):
    """GET each live CM SPA path → 200 (shell, not redirect)."""
    for path in LIVE_SPA_PATHS:
        response = auth_client.get(path)
        assert response.status_code == 200, f'{path} → {response.status_code}'


def test_home_renders_three_mediavault_search_links(auth_client):
    """home.html: all search links point to the MV search (C6, Q13).

    Old /content-mgmt/search and /nhentai-search URLs were replaced with
    /mediavault/search and /mediavault/search?site=nhentai. The template
    source carries 3 search links (admin block: Images + NHentai; shared
    block: Content Search) — the admin render shows 2 of them (the third
    lives in the non-admin {% else %} branch).
    """
    response = auth_client.get('/')
    assert response.status_code == 200
    # Rendered admin view: 2 MV search links (block is admin-gated)
    rendered = re.findall(r'href="/mediavault/search', response.text)
    assert len(rendered) >= 2, f'expected >=2 links, got {len(rendered)}'
    # Template source: all 3 search links point at MV search
    tpl = (Path(__file__).parent.parent / 'templates' / 'home.html').read_text(encoding='utf-8')
    assert len(re.findall(r'href="/mediavault/search', tpl)) == 3


def test_home_has_no_dead_route_links(auth_client):
    """home.html must not reference any deleted URL."""
    response = auth_client.get('/')
    assert response.status_code == 200
    for dead in DEAD_URLS:
        assert dead not in response.text, f'home.html still links to deleted {dead}'


def test_lightbox_opensource_uses_api_media():
    """Lightbox openSource (C6): /mediavault/view → /api/media?path=.

    Source-level regression: the Vue lightbox opens the original file via
    the media API instead of the deleted /mediavault/view page.
    """
    lightbox = Path(__file__).parent.parent / 'static' / 'vue' / 'src' / 'components' / 'Lightbox.vue'
    src = lightbox.read_text(encoding='utf-8')
    assert '/mediavault/view' not in src, 'Lightbox.vue still references deleted /mediavault/view'
    assert "'/api/media?path=' +" in src, 'Lightbox.vue openSource must use /api/media?path='
