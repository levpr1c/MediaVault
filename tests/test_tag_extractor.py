"""Tests for src/app/services/tag_extractor.py (JoyReactor filename parser).

Covers the regex-based parser: extension stripping, trailing numeric-ID
removal, separator normalization, lowercasing, and the edge cases
(no match, unicode, empty input).
"""

from app.services.tag_extractor import extract_tags_from_filename

# ── Basic JoyReactor-style parsing ───────────────────────────────────────


def test_underscore_separated_with_id():
    assert extract_tags_from_filename('tag1_tag2_tag3-12345.jpg') == [
        'tag1', 'tag2', 'tag3',
    ]


def test_underscore_id_variant():
    assert extract_tags_from_filename('tag1_tag2_12345.jpg') == ['tag1', 'tag2']


def test_hyphen_separated():
    assert extract_tags_from_filename('tag1-tag2-tag3-12345.jpg') == [
        'tag1', 'tag2', 'tag3',
    ]


def test_space_separated():
    assert extract_tags_from_filename('tag1 tag2 tag3-12345.jpg') == [
        'tag1', 'tag2', 'tag3',
    ]


def test_mixed_separators():
    assert extract_tags_from_filename('tag1_tag2-tag3 tag4-12345.jpg') == [
        'tag1', 'tag2', 'tag3', 'tag4',
    ]


def test_lowercases_tags():
    assert extract_tags_from_filename('Tag1_TAG2_Tag3-12345.jpg') == [
        'tag1', 'tag2', 'tag3',
    ]


def test_spaces_become_underscores():
    """Spaces are normalized to underscores, i.e. act as separators."""
    assert extract_tags_from_filename('tag one_tag two-12345.jpg') == [
        'tag', 'one', 'tag', 'two',
    ]


def test_no_extension():
    assert extract_tags_from_filename('tag1_tag2_tag3-12345') == [
        'tag1', 'tag2', 'tag3',
    ]


def test_multiple_dots_in_name():
    assert extract_tags_from_filename('tag1.tag2_tag3-12345.jpg') == [
        'tag1.tag2', 'tag3',
    ]


# ── Edge cases ───────────────────────────────────────────────────────────


def test_empty_string():
    assert extract_tags_from_filename('') == []


def test_whitespace_only():
    assert extract_tags_from_filename('   ') == []


def test_single_word_no_separator():
    assert extract_tags_from_filename('justoneword.jpg') == []


def test_single_word_with_id():
    assert extract_tags_from_filename('justoneword-12345.jpg') == []


def test_only_id_no_tags():
    assert extract_tags_from_filename('-12345.jpg') == []


def test_only_extension():
    assert extract_tags_from_filename('.jpg') == []


def test_unicode_tags():
    assert extract_tags_from_filename('кошка_собака_12345.jpg') == [
        'кошка', 'собака',
    ]


def test_unicode_with_id():
    assert extract_tags_from_filename('アニメ_漫画-98765.png') == [
        'アニメ', '漫画',
    ]


def test_trailing_id_without_extension():
    assert extract_tags_from_filename('tag1_tag2-12345') == ['tag1', 'tag2']


def test_id_in_middle_is_kept():
    """A numeric segment that is NOT trailing is treated as a tag."""
    assert extract_tags_from_filename('tag1_12345_tag2-999.jpg') == [
        'tag1', '12345', 'tag2',
    ]
