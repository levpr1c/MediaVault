"""IQDB reverse-image lookup: the parser against REAL markup, the taxonomy on a fake wire.

WHAT THIS PINS
--------------
IQDB (`https://iqdb.org/`) has no JSON API. The answer to an upload is HTML, and the
only trustworthy description of it is a capture from the live site. Both result
fixtures below are **verbatim** (trimmed: the inline stylesheet and the flood of
`queue('N','M')` progress lines are cut, nothing else is touched) from a real
`POST https://iqdb.org/` on 2026-11-08, alongside two captured non-result pages.

The capture corrected three things a plausible reconstruction got wrong:

* the booru name is **not** in the table's first row — it sits in a later row next to
  `img.service-icon`, and that row may carry a cross-reference to ANOTHER booru
  (`gelbooru … md5=…` is a search URL, not the match);
* the post id has **no row of its own** — it is read out of the post URL
  (`//danbooru.donmai.us/posts/10668596`, `//konachan.com/post/show/318223`);
* the tags are **not** a text row — they ride in the thumbnail's `alt`/`title` as
  `Rating: s Score: 1 Tags: 1boy 1girl …`, space-separated.

`CAPTURED_RESULTS_PAGE` therefore contains the real `Your image` echo, the real
`Best match` (danbooru), two real `Additional match` blocks and one real entry from
the hidden `<div id='more1'>` block (`Other results`, `Konachan`).

One more thing the captures corrected: `No relevant matches` is a PER-TIER answer.
The page for a synthetic noise image prints it over the strong tiers and still lists
its nearest neighbours below as `Possible match` at 35-37% — so `no_matches` means
"no candidate rows at all", and `section` is what separates a real hit from noise.

The transport is faked BELOW `httpx.AsyncClient`: `proxy_client_kwargs()` is still
spread by the production code, only the connection is replaced, so no test opens a
socket or depends on a live proxy.
"""

import asyncio
import io
import os

import httpx
import pytest
from PIL import Image

from app.services.iqdb import (
    MAX_SIDE,
    REASON_BAD_RESPONSE,
    REASON_BLOCKED,
    REASON_IQDB_ERROR,
    REASON_NO_MATCHES,
    REASON_UNREACHABLE,
    REASON_UNREADABLE_IMAGE,
    SERVICE_IDS,
    IqdbMatch,
    lookup_iqdb,
    parse_results,
    prepare_upload,
)

_REAL_ASYNC_CLIENT = httpx.AsyncClient


# ── Fixtures: markup captured from the live site on 2026-11-08 ──

