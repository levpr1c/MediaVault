"""Real video dimensions persist into ``files.width`` / ``files.height``.

THE DEFECT. ``get_image_dimensions`` was PIL-only, so every clip resolved to
``(0, 0)``. Downstream, ``getThumbRatio(0, 0)`` degrades to ``DEFAULT_RATIO``
(1), so ``computeMasonry`` writes ``height = colWidth / 1``: a SQUARE box in
which the clip's own ratio never appears. The true size was already on this
machine — ``services/thumbnail.py`` parses the real ``WxH`` out of ffmpeg's
stderr and throws it away into a debug string.

WHAT IS PINNED HERE: the PROBE (``get_image_dimensions`` → ffprobe), including
its failure modes. The scans and the tagfetch tasks persist what the probe
returns; the one-shot ``POST /api/backfill_video_dimensions`` repair endpoint
was deleted because nothing called it.

The probe's contract is one-sided and deliberately so: EVERY failure path
returns ``(0, 0)``. A hard failure would leak ``0/0`` straight back into the
gallery, which is the bug being fixed, so "unknown" stays the safe answer.
``test_get_image_dimensions_returns_zero_zero_when_ffprobe_is_absent`` is the
counterweight that keeps a broken probe from being "fixed" by returning
garbage — it is GREEN from the first commit and must stay green.
"""

import subprocess

import pytest

from app.services import media_helpers as media_helpers_mod

# Ground truth measured with ffprobe on the live corpus, in both orientations.
# A probe that hardcodes 1920x1080 passes the first case and fails the rest.
GROUND_TRUTH = [
    ('1920x1080', (1920, 1080)),
    ('480x678', (480, 678)),
    ('1406x1976', (1406, 1976)),
    ('608x1080', (608, 1080)),
    ('750x1334', (750, 1334)),
]


class _FakeResult:
    def __init__(self, returncode=0, stdout='', stderr=''):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def _clip(tmp_path, name='clip.mp4'):
    """A file with bytes that are NOT a decodable image or a decodable clip.

    PIL cannot open it, so a ``(0, 0)`` answer can only come from the probe —
    never from a stray success path in the image branch.
    """
    p = tmp_path / name
    p.write_bytes(b'\x00' * 64)
    return str(p)


def _ffprobe(monkeypatch, result=None, raises=None):
    """Make ffprobe report `result` (or raise `raises`) and record its argv."""
    seen = {}

    def fake_run(args, **kwargs):
        seen['args'] = args
        seen['timeout'] = kwargs.get('timeout')
        if raises is not None:
            raise raises
        return result

    monkeypatch.setattr(media_helpers_mod, '_FFPROBE_AVAILABLE', True)
    monkeypatch.setattr(subprocess, 'run', fake_run)
    return seen


# ── the probe ────────────────────────────────────────────────────────────


def test_get_image_dimensions_returns_zero_zero_when_ffprobe_is_absent(tmp_path, monkeypatch):
    """Given no ffprobe on PATH — When a video is measured — Then (0, 0), and nothing is spawned."""
    monkeypatch.setattr(media_helpers_mod, '_FFPROBE_AVAILABLE', False)

    def _must_not_run(*args, **kwargs):
        raise AssertionError('subprocess.run must not be called when ffprobe is absent')

    monkeypatch.setattr(subprocess, 'run', _must_not_run)

    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == (0, 0)


@pytest.mark.parametrize(('stdout', 'expected'), GROUND_TRUTH)
def test_get_image_dimensions_probes_a_video_via_ffprobe(tmp_path, monkeypatch, stdout, expected):
    """Given ffprobe can read the clip — When its dimensions are taken — Then the real WxH is returned."""
    seen = _ffprobe(monkeypatch, _FakeResult(stdout=f'{stdout}\n'))

    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == expected
    # The probe must target the VIDEO stream and must be bounded, not unbounded.
    assert 'v:0' in seen['args']
    assert isinstance(seen['timeout'], (int, float)) and seen['timeout'] > 0


def test_get_image_dimensions_returns_zero_zero_on_ffprobe_timeout(tmp_path, monkeypatch):
    """Given ffprobe hangs — When the probe gives up — Then (0, 0), never an exception."""
    _ffprobe(monkeypatch, raises=subprocess.TimeoutExpired(cmd='ffprobe', timeout=5))

    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == (0, 0)


@pytest.mark.parametrize(
    'result',
    [
        pytest.param(_FakeResult(returncode=1, stderr='Invalid data found when processing input'), id='exit_nonzero'),
        pytest.param(_FakeResult(returncode=0, stdout=''), id='empty_stdout'),
        pytest.param(_FakeResult(returncode=0, stdout='N/A\n'), id='not_a_number'),
        pytest.param(_FakeResult(returncode=0, stdout='0x0\n'), id='zero_by_zero'),
        pytest.param(_FakeResult(returncode=0, stdout='1920x\n'), id='half_a_pair'),
    ],
)
def test_a_video_ext_that_ffprobe_cannot_read_is_not_an_exception(tmp_path, monkeypatch, result):
    """Given ffprobe cannot answer — When the probe runs — Then (0, 0) and no raise.

    ``OSError`` / ``SubprocessError`` are in the same family: ffprobe could not be
    spawned or died abnormally, which is also "cannot read this file".
    """
    _ffprobe(monkeypatch, result=result)
    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == (0, 0)

    _ffprobe(monkeypatch, raises=OSError('ffprobe: cannot execute'))
    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == (0, 0)

    _ffprobe(monkeypatch, raises=subprocess.SubprocessError('boom'))
    assert media_helpers_mod.get_image_dimensions(_clip(tmp_path)) == (0, 0)
