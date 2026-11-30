"""Request text must never become a Prometheus label.

Third control scan (HIGH): ``services/content_search_search.py`` passed the RAW
``?sites=`` string to ``searches_total{source}`` and ``prometheus_client`` keeps
every distinct child in the process registry forever, so a normal (non-admin)
account holding the ``search`` permission could grow process memory without
bound — one worker, no restart relief.

The rule now lives in ``services/metrics.py``: a value that came from a request is
normalised to the CLOSED ``SOURCE_TOKENS`` vocabulary first; anything else folds
into ``other``. The child count is therefore structural, not a function of caller
behaviour: ``MAX_SOURCE_CHILDREN == len(SOURCE_TOKENS) + 1``.

Mutations: pass the raw string to ``searches_total.labels(source=...)`` again →
the cardinality test goes red; drop the alias map → the canonical-order test goes
red.
"""

from prometheus_client import REGISTRY

import backends
from app.services import metrics


def _source_labels() -> list[dict[str, str]]:
    """Every existing ``searches_total{source,type}`` child."""
    return [
        dict(sample.labels)
        for family in REGISTRY.collect()
        for sample in family.samples
        if sample.name == 'searches_total'
    ]


def _value(labels: dict[str, str]) -> float:
    return REGISTRY.get_sample_value('searches_total', labels) or 0.0


def test_junk_sites_cannot_grow_the_child_count():
    """100 distinct caller strings create at most the one new 'other' child."""
    before = len(_source_labels())
    for i in range(100):
        metrics.record_search(f'junk{i},<script>alert({i})</script>', 'tag')

    children = _source_labels()
    assert len(children) - before <= 1, 'junk input created more than the other bucket'
    assert len(children) <= metrics.MAX_SOURCE_CHILDREN
    allowed = set(metrics.SOURCE_TOKENS) | {metrics.OTHER_LABEL}
    assert {child['source'] for child in children} <= allowed


def test_unknown_token_folds_into_other():
    metrics.record_search('definitely-not-a-site', 'text')
    assert 'other' in {child['source'] for child in _source_labels()}


def test_normalization_is_canonical_deduped_and_bounded():
    assert metrics.normalize_search_sources('dan, r34,,r34') == ('rule34', 'danbooru')
    assert metrics.normalize_search_sources('dan,r34') == ('rule34', 'danbooru')
    assert metrics.normalize_search_sources('hentailive') == ('hentaichan',)
    assert metrics.normalize_search_sources('') == ('other',)
    assert metrics.normalize_search_sources('garbage,nonsense') == ('other',)
    assert metrics.normalize_site_name('r34') == 'rule34'
    assert metrics.normalize_site_name('whatever') == 'other'


def test_junk_sites_through_the_route_stay_bounded(auth_client):
    """The endpoint itself: 20 distinct junk `?sites=` values touch only 'other'."""
    before = len(_source_labels())
    for i in range(20):
        resp = auth_client.get(
            '/api/content-mgmt/search', params={'q': 'cat', 'sites': f'junk-{i},also-not-{i}'},
        )
        assert resp.status_code == 200
    assert len(_source_labels()) - before <= 1


def test_known_alias_reaches_a_bounded_child(auth_client, monkeypatch):
    async def _fake_search(*args, **kwargs):
        return {'results': [], 'total': 0}

    monkeypatch.setattr(backends, 'search_tags', _fake_search)
    labels = {'source': 'rule34', 'type': 'tag'}
    before = _value(labels)
    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'cat', 'sites': 'r34'})
    assert resp.status_code == 200
    assert _value(labels) == before + 1