#: REAL bytes (trimmed). The `Best match` row is a danbooru post whose tags are in
#: the thumbnail `alt`; the service row also carries a gelbooru `md5=` search link.
CAPTURED_RESULTS_PAGE = """\
<div class="pages" id="pages"><div><table><tr><th>Your image</th></tr><tr><td class="image"><img alt="[IMG]" height="150" src="/thu/thu_0f400410.jpg" width="105"/></td></tr><tr><td><span title="probe.jpg">probe.jpg</span></td></tr><tr><td>850×1204</td></tr></table></div>
<div><table><tr><th>Best match</th></tr><tr><td class="image"><a href="//danbooru.donmai.us/posts/10668596"><img alt="Rating: s Score: 1 Tags: 1boy 1girl absurdres black_robe blunt_bangs boy_on_top breasts cleavage dress fern_(sousou_no_frieren) highres huge_breasts long_hair lying on_back partially_unbuttoned pinned purple_eyes purple_hair robe shien_(tatunokoshien00) sousou_no_frieren" src="/danbooru/4/5/1/451ad53e7a1170bf0ead949748e7e97b.jpg" title="Rating: s Score: 1 Tags: 1boy 1girl absurdres black_robe blunt_bangs boy_on_top breasts cleavage dress fern_(sousou_no_frieren) highres huge_breasts long_hair lying on_back partially_unbuttoned pinned purple_eyes purple_hair robe shien_(tatunokoshien00) sousou_no_frieren"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/danbooru.ico"/>Danbooru <span class="el"><a href="//gelbooru.com/index.php?page=post&amp;s=list&amp;md5=451ad53e7a1170bf0ead949748e7e97b"><img alt="icon" class="service-icon" src="/icon/gelbooru.png"/>Gelbooru</a></span></td></tr><tr><td>1771×2508 [Safe]</td></tr><tr><td>78% similarity</td></tr></table></div>
<br/><div><table><tr><th>Additional match</th></tr><tr><td class="image"><a href="https://yande.re/post/show/1253289"><img alt="Rating: q Score: 4 Tags: erect_nipples fern no_bra open_shirt see_through skirt_lift sousou_no_frieren tatunoko_shien" height="150" src="/moe.imouto/7/6/2/76233ffb0a7f0a80eb56919c8cc1140a.jpg" title="Rating: q Score: 4 Tags: erect_nipples fern no_bra open_shirt see_through skirt_lift sousou_no_frieren tatunoko_shien" width="106"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/yandere.ico"/>yande.re</td></tr><tr><td>3541×5016 [Ero]</td></tr><tr><td>72% similarity</td></tr></table></div>
<div><table><tr><th>Additional match</th></tr><tr><td class="image"><a href="//danbooru.donmai.us/posts/10668910"><img alt="Rating: q Tags: 1boy 1girl absurdres alternate_breast_size_(larger) black_robe blunt_bangs boy_on_top breasts cleavage commentary_request covered_nipples dress fern_(sousou_no_frieren) hetero highres huge_breasts long_hair lying on_back partially_unbuttoned pinned purple_eyes purple_hair robe shien_(tatunokoshien00) sousou_no_frieren" src="/danbooru/7/6/2/76233ffb0a7f0a80eb56919c8cc1140a.jpg" title="Rating: q Tags: 1boy 1girl absurdres alternate_breast_size_(larger) black_robe blunt_bangs boy_on_top breasts cleavage commentary_request covered_nipples dress fern_(sousou_no_frieren) hetero highres huge_breasts long_hair lying on_back partially_unbuttoned pinned purple_eyes purple_hair robe shien_(tatunokoshien00) sousou_no_frieren"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/danbooru.ico"/>Danbooru <span class="el"><a href="//gelbooru.com/index.php?page=post&amp;s=list&amp;md5=76233ffb0a7f0a80eb56919c8cc1140a"><img alt="icon" class="service-icon" src="/icon/gelbooru.png"/>Gelbooru</a></span></td></tr><tr><td>3541×5016 [Ero]</td></tr><tr><td>71% similarity</td></tr></table></div>
</div>
<div id="more1" style="display: none"><div><span class="em">Other results</span> <a href="#" onclick="return showmore(0);">(hide)</a></div><br/><div class="pages">
<div><table><tr><td class="image"><a href="//konachan.com/post/show/318223"><img alt="Rating: e Score: 40 Tags: anthropomorphism azur_lane breasts bremerton_(azur_lane) cum long_hair mochirong navel necklace nipples no_bra panty_pull pubic_hair purple_eyes purple_hair pussy_juice shirt_lift skirt twintails" height="115" src="/konachan/a/b/a/abafbe1dd523abf27fc0e8ec06a515f8.jpg" title="Rating: e Score: 40 Tags: anthropomorphism azur_lane breasts bremerton_(azur_lane) cum long_hair mochirong navel necklace nipples no_bra panty_pull pubic_hair purple_eyes purple_hair pussy_juice shirt_lift skirt twintails" width="150"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/konachan.ico"/>Konachan</td></tr><tr><td>4096×3142 [Explicit]</td></tr><tr><td>47% similarity</td></tr></table></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<div></div>
<br/><i>Still</i> not enough? <a id="yetmore">Give me more!</a><script type="text/javascript">try{document.getElementById("yetmore").href = "/?thu=0f400410&org=probe.jpg&more=1";}catch(e){document.write(" (not supported by your browser)");}</script></div></div>"""


#: REAL bytes (trimmed) — what IQDB serves while its search backend cannot serve a
#: query at all. HTTP 200, a full page, and `Can't read query result!`.
CAPTURED_IQDB_ERROR = """\
<html><head><title>Multi-service image search - Search results</title></head><body>
<h1>Multi-service image search</h1>
<script src="/cookie.js"></script>
  (<span id='urlsize'>0 ?</span> KB)... <span id='urlstat'> </span></div>
<div id='queue'>...</div>
<script type='text/javascript'>queue('581','0');</script>
<script type='text/javascript'>queue('575','0');</script>

<div class='flow'><div class='err'>Can't read query result! Please try again. <!-- s1803d50e--></div></div><br>
</body></html>
"""

