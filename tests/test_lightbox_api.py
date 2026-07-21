"""Tests for lightbox-related API endpoints.

Covers:
  - GET /api/media       — serve media file content
  - GET /api/fileinfo    — file metadata + tags
  - GET /api/thumbnail   — serve thumbnail (or original)
  - POST /api/tags       — add/remove tags (admin only)
  - GET /api/categories  — tag categories with members
"""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

import pytest
from flask.testing import FlaskClient
from PIL import Image


# ── GET /api/media ──────────────────────────────────────────────────────────


class TestApiMedia:
    def test_returns_200_for_existing_file(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/media?path={sample_image}")
        assert resp.status_code == 200
        assert len(resp.data) > 0

    def test_returns_image_bytes(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/media?path={sample_image}")
        img = Image.open(__import__("io").BytesIO(resp.data))
        assert img.size == (64, 48)

    def test_returns_404_for_nonexistent_file(self, client: FlaskClient, tmp_path: Path) -> None:
        bad = tmp_path / "no_such_file.png"
        resp = client.get(f"/api/media?path={bad}")
        assert resp.status_code == 404

    def test_returns_404_when_no_path_param(self, client: FlaskClient) -> None:
        resp = client.get("/api/media")
        assert resp.status_code == 404

    def test_sets_cache_control_header(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/media?path={sample_image}")
        assert "Cache-Control" in resp.headers

    def test_sets_etag_header(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/media?path={sample_image}")
        assert "ETag" in resp.headers


# ── GET /api/fileinfo ───────────────────────────────────────────────────────


class TestApiFileinfo:
    def test_returns_200_for_existing_file(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.get(f"/api/fileinfo?path={sample_image_in_db}")
        assert resp.status_code == 200

    def test_returns_json_with_expected_keys(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.get(f"/api/fileinfo?path={sample_image_in_db}")
        data = resp.get_json()
        assert isinstance(data, dict)
        assert "size" in data
        assert "dimensions" in data

    def test_returns_image_dimensions(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.get(f"/api/fileinfo?path={sample_image_in_db}")
        data = resp.get_json()
        assert "64" in data["dimensions"]
        assert "48" in data["dimensions"]

    def test_returns_db_tags_when_file_in_db(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.get(f"/api/fileinfo?path={sample_image_in_db}")
        data = resp.get_json()
        assert "db_tags" in data
        assert "test_tag" in data["db_tags"]

    def test_returns_400_when_no_path(self, client: FlaskClient) -> None:
        resp = client.get("/api/fileinfo")
        assert resp.status_code == 400

    def test_returns_404_for_nonexistent_file(self, client: FlaskClient, tmp_path: Path) -> None:
        bad = tmp_path / "ghost.png"
        resp = client.get(f"/api/fileinfo?path={bad}")
        assert resp.status_code == 404

    def test_returns_tag_categories_when_file_tagged(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.get(f"/api/fileinfo?path={sample_image_in_db}")
        data = resp.get_json()
        assert "tag_categories" in data
        assert isinstance(data["tag_categories"], dict)


# ── GET /api/thumbnail ──────────────────────────────────────────────────────


class TestApiThumbnail:
    def test_returns_200_for_existing_image(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/thumbnail?path={sample_image}")
        assert resp.status_code == 200
        assert len(resp.data) > 0

    def test_returns_404_for_nonexistent(self, client: FlaskClient, tmp_path: Path) -> None:
        resp = client.get(f"/api/thumbnail?path={tmp_path / 'nope.png'}")
        assert resp.status_code == 404

    def test_returns_404_when_no_path_param(self, client: FlaskClient) -> None:
        resp = client.get("/api/thumbnail")
        assert resp.status_code == 404

    def test_sets_cache_control_header(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/thumbnail?path={sample_image}")
        assert "Cache-Control" in resp.headers

    def test_sets_etag_header(self, client: FlaskClient, sample_image: Path) -> None:
        resp = client.get(f"/api/thumbnail?path={sample_image}")
        assert "ETag" in resp.headers


# ── POST /api/tags ──────────────────────────────────────────────────────────


class TestApiTags:
    def test_adds_tags_when_admin(self, admin_client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = admin_client.post("/api/tags", json={
            "path": str(sample_image_in_db),
            "tags": ["new_tag"],
            "action": "add",
        })
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["ok"] is True
        assert "new_tag" in data["tags"]

    def test_removes_tags_when_admin(self, admin_client: FlaskClient, sample_image_in_db: Path) -> None:
        admin_client.post("/api/tags", json={
            "path": str(sample_image_in_db),
            "tags": ["test_tag"],
            "action": "remove",
        })
        resp = admin_client.get(f"/api/fileinfo?path={sample_image_in_db}")
        data = resp.get_json()
        assert "test_tag" not in data.get("db_tags", "")

    def test_returns_403_without_admin_role(self, client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = client.post("/api/tags", json={
            "path": str(sample_image_in_db),
            "tags": ["sneaky"],
            "action": "add",
        })
        assert resp.status_code == 403

    def test_returns_400_when_no_body(self, admin_client: FlaskClient) -> None:
        resp = admin_client.post(
            "/api/tags",
            data=b"",
            content_type="application/json",
        )
        assert resp.status_code == 400

    def test_returns_400_when_missing_path(self, admin_client: FlaskClient) -> None:
        resp = admin_client.post("/api/tags", json={"tags": ["x"], "action": "add"})
        assert resp.status_code == 400

    def test_returns_400_when_missing_tags(self, admin_client: FlaskClient, sample_image_in_db: Path) -> None:
        resp = admin_client.post("/api/tags", json={
            "path": str(sample_image_in_db),
            "action": "add",
        })
        assert resp.status_code == 400

    def test_returns_404_when_file_not_in_db(self, admin_client: FlaskClient, sample_image: Path) -> None:
        resp = admin_client.post("/api/tags", json={
            "path": str(sample_image),
            "tags": ["x"],
            "action": "add",
        })
        assert resp.status_code == 404


# ── GET /api/categories ─────────────────────────────────────────────────────


class TestApiCategories:
    def test_returns_200(self, client: FlaskClient) -> None:
        resp = client.get("/api/categories")
        assert resp.status_code == 200

    def test_returns_expected_structure(self, client: FlaskClient) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        assert isinstance(data, dict)
        assert "categories" in data
        assert "members" in data
        assert "cat_colors" in data
        assert "cat_map" in data

    def test_returns_empty_when_no_categories(self, client: FlaskClient) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        assert data["categories"] == []
        assert data["members"] == {}
        assert data["cat_colors"] == {}
        assert data["cat_map"] == {}

    def test_returns_inserted_categories(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        names = [c["name"] for c in data["categories"]]
        assert "artist" in names
        assert "copyright" in names

    def test_returns_category_colors(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        assert data["cat_colors"]["artist"] == "#ff6600"
        assert data["cat_colors"]["copyright"] == "#cc00cc"

    def test_returns_members(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        assert "some_artist" in data["members"]["artist"]
        assert "some_series" in data["members"]["copyright"]

    def test_returns_cat_map(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories")
        data = resp.get_json()
        assert data["cat_map"]["some_artist"] == "artist"
        assert data["cat_map"]["some_series"] == "copyright"

    def test_filters_by_sources_param(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories?sources=auto")
        data = resp.get_json()
        assert len(data["categories"]) == 2

    def test_empty_sources_returns_no_members(self, client: FlaskClient, sample_categories: None) -> None:
        resp = client.get("/api/categories?sources=manual")
        data = resp.get_json()
        for cat_name, members in data["members"].items():
            assert members == []
