"""Comic preview URLs must use the live /api/thumbnail?path= endpoint (C1).

Regression guard for the Phase B bug: comic previews were switched from the
SSRF-protected `/api/thumbnail?path=` endpoint (src/app/routes/media.py,
AVIF on demand, works always) to a static `/thumbs/{cover}` mount that is
only registered when {media_dir}/thumbs exists on disk — absent in
production → all comic cards rendered broken 404 images.

Content-check of the Vue sources (project convention: no app/backend mock).
"""

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

# Фронт-компоненты, чьи превью комиксов обязаны ходить в живой
# /api/thumbnail?path= (а не в статический mount /thumbs).
_COMIC_PREVIEW_SOURCES = (
    ROOT / 'static/vue/src/mediavault/views/ComicsCatalogView.vue',
    ROOT / 'static/vue/src/content-mgmt/views/ComicsEditorView.vue',
)


@pytest.mark.parametrize('source', _COMIC_PREVIEW_SOURCES, ids=lambda p: p.name)
def test_comic_preview_urls_use_api_thumbnail(source: Path):
    """Компонент строит превью через /api/thumbnail?path= и не содержит /thumbs/."""
    assert source.is_file(), f'vue source missing: {source}'
    text = source.read_text(encoding='utf-8')
    assert 'api/thumbnail?path=' in text, f'{source}: превью не идут через /api/thumbnail?path='
    assert '/thumbs/' not in text, f'{source}: найдена статическая превью-ссылка /thumbs/'