#: REAL bytes (trimmed): the upload form, i.e. a 200 whose body carries no results.
CAPTURED_IQDB_FORM = """\
<html><head><title>Multi-service image search</title></head><body>
<h1>Multi-service image search</h1>
<script src="/cookie.js"></script><form action="/" method="post" enctype="multipart/form-data">
<input type="hidden" name="MAX_FILE_SIZE"  value="8388608">
<table class="form" style="font-size: 100%;">
<tr><th><label><input type="checkbox" name="service[]" value="1" checked> <a href="//danbooru.donmai.us">Danbooru</a> (anime artwork)</label></th><td> (<a href="//danbooru.iqdb.org/">simple search</a>)</td></tr>
<tr><th><label><input type="checkbox" name="service[]" value="3" checked> <a href="//yande.re">yande.re</a> (high-res scans)</label></th><td> (<a href="//yandere.iqdb.org/">simple search</a>)</td></tr>
</table>
<table class="form" style="font-size: 100%;">
<tr><th><label for="file">File</label></th><td>
<input type="file" name="file" id="file" size="50">
</td></tr><tr><td>or</td></tr><tr><th><label for="url">Source URL</label></th><td>
<input type="text" name="url" id="url" size="50" placeholder="http://"><tr><td>
<input type="submit" value="submit" accesskey="s">
</td></tr></table>
<ul><li>Supported file types are JPEG, PNG and GIF</li>
<li>Maximum file size: 8192 KB</li>
<li>Maximum image dimensions: 7500x7500</li>
</ul>
</form>
<p class="flow">Last update: <a href='/?status=1'>5 minutes</a> ago</p>
</body></html>
"""

#: REAL bytes, a verbatim SLICE of the page IQDB returned for a synthetic noise
#: image: the `Your image` echo plus the empty tier IQDB prints as `No relevant
#: matches`. The weak `Possible match` tables that followed it are trimmed away here
#: (they are pinned separately in `CAPTURED_WEAK_MATCHES_PAGE`), because a page with
#: no candidate rows at all is what `no_matches` means.
CAPTURED_NOMATCH_PAGE = """\
<div class="pages" id="pages"><table><tr><th>Your image</th></tr><tr><td class="image"><img alt="[IMG]" height="112" src="/thu/thu_eb1acd93.jpg" width="150"/></td></tr><tr><td><span title="noise.jpg">noise.jpg</span></td></tr><tr><td>640×480</td></tr></table><table><tr><th>No relevant matches</th></tr><tr><td>Could not find your image on any of the selected services. Maybe try this search on:</td></tr><tr><td><a href="//saucenao.com/search.php?db=999&amp;dbmaski=32768&amp;url=https://iqdb.org/thu/thu_eb1acd93.jpg">SauceNao</a></td></tr><tr><td><a href="https://ascii2d.net/search/url/https://iqdb.org/thu/thu_eb1acd93.jpg">ascii2d.net</a></td></tr><tr><td><a href="//lens.google.com/uploadbyurl?url=https://iqdb.org/thu/thu_eb1acd93.jpg&amp;safe=off">Google Lens</a></td></tr><tr><td><a href="//tineye.com/search?url=https://iqdb.org/thu/thu_eb1acd93.jpg">TinEye</a></td></tr><tr><td>or try again <a href="//iqdb.org/?thu=eb1acd93&amp;org=noise.jpg&amp;forcegray=on">here</a> with the "ignore colors" option</td></tr><tr><td>Below you can find the images that are the most similar to yours.</td></tr></table></div>"""

