"""Built-in source registry — the plugin loader is gone; this is the table.

Public surface: ``SourceKind``, ``Source``, ``SOURCES`` and the lookup helpers.
"""

from .registry import (
    ALLOWED_CAPABILITIES,
    SOURCES,
    Source,
    SourceKind,
    all_sources,
    by_kind,
    comics_source_ids,
    get,
    is_comics,
)

__all__ = [
    'ALLOWED_CAPABILITIES',
    'SOURCES',
    'Source',
    'SourceKind',
    'all_sources',
    'by_kind',
    'comics_source_ids',
    'get',
    'is_comics',
]
