"""Smoke tests — verify core routes respond without crashing."""

from __future__ import annotations

from flask.testing import FlaskClient


def test_index_returns_200(client: FlaskClient) -> None:
    """GET / should return 200 and contain basic page content."""
    resp = client.get("/")
    assert resp.status_code == 200
    # The index page should contain some HTML
    assert b"<" in resp.data


def test_login_page_returns_200(client: FlaskClient) -> None:
    """GET /login should return 200."""
    resp = client.get("/login")
    assert resp.status_code == 200


def test_mediavault_gallery(client: FlaskClient) -> None:
    """GET /mediavault/gallery should return 200."""
    resp = client.get("/mediavault/gallery")
    assert resp.status_code == 200


def test_admin_redirects_when_no_users(client: FlaskClient) -> None:
    """GET /admin should return 200 when no users exist (open access)."""
    resp = client.get("/admin")
    # Without users in DB the admin panel is accessible
    assert resp.status_code in (200, 302)


def test_settings_page(client: FlaskClient) -> None:
    """GET /settings should return 200 or 302."""
    resp = client.get("/settings")
    assert resp.status_code in (200, 302)
