"""C6 regression: dead routes return 404, live SPA paths stay 200.

Plan: post-b-fixes-permissions-setup.md, todo 6 (C6 — Удаление мёртвых
роутов). Removed in C6: /mediavault/view, /nhentai-search,
/content-mgmt/search, /content-mgmt/search-legacy, /content-mgmt/comics-tags.
/content-mgmt/tag-aliases joined the dead set when the tag-aliases feature
(router + view) was deleted; it is no longer in _LIVE_CM_SPA_PATHS.

The catchall at pages.py (content_mgmt_catchall) now serves the SPA shell
only for a whitelist of live routes and raises HTTP 404 for anything else.
"""

from pathlib import Path

# ── Deleted URLs (C6) ─────────────────────────────────────────────────

DEAD_URLS = [
    '/mediavault/view',
    '/nhentai-search',
    '/content-mgmt/search',
    '/content-mgmt/search-legacy',
    '/content-mgmt/comics-tags',
    '/content-mgmt/tag-aliases',
]

# ── Live SPA paths that must keep returning the shell (200) ───────────

LIVE_SPA_PATHS = [
    '/content-mgmt/',
    '/content-mgmt/tags',
    '/content-mgmt/tags-manage',
    '/content-mgmt/tag-categories',
    '/content-mgmt/tags-group',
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
    """home.html SPA shell + routes.ts: search links point to MV search (C6, Q13).

    Original test (C6): the old home.html template carried 3 search links
    directly in its HTML (admin block: Images + NHentai; shared block:
    Content Search). All pointed at /mediavault/search.

    After C2 (portal-home): home.html is now a standalone SPA shell —
    ``<div id="mv-home">`` + portal.js. Legacy <a> links no longer exist
    in the server-rendered HTML; they live in the Vue frontend at
    ``static/vue/src/portal/routes.ts`` (SECTIONS array → AppRoute.href).
    This test verifies the same guarantee in two parts:
      1. The SPA shell renders (200) and loads portal.js.
      2. routes.ts defines /mediavault/search and contains NO dead URLs.
    """
    # ── Part 1: SPA shell renders ──────────────────────────────────
    response = auth_client.get('/')
    assert response.status_code == 200
    assert 'id="mv-home"' in response.text, 'home page missing #mv-home SPA mount'
    assert '/static/dist/portal/assets/portal.js' in response.text, 'home page missing portal.js'

    # ── Part 2: routes.ts contains /mediavault/search ──────────────
    routes_ts = (
        Path(__file__).parent.parent / 'static' / 'vue' / 'src' / 'portal' / 'routes.ts'
    ).read_text(encoding='utf-8')
    assert 'href: \'/mediavault/search\'' in routes_ts, (
        'routes.ts must define a /mediavault/search route'
    )
    # No dead URLs leaked into the frontend routes
    for dead in DEAD_URLS:
        assert dead not in routes_ts, f'routes.ts still references deleted {dead}'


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
