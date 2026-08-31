"""Unit tests for nhentai gallery page building (page sizes for aspect pre-size)."""

from app.services.content_search_gallery import _build_nhentai_gallery_pages


def test_build_nhentai_gallery_pages_with_sizes():
    """meta with page_urls + page_sizes → width/height by index."""
    meta = {
        'file_url': 'https://i.nhentai.net/1/cover.jpg',
        'page_urls': ['https://i.nhentai.net/1/1.jpg', 'https://i.nhentai.net/1/2.jpg'],
        'page_sizes': [{'w': 1000, 'h': 1500}, {'w': 800, 'h': 1200}],
    }
    pages = _build_nhentai_gallery_pages(meta)
    assert len(pages) == 2
    assert pages[0]['file_url'] == 'https://i.nhentai.net/1/1.jpg'
    assert pages[0]['page_url'] == 'https://i.nhentai.net/1/1.jpg'
    assert pages[0]['poster_url'] == 'https://i.nhentai.net/1/cover.jpg'
    assert pages[0]['type'] == 'image'
    assert pages[0]['width'] == 1000
    assert pages[0]['height'] == 1500
    assert pages[1]['width'] == 800
    assert pages[1]['height'] == 1200


def test_build_nhentai_gallery_pages_mismatched_sizes():
    """len(page_sizes) != len(page_urls) → no crash, width/height None for extras."""
    meta = {
        'file_url': '',
        'page_urls': [
            'https://i.nhentai.net/1/1.jpg',
            'https://i.nhentai.net/1/2.jpg',
            'https://i.nhentai.net/1/3.jpg',
        ],
        'page_sizes': [{'w': 1000, 'h': 1500}],  # shorter than page_urls
    }
    pages = _build_nhentai_gallery_pages(meta)
    assert len(pages) == 3
    assert pages[0]['width'] == 1000
    assert pages[0]['height'] == 1500
    assert pages[1]['width'] is None
    assert pages[1]['height'] is None
    assert pages[2]['width'] is None
    assert pages[2]['height'] is None


def test_build_nhentai_gallery_pages_without_sizes():
    """meta without page_sizes → file_url/page_url present, width/height None."""
    meta = {
        'file_url': 'https://i.nhentai.net/1/cover.jpg',
        'page_urls': ['https://i.nhentai.net/1/1.jpg'],
    }
    pages = _build_nhentai_gallery_pages(meta)
    assert len(pages) == 1
    assert pages[0]['file_url'] == 'https://i.nhentai.net/1/1.jpg'
    assert pages[0]['page_url'] == 'https://i.nhentai.net/1/1.jpg'
    assert pages[0]['poster_url'] == 'https://i.nhentai.net/1/cover.jpg'
    assert pages[0]['type'] == 'image'
    assert pages[0]['width'] is None
    assert pages[0]['height'] is None