#: REAL bytes (trimmed): the same noise query, WITH the neighbour tables IQDB appends
#: under `No relevant matches` -- "Below you can find the images that are the most
#: similar to yours." Note every row is a `Possible match` at 35-37%, which is why the
#: section is part of the payload and not something the UI has to invent.
CAPTURED_WEAK_MATCHES_PAGE = """\
<div class="pages" id="pages"><div><table><tr><th>Your image</th></tr><tr><td class="image"><img alt="[IMG]" height="112" src="/thu/thu_eb1acd93.jpg" width="150"/></td></tr><tr><td><span title="noise.jpg">noise.jpg</span></td></tr><tr><td>640×480</td></tr></table></div>
<div class="nomatch"><table><tr><th>No relevant matches</th></tr><tr><td>Could not find your image on any of the selected services. Maybe try this search on:</td></tr><tr><td><a href="//saucenao.com/search.php?db=999&amp;dbmaski=32768&amp;url=https://iqdb.org/thu/thu_eb1acd93.jpg">SauceNao</a></td></tr><tr><td><a href="https://ascii2d.net/search/url/https://iqdb.org/thu/thu_eb1acd93.jpg">ascii2d.net</a></td></tr><tr><td><a href="//lens.google.com/uploadbyurl?url=https://iqdb.org/thu/thu_eb1acd93.jpg&amp;safe=off">Google Lens</a></td></tr><tr><td><a href="//tineye.com/search?url=https://iqdb.org/thu/thu_eb1acd93.jpg">TinEye</a></td></tr><tr><td>or try again <a href="//iqdb.org/?thu=eb1acd93&amp;org=noise.jpg&amp;forcegray=on">here</a> with the "ignore colors" option</td></tr><tr><td>Below you can find the images that are the most similar to yours.</td></tr></table></div>
<br/><div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="//danbooru.donmai.us/posts/1082319"><img alt="Rating: s Score: 4 Tags: 2boys 4girls ayasato_chihiro ayasato_harumi ayasato_mayoi bangs black_background black_hair blue_eyes blue_hair blunt_bangs brown_eyes brown_hair child close-up cousins earrings eyelashes eyes gyakuten_kenji gyakuten_saiban itou_(mogura) jewelry karuma_mei mitsurugi_reiji mole multiple_boys multiple_girls naruhodou_ryuuichi parody persona persona_3 persona_4 persona_eyes purple_eyes serious shaded_face siblings silver_eyes silver_hair simple_background sisters style_parody" height="150" src="/danbooru/c/8/f/c8f46cc50a458d7652c0651902db4844.jpg" title="Rating: s Score: 4 Tags: 2boys 4girls ayasato_chihiro ayasato_harumi ayasato_mayoi bangs black_background black_hair blue_eyes blue_hair blunt_bangs brown_eyes brown_hair child close-up cousins earrings eyelashes eyes gyakuten_kenji gyakuten_saiban itou_(mogura) jewelry karuma_mei mitsurugi_reiji mole multiple_boys multiple_girls naruhodou_ryuuichi parody persona persona_3 persona_4 persona_eyes purple_eyes serious shaded_face siblings silver_eyes silver_hair simple_background sisters style_parody" width="92"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/danbooru.ico"/>Danbooru <span class="el"><a href="//gelbooru.com/index.php?page=post&amp;s=list&amp;md5=c8f46cc50a458d7652c0651902db4844"><img alt="icon" class="service-icon" src="/icon/gelbooru.png"/>Gelbooru</a></span></td></tr><tr><td>460×747 [Safe]</td></tr><tr><td>37% similarity</td></tr></table></div>
<div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="https://chan.sankakucomplex.com/post/show/1211266"><img alt="Rating: s Tags: style_parody violet_eyes silver_eyes ace_attorney_(series) silver_hair eyelashes earrings phoenix_wright ayasato_chihiro ayasato_harumi child persona_eyes persona close-up mole eyes brown_hair male capcom black_background female multiple_girls sisters grey_eyes multiple_boys gyakuten_kenji persona_4 karuma_mei mole_under_eye serious itou_(mogura) bangs mitsurugi_reiji parody persona_3 brown_eyes jewelry blue_eyes simple_background purple_eyes black_hair 2boys blue_hair blunt_bangs siblings maya_fey 4girls cousins shaded_face" height="150" src="/sankaku/c/8/f/c8f46cc50a458d7652c0651902db4844.jpg" title="Rating: s Tags: style_parody violet_eyes silver_eyes ace_attorney_(series) silver_hair eyelashes earrings phoenix_wright ayasato_chihiro ayasato_harumi child persona_eyes persona close-up mole eyes brown_hair male capcom black_background female multiple_girls sisters grey_eyes multiple_boys gyakuten_kenji persona_4 karuma_mei mole_under_eye serious itou_(mogura) bangs mitsurugi_reiji parody persona_3 brown_eyes jewelry blue_eyes simple_background purple_eyes black_hair 2boys blue_hair blunt_bangs siblings maya_fey 4girls cousins shaded_face" width="92"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/sankaku.png"/>Sankaku Channel</td></tr><tr><td>460×747 [Safe]</td></tr><tr><td>37% similarity</td></tr></table></div>
<div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="//danbooru.donmai.us/posts/1459687"><img alt="Rating: s Tags: 2girls blush brown_eyes brown_hair comic girls_und_panzer highres incest kiss multiple_girls nishizumi_maho nishizumi_miho seita short_hair siblings sisters translation_request yuri" src="/danbooru/1/7/2/1723d0b35dbb80a6e7753edf8cf4213b.jpg" title="Rating: s Tags: 2girls blush brown_eyes brown_hair comic girls_und_panzer highres incest kiss multiple_girls nishizumi_maho nishizumi_miho seita short_hair siblings sisters translation_request yuri"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/danbooru.ico"/>Danbooru <span class="el"><a href="//gelbooru.com/index.php?page=post&amp;s=list&amp;md5=1723d0b35dbb80a6e7753edf8cf4213b"><img alt="icon" class="service-icon" src="/icon/gelbooru.png"/>Gelbooru</a></span></td></tr><tr><td>507×1733 [Safe]</td></tr><tr><td>36% similarity</td></tr></table></div>
<div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="https://chan.sankakucomplex.com/post/show/3223974"><img alt="Rating: s Tags: ooarai_school_uniform high_resolution yuri 2girls siblings incest blush interlocked_fingers comic tall_image mihomaho holding_hands seita female multiple_girls girls_und_panzer short_hair sisters nishizumi_maho brown_eyes nishizumi_miho eyes_closed kiss long_image in_profile hareta kuromorimine_school_uniform brown_hair" height="150" src="/sankaku/1/7/2/1723d0b35dbb80a6e7753edf8cf4213b.jpg" title="Rating: s Tags: ooarai_school_uniform high_resolution yuri 2girls siblings incest blush interlocked_fingers comic tall_image mihomaho holding_hands seita female multiple_girls girls_und_panzer short_hair sisters nishizumi_maho brown_eyes nishizumi_miho eyes_closed kiss long_image in_profile hareta kuromorimine_school_uniform brown_hair" width="43"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/sankaku.png"/>Sankaku Channel</td></tr><tr><td>507×1733 [Safe]</td></tr><tr><td>35% similarity</td></tr></table></div>
<div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="//gelbooru.com/index.php?page=post&amp;s=view&amp;id=3216421"><img alt="Rating: q Score: 13 Tags:  highres naruto naruto_(series) rinnegan tagme uchiha_madara " height="150" src="/gelbooru/0/1/e/01e5dfb7b14f79d144aa5107ced6c2f6.jpg" title="Rating: q Score: 13 Tags:  highres naruto naruto_(series) rinnegan tagme uchiha_madara " width="126"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/gelbooru.png"/>Gelbooru</td></tr><tr><td>1276×1512 [Ero]</td></tr><tr><td>35% similarity</td></tr></table></div>
<div><table><tr><th>Possible match</th></tr><tr><td class="image"><a href="https://chan.sankakucomplex.com/post/show/5080160"><img alt="Rating: s Tags: hitomi_(dead_or_alive) sukumizu maid very_high_resolution dead_or_alive_5 1girl bikini 3d solo peace dead_or_alive screen_capture high_resolution swimsuit breasts nurse tecmo large_breasts" height="126" src="/sankaku/2/0/1/20181cd459fc0774b4cb09164238d001.jpg" title="Rating: s Tags: hitomi_(dead_or_alive) sukumizu maid very_high_resolution dead_or_alive_5 1girl bikini 3d solo peace dead_or_alive screen_capture high_resolution swimsuit breasts nurse tecmo large_breasts" width="150"/></a></td></tr><tr><td><img alt="icon" class="service-icon" src="/icon/sankaku.png"/>Sankaku Channel</td></tr><tr><td>7680×6480 [Safe]</td></tr><tr><td>34% similarity</td></tr></table></div>
</div>"""

