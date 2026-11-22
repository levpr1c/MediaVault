"""SSRF gate of `services.download_original` — decided on `is_global`.

The gate used to be a negative list (private/loopback/link-local/unspecified/
multicast). Shared address space is none of those in Python: `100.64.0.1` has
`is_private == False` and `is_global == False`, so `http://100.64.0.1/...`
passed, the server stored the body under `media_dir`, and the same user read it
back via `/api/media`.

`routes/media.py` keeps an identical copy of the helper (same contract, kept in
sync); that copy has its own suite — this file guards the download path only.
"""

import pytest

from app.services import download_original as guard


def _fake_getaddrinfo(ip):
    """Return a `socket.getaddrinfo` stub resolving every host to *ip*."""

    def _resolver(host, port, *args, **kwargs):
        return [(2, 1, 6, '', (ip, 0))]

    return _resolver


@pytest.mark.parametrize(
    'ip',
    [
        # shared address space (CGNAT) — the hole this fix closes
        '100.64.0.1',
        '100.64.255.254',
        # private / loopback / link-local / unspecified
        '10.0.0.1',
        '172.16.0.1',
        '192.168.1.1',
        '127.0.0.1',
        '0.0.0.0',
        '169.254.169.254',
        # reserved / benchmarking / documentation
        '192.0.0.1',
        '198.18.0.1',
        '192.0.2.1',
        # multicast: Python reports `is_global == True` for 224.0.0.1
        '224.0.0.1',
        # IPv6
        '::1',
        'fd00::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        # not an IP at all — fail closed
        'not-an-ip',
        '',
    ],
)
def test_is_private_ip_rejects_non_global(ip):
    """Everything that is not a globally routable unicast address is rejected."""
    assert guard._is_private_ip(ip) is True


@pytest.mark.parametrize('ip', ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'])
def test_is_private_ip_allows_public(ip):
    """Public addresses still pass — the gate must not become a blanket refusal."""
    assert guard._is_private_ip(ip) is False


def test_is_public_url_allows_public_host(monkeypatch):
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('93.184.216.34'))
    assert guard._is_public_url('https://example.com/a.jpg') is True


def test_is_public_url_rejects_cgnat_host(monkeypatch):
    """A host resolving into 100.64.0.0/10 is not public, even though is_private is False."""
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('100.64.0.1'))
    assert guard._is_public_url('http://example.com/a.jpg') is False


def test_is_public_url_rejects_metadata_host(monkeypatch):
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('169.254.169.254'))
    assert guard._is_public_url('http://example.com/latest/meta-data/') is False


def test_is_public_url_rejects_mixed_resolution(monkeypatch):
    """One private address in the set is enough — the whole host is refused."""

    def _mixed(host, port, *args, **kwargs):
        return [(2, 1, 6, '', ('93.184.216.34', 0)), (2, 1, 6, '', ('10.0.0.5', 0))]

    monkeypatch.setattr(guard.socket, 'getaddrinfo', _mixed)
    assert guard._is_public_url('http://example.com/a.jpg') is False


@pytest.mark.parametrize('url', ['ftp://example.com/a.jpg', 'file:///etc/passwd', 'javascript:alert(1)', '//example.com/a'])
def test_is_public_url_rejects_non_http_schemes(url, monkeypatch):
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('93.184.216.34'))
    assert guard._is_public_url(url) is False


def test_is_public_url_rejects_resolution_failure(monkeypatch):
    def _gaierror(host, port, *args, **kwargs):
        raise guard.socket.gaierror('NXDOMAIN')

    monkeypatch.setattr(guard.socket, 'getaddrinfo', _gaierror)
    assert guard._is_public_url('https://nxdomain.invalid/a.jpg') is False


def test_validate_download_url_blocks_cgnat(monkeypatch):
    """The gate its callers actually use refuses the CGNAT target."""
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('100.64.0.1'))
    assert guard._validate_download_url('http://100.64.0.1/a.jpg') is False


def test_validate_download_url_allows_public(monkeypatch):
    monkeypatch.setattr(guard.socket, 'getaddrinfo', _fake_getaddrinfo('93.184.216.34'))
    assert guard._validate_download_url('https://example.com/a.jpg') is True
