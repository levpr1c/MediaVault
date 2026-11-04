"""Integrity of the static source registry (`src/sources/`).

Pass 2a adds the registry but changes no call site, so nothing exercises it in
production yet. These tests are the only guard: they pin the table's shape and,
crucially, that every declared client module resolves. A typo in a client path
must fail here, before the plugin loader is deleted, not on the first request
after the migration.
"""

from __future__ import annotations

import importlib.util

import pytest

from sources import (
    ALLOWED_CAPABILITIES,
    SOURCES,
    SourceKind,
    all_sources,
    by_kind,
    comics_source_ids,
    get,
    is_comics,
)


def test_ids_are_non_empty_and_unique() -> None:
    ids = [source.id for source in SOURCES.values()]
    assert ids, 'source registry is empty'
    assert all(source_id.strip() for source_id in ids)
    assert len(set(ids)) == len(ids)


def test_every_kind_is_a_source_kind() -> None:
    for source in SOURCES.values():
        assert isinstance(source.kind, SourceKind), source.id


def test_lookup_helpers_agree_with_the_table() -> None:
    for source in SOURCES.values():
        assert get(source.id) is source
    assert get('not-a-source') is None
    assert all_sources() == tuple(SOURCES.values())
    assert all(source in all_sources() for source in SOURCES.values())


def test_is_comics_true_for_comics_sources_and_false_for_unknown() -> None:
    assert is_comics('nhentai') is True
    assert is_comics('hentaichan') is True
    assert is_comics('rule34') is False
    assert is_comics('not-a-source') is False
    assert is_comics('') is False


def test_comics_source_ids_matches_comics_kind_entries() -> None:
    expected = frozenset(source.id for source in SOURCES.values() if source.kind == SourceKind.COMICS)
    assert comics_source_ids() == expected
    assert 'nhentai' in comics_source_ids()
    assert 'hentaichan' in comics_source_ids()
    assert by_kind(SourceKind.COMICS) == tuple(source for source in SOURCES.values() if source.kind == SourceKind.COMICS)


def test_capabilities_use_only_the_allowed_vocabulary() -> None:
    for source in SOURCES.values():
        assert isinstance(source.capabilities, frozenset), source.id
        assert source.capabilities <= ALLOWED_CAPABILITIES, source.id


@pytest.mark.parametrize('source', all_sources(), ids=lambda source: source.id)
def test_declared_client_module_resolves(source) -> None:
    if source.client is None:
        pytest.skip('client arrives in a later pass')
    assert importlib.util.find_spec(source.client) is not None, (
        f'{source.id}: client module {source.client!r} does not resolve'
    )