CLOUDFLARE_CHALLENGE = """\
<!DOCTYPE html><html><head><title>Just a moment...</title></head>
<body><div id="challenge-running">Checking your browser before accessing iqdb.org.</div>
<script>window.__cf_bm = '1';</script></body></html>
"""


# ── Harness ──


def _preflight_response(request: httpx.Request) -> httpx.Response | None:
    """The real cookie handshake, or None when the request is not the preflight GET."""
    if request.method != 'GET':
        return None
    if 'ckatt' not in request.url.params:
        return httpx.Response(307, headers={'location': 'https://iqdb.org/?ckatt=1'})
    return httpx.Response(200, text=CAPTURED_IQDB_FORM)


@pytest.fixture
def image_file(tmp_path):
    """A real 900x1200 JPEG on disk — under MAX_SIDE, so nothing is downscaled."""
    path = tmp_path / 'sample_cc087d7fbfeb6920971292e71dd280e9.jpg'
    Image.new('RGB', (900, 1200), (30, 60, 90)).save(path, format='JPEG')
    return str(path)


@pytest.fixture
def install_transport(monkeypatch):
    """Replace the connection only; the production kwargs are still consumed."""

    def _install(handler):
        seen: dict = {}

        def fake(*args, **kwargs):
            seen.update({key: value for key, value in kwargs.items() if key in ('proxy', 'trust_env')})
            seen['headers'] = kwargs.get('headers')
            seen['follow_redirects'] = kwargs.get('follow_redirects')
            return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler))

        monkeypatch.setattr(httpx, 'AsyncClient', fake)
        return seen

    return _install


def _page(result_html: str, status: int = 200, post: bool = True):
    """A handler that answers the preflight GET and the upload POST with one page.

    The preflight mirrors the real handshake: `GET /` is a 307 to `/?ckatt=1`, and
    only the second GET carries the param — which is exactly why the production
    client GETs before it POSTs.
    """

    def _handle(request: httpx.Request) -> httpx.Response:
        preflight = _preflight_response(request)
        if preflight is not None:
            return preflight
        if not post:
            raise AssertionError('unexpected POST')
        return httpx.Response(status, text=result_html)

    return _handle


# ── Parser: the captured answered page ──


