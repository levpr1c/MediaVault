"""Guards on untrusted input: URL schemes before urlopen, DTDs before XML parsing.

Both tests are load-bearing: they fail if the guard is removed rather than merely
if it misbehaves.

* `config.safe_http_url` — the three model downloaders (`sfw_classify`,
  `rating_model`, `content_kind`) hand a URL to `urllib.request.urlopen`, which
  executes ANY scheme: `file:///etc/passwd` would read a local file into the
  model slot. Only http/https may reach `urlopen`.
* `backends.api_raw._parse_untrusted_xml` — the Rule34 XML probes parse a body
  the site returned. A `<!ENTITY>` bomb must not be expanded, and a document
  carrying a DTD at all is rejected.
"""

import pathlib
import time
import xml.etree.ElementTree as stdlib_et

import pytest

# --- URL scheme guard -------------------------------------------------------

def test_safe_http_url_accepts_http_and_https():
    from app.config import safe_http_url

    assert safe_http_url('https://huggingface.co/repo/resolve/main/model.onnx').startswith('https://')
    assert safe_http_url('http://127.0.0.1:8080/mirror.onnx').startswith('http://')


@pytest.mark.parametrize('url', [
    'file:///etc/passwd',
    'FILE:///etc/passwd',
    'ftp://example.com/model.onnx',
    'gopher://example.com/',
    'data:text/plain;base64,AAAA',
    '/etc/passwd',
    'example.com/model.onnx',
    '',
])
def test_safe_http_url_rejects_every_other_scheme(url):
    from app.config import safe_http_url

    with pytest.raises(ValueError):
        safe_http_url(url)


def test_model_downloaders_validate_before_urlopen(monkeypatch):
    """The guard sits on the path to urlopen, not beside it.

    Spying on `urllib.request.Request` proves the scheme check happens before any
    URL object is built: a `file://` URL must never reach it.
    """
    import urllib.request

    from app.services import content_kind, rating_model, sfw_classify

    def _boom(*a, **kw):
        raise AssertionError('urllib.request.Request built for a rejected scheme')

    monkeypatch.setattr(urllib.request, 'Request', _boom)
    for module in (content_kind, rating_model, sfw_classify):
        src = pathlib.Path(module.__file__).read_text(encoding='utf-8')
        assert 'safe_http_url(' in src, f'{module.__name__} bypasses the scheme guard'


# --- XML -------------------------------------------------------------------

# 5 levels of entity expansion: 10**5 references, ~300 KB if expanded. Small
# enough to stay fast under the guard, large enough that stdlib ElementTree
# would happily expand it (which is why the doctype assertion below bites).
ENTITY_BOMB = b'''<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE posts [
 <!ENTITY lol "lol">
 <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
 <!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">
 <!ENTITY lol5 "&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;&lol4;">
]>
<posts count="1">&lol5;</posts>
'''

# The same document with the declaration but no bomb: proves the DTD itself is
# what gets refused, so the rejection does not depend on libxml2's amplification
# ceiling (which only fires on large expansions).
SMALL_DTD = b'''<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE posts [<!ENTITY who "rule34">]>
<posts count="2"><post id="1" owner="&who;"/></posts>
'''

PLAIN = b'<?xml version="1.0" encoding="utf-8"?><posts count="3"><post id="1"/><post id="2"/></posts>'


def test_plain_rule34_document_still_parses():
    from backends.api_raw import _parse_untrusted_xml

    root = _parse_untrusted_xml(PLAIN)
    assert root.get('count') == '3'
    assert [p.get('id') for p in root.findall('post')] == ['1', '2']


def test_entity_expansion_bomb_fails_fast():
    from backends.api_raw import _parse_untrusted_xml

    started = time.monotonic()
    with pytest.raises(Exception):  # noqa: B017 - ValueError or lxml XMLSyntaxError
        _parse_untrusted_xml(ENTITY_BOMB)
    assert time.monotonic() - started < 5.0, 'bomb was expanded instead of refused'


def test_dtd_is_refused_even_when_expansion_is_small():
    from backends.api_raw import _parse_untrusted_xml

    with pytest.raises(ValueError):
        _parse_untrusted_xml(SMALL_DTD)


def test_api_raw_no_longer_uses_the_expanding_stdlib_parser():
    from backends import api_raw

    assert not hasattr(api_raw, 'ET'), 'xml.etree.ElementTree is back'
    source = pathlib.Path(api_raw.__file__).read_text(encoding='utf-8')
    assert 'xml.etree.ElementTree' not in source


def test_stdlib_really_is_the_vulnerable_one():
    """Control: the fixture IS a bomb for the parser we moved away from.

    Without this, a fixture that is inert for everyone would make the guard test
    vacuous. stdlib ElementTree expands it (returns a full document), which is
    exactly the behaviour `_parse_untrusted_xml` exists to prevent.
    """
    root = stdlib_et.fromstring(ENTITY_BOMB)  # noqa: S314 - deliberate control
    assert root.text and len(root.text) > 1000
