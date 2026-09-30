"""Gallery-v4 SPA shell route.

`GET /mediavault/gallery-v4` serves the `templates/mediavault.html` shell;
only the path and the `subview` render kwarg differ from sibling gallery
shells. vue-router dispatches on the URL alone, so `subview` is inert —
the test pins the shell contract, not the SPA view.
"""

ASSET = '/static/dist/mediavault/assets/mediavault.js'


def test_gallery_v4_shell_served_for_authenticated(auth_client):
    """200 + the mediavault SPA shell (id="app" + the built entry script)."""
    resp = auth_client.get('/mediavault/gallery-v4')

    assert resp.status_code == 200, resp.text
    body = resp.text
    assert 'id="app"' in body
    assert ASSET in body


def test_gallery_v4_redirects_unauthenticated(client):
    """auth_redirect_middleware answers 303 → /login (src/app/__init__.py:233-259)."""
    resp = client.get('/mediavault/gallery-v4', follow_redirects=False)

    assert resp.status_code == 303, resp.text
    assert '/login' in resp.headers['location']