def test_captured_results_page_parses_every_booru_and_id():
    result = parse_results(CAPTURED_RESULTS_PAGE)

    assert result.ok is True
    assert result.reason is None
    assert [(match.service, match.post_id) for match in result.matches] == [
        ('danbooru', '10668596'),
        ('yande.re', '1253289'),
        ('danbooru', '10668910'),
        ('konachan', '318223'),
    ]


def test_captured_results_page_reads_similarity_and_section():
    matches = parse_results(CAPTURED_RESULTS_PAGE).matches

    assert [match.similarity for match in matches] == [78, 72, 71, 47]
    assert [match.section for match in matches] == ['Best match', 'Additional match', 'Additional match', 'Other results']


def test_captured_results_page_reads_tags_from_the_thumbnail_alt():
    """The tags ARE the point of the feature: they live in `alt`, not in a row."""
    best = parse_results(CAPTURED_RESULTS_PAGE).matches[0]

    assert best.tags[:4] == ('1boy', '1girl', 'absurdres', 'black_robe')
    assert 'sousou_no_frieren' in best.tags
    assert len(best.tags) == 22


def test_captured_results_page_normalises_urls_and_size():
    best = parse_results(CAPTURED_RESULTS_PAGE).matches[0]

    assert best.post_url == 'https://danbooru.donmai.us/posts/10668596'
    assert best.thumbnail == 'https://iqdb.org/danbooru/4/5/1/451ad53e7a1170bf0ead949748e7e97b.jpg'
    assert best.size == '1771×2508'
    assert best.rating == 'safe'


def test_service_row_cross_reference_is_not_the_match_service():
    """The real `Best match` row links to gelbooru too — that is a SEARCH url."""
    best = parse_results(CAPTURED_RESULTS_PAGE).matches[0]

    assert best.service == 'danbooru'
    assert 'gelbooru' not in best.post_url


def test_captured_yandere_row_with_absolute_href():
    match = parse_results(CAPTURED_RESULTS_PAGE).matches[1]

    assert match.service == 'yande.re'
    assert match.post_url == 'https://yande.re/post/show/1253289'
    assert match.rating == 'ero'


def test_upload_echo_table_never_becomes_a_match():
    """`Your image` sits in the same container and must stay out of the results."""
    result = parse_results(CAPTURED_RESULTS_PAGE)

    assert all('thu_' not in match.post_url for match in result.matches)
    assert len(result.matches) == 4


# ── Parser: the empty answer and the captured non-result pages ──


def test_no_relevant_matches_is_an_answer_not_a_failure():
    result = parse_results(CAPTURED_NOMATCH_PAGE)

    assert result.matches == ()
    assert result.reason == REASON_NO_MATCHES
    assert result.ok is True  # IQDB understood the image; it simply knows nothing like it


def test_weak_neighbour_rows_keep_their_own_section():
    """IQDB lists nearest neighbours even under 'No relevant matches' — 35-37% here."""
    result = parse_results(CAPTURED_WEAK_MATCHES_PAGE)

    assert result.ok is True
    assert len(result.matches) == 6
    assert {match.section for match in result.matches} == {'Possible match'}
    assert max(match.similarity for match in result.matches) < 60


def test_captured_backend_error_page_is_its_own_reason():
    """Real bytes: IQDB served 200 with 'Can't read query result! Please try again.'"""
    result = parse_results(CAPTURED_IQDB_ERROR)

    assert result.reason == REASON_IQDB_ERROR
    assert result.ok is False  # the image was never compared — not an empty hit


def test_captured_form_page_without_results_is_bad_response():
    """Real bytes: a 200 that carries the upload form instead of any result markup."""
    assert parse_results(CAPTURED_IQDB_FORM).reason == REASON_BAD_RESPONSE


@pytest.mark.parametrize('html', ['', '   ', '<html><body>nothing here</body></html>', '<div class="pages"></div>'])
def test_unparseable_markup_is_bad_response(html):
    assert parse_results(html).reason == REASON_BAD_RESPONSE


def test_garbage_never_raises():
    """The parser is total: no input shape turns into an exception."""
    for html in (None, 42, '<div class="pages"><table><tr><td><a>', '<' * 1000):
        assert parse_results(html).reason == REASON_BAD_RESPONSE


# ── Upload preparation ──


def test_prepare_upload_downscales_to_max_side_and_sends_jpeg(tmp_path):
    path = tmp_path / 'huge.png'
    Image.new('RGB', (4000, 2000), (200, 40, 40)).save(path)

    decoded = Image.open(io.BytesIO(prepare_upload(str(path))))

    assert decoded.format == 'JPEG'
    assert max(decoded.size) == MAX_SIDE
    assert os.path.getsize(path) > len(prepare_upload(str(path)))


def test_prepare_upload_handles_alpha(tmp_path):
    """RGBA cannot be written as JPEG; the conversion is mandatory, not cosmetic."""
    path = tmp_path / 'alpha.png'
    Image.new('RGBA', (600, 600), (0, 0, 0, 0)).save(path)

    assert Image.open(io.BytesIO(prepare_upload(str(path)))).mode == 'RGB'


def test_prepare_upload_leaves_small_images_alone(tmp_path):
    path = tmp_path / 'small.jpg'
    Image.new('RGB', (320, 480), (10, 10, 10)).save(path)

    assert Image.open(io.BytesIO(prepare_upload(str(path)))).size == (320, 480)


# ── Transport: the taxonomy ──


def test_lookup_uploads_one_file_and_parses_matches(install_transport, image_file):
    seen = install_transport(_page(CAPTURED_RESULTS_PAGE))

    result = asyncio.run(lookup_iqdb(image_file, {'proxy_url': ''}))

    assert result.ok is True
    assert len(result.matches) == 4
    assert result.sent_bytes > 0
    assert seen['follow_redirects'] is True
    assert seen['proxy'] in (None, '')  # proxy_client_kwargs() still drives the client


def test_lookup_sends_the_service_checkboxes_and_one_multipart_file(install_transport, image_file):
    """Without `service[]` IQDB answers 'Can't read query result' — they are required."""
    bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        preflight = _preflight_response(request)
        if preflight is not None:
            return preflight
        bodies.append(request.read())
        return httpx.Response(200, text=CAPTURED_RESULTS_PAGE)

    install_transport(handler)
    asyncio.run(lookup_iqdb(image_file, {}))

    assert len(bodies) == 1  # exactly one upload: no retries
    assert bodies[0].count(b'name="service[]"') == len(SERVICE_IDS)
    assert b'name="file"' in bodies[0]
    assert b'Content-Type: image/jpeg' in bodies[0]
    assert bodies[0].count(b'filename="query.jpg"') == 1


def test_lookup_no_matches_page(install_transport, image_file):
    install_transport(_page(CAPTURED_NOMATCH_PAGE))

    result = asyncio.run(lookup_iqdb(image_file, {}))

    assert result.reason == REASON_NO_MATCHES
    assert result.matches == ()
    assert result.ok is True


def test_lookup_challenge_page_is_blocked(install_transport, image_file):
    install_transport(_page(CLOUDFLARE_CHALLENGE))

    result = asyncio.run(lookup_iqdb(image_file, {}))

    assert result.reason == REASON_BLOCKED
    assert result.ok is False


def test_lookup_429_is_blocked(install_transport, image_file):
    install_transport(_page('Too Many Requests', status=429))

    assert asyncio.run(lookup_iqdb(image_file, {})).reason == REASON_BLOCKED


def test_lookup_timeout_is_unreachable(install_transport, image_file):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout('iqdb queued too long', request=request)

    install_transport(handler)

    result = asyncio.run(lookup_iqdb(image_file, {}))

    assert result.reason == REASON_UNREACHABLE
    assert result.ok is False


def test_lookup_connect_error_is_unreachable(install_transport, image_file):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError('no route to host', request=request)

    install_transport(handler)

    assert asyncio.run(lookup_iqdb(image_file, {})).reason == REASON_UNREACHABLE


def test_lookup_5xx_is_unreachable(install_transport, image_file):
    """IQDB's own nginx failing (503 under load) is 'could not ask', not 'nothing found'."""
    install_transport(_page('nginx under load', status=503))

    assert asyncio.run(lookup_iqdb(image_file, {})).reason == REASON_UNREACHABLE


def test_lookup_404_is_bad_response(install_transport, image_file):
    install_transport(_page('Not Found', status=404))

    assert asyncio.run(lookup_iqdb(image_file, {})).reason == REASON_BAD_RESPONSE


def test_lookup_captured_backend_error_is_iqdb_error(install_transport, image_file):
    install_transport(_page(CAPTURED_IQDB_ERROR))

    assert asyncio.run(lookup_iqdb(image_file, {})).reason == REASON_IQDB_ERROR


def test_lookup_unreadable_local_file_never_opens_a_socket(install_transport, tmp_path):
    install_transport(_page(CAPTURED_RESULTS_PAGE, post=False))
    path = tmp_path / 'not_an_image.jpg'
    path.write_bytes(b'\x00\x01\x02 not a jpeg')

    result = asyncio.run(lookup_iqdb(str(path), {}))

    assert result.reason == REASON_UNREADABLE_IMAGE
    assert result.ok is False


def test_lookup_missing_local_file_never_opens_a_socket(install_transport, tmp_path):
    install_transport(_page(CAPTURED_RESULTS_PAGE, post=False))

    assert asyncio.run(lookup_iqdb(str(tmp_path / 'gone.jpg'), {})).reason == REASON_UNREADABLE_IMAGE


def test_lookup_preflights_the_cookie_handshake(install_transport, image_file):
    """IQDB answers `GET /` with a 307; the GET must come before the upload."""
    calls: list[httpx.Request] = []
    page = _page(CAPTURED_RESULTS_PAGE)

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return page(request)

    install_transport(handler)
    asyncio.run(lookup_iqdb(image_file, {}))

    assert [call.method for call in calls] == ['GET', 'GET', 'POST']
    assert 'ckatt' in calls[1].url.params  # the 307 target, i.e. the cookie handshake
    assert calls[-1].url.path == '/'


# ── Route: the opaque id, admin-gated ──


#: A well-formed opaque id: the route only accepts exactly what
#: `replace_original.sample_id_for` emits (16 lowercase hex), so a readable
#: placeholder like 'opaque-id' is a 400 before `_resolve` is even called.
_OPAQUE_ID = '0123456789abcdef'


class _Candidate:
    """Stand-in for `services.replace_original.SampleCandidate` (only the path is read)."""

    def __init__(self, abs_path: str):
        self.abs_path = abs_path


@pytest.fixture
def patched_route(monkeypatch):
    """Replace the disk walk and the network call, keep the route's own wiring."""

    def _install(result):
        from app.routes import samples as samples_routes

        async def fake_resolve(sample_id: str):
            return {'path': 'Downloads/x.jpg', 'name': 'sample_x.jpg'}, _Candidate('/tmp/x.jpg')

        async def fake_lookup(abs_path, settings, **kwargs):
            return result

        monkeypatch.setattr(samples_routes, '_resolve', fake_resolve)
        monkeypatch.setattr(samples_routes, 'lookup_iqdb', fake_lookup)
        return samples_routes

    return _install


def test_route_returns_matches_for_an_opaque_id(auth_client, patched_route):
    from app.services.iqdb import IqdbResult

    patched_route(
        IqdbResult(
            matches=(IqdbMatch(service='danbooru', post_url='https://d/posts/1', post_id='1', similarity=97),),
            sent_bytes=1234,
        )
    )

    response = auth_client.post(f'/api/samples/{_OPAQUE_ID}/iqdb')

    assert response.status_code == 200, response.text
    body = response.json()
    assert body['ok'] is True
    assert body['count'] == 1
    assert body['matches'][0]['service'] == 'danbooru'
    assert body['matches'][0]['post_id'] == '1'
    assert body['sent_bytes'] == 1234


def test_route_reports_no_matches_as_success(auth_client, patched_route):
    from app.services.iqdb import IqdbResult

    patched_route(IqdbResult(reason=REASON_NO_MATCHES, sent_bytes=999))

    response = auth_client.post(f'/api/samples/{_OPAQUE_ID}/iqdb')

    assert response.status_code == 200, response.text
    assert response.json() == {
        'ok': True,
        'sample_id': _OPAQUE_ID,
        'matches': [],
        'count': 0,
        'reason': REASON_NO_MATCHES,
        'sent_bytes': 999,
    }


@pytest.mark.parametrize(
    ('reason', 'status'),
    [
        (REASON_UNREACHABLE, 502),
        (REASON_BLOCKED, 502),
        (REASON_BAD_RESPONSE, 502),
        (REASON_IQDB_ERROR, 502),
        (REASON_UNREADABLE_IMAGE, 409),
    ],
)
def test_route_maps_each_failure_reason_to_a_status(auth_client, patched_route, reason, status):
    from app.services.iqdb import IqdbResult

    patched_route(IqdbResult(reason=reason))

    response = auth_client.post(f'/api/samples/{_OPAQUE_ID}/iqdb')

    assert response.status_code == status
    assert response.json()['error'] == reason


def test_route_404s_an_unknown_id(auth_client, monkeypatch):
    from app.routes import samples as samples_routes

    async def fake_resolve(sample_id: str):
        return None, None

    monkeypatch.setattr(samples_routes, '_resolve', fake_resolve)

    # Well-formed but unknown: the shape check passes, the (faked) lookup misses.
    response = auth_client.post('/api/samples/0000000000000000/iqdb')

    assert response.status_code == 404
    assert response.json()['error'] == 'sample_not_found'


def test_route_is_admin_gated(user_client, monkeypatch):
    from app.routes import samples as samples_routes

    async def fake_resolve(sample_id: str):  # pragma: no cover - must not be reached
        raise AssertionError('a non-admin reached the handler')

    monkeypatch.setattr(samples_routes, '_resolve', fake_resolve)

    response = user_client.post(f'/api/samples/{_OPAQUE_ID}/iqdb')

    assert response.status_code in (403, 401)
