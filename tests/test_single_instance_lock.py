"""Single-instance lock: a second server must refuse the same database file.

Uses only tmp_path (never the live DB dir, never boots a server).
"""

import subprocess
import sys

import run


def _second_acquire_exit_code(lock_path: str) -> int:
    """Try acquiring the lock from a separate process (true flock contender)."""
    code = (
        'import sys; sys.path.insert(0, "src"); '
        'import run; '
        f'run.acquire_instance_lock({lock_path!r})'
    )
    proc = subprocess.run(
        [sys.executable, '-c', code],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert 'already running' in proc.stderr
    return proc.returncode


def test_second_process_refused_while_first_holds(tmp_path):
    lock = str(tmp_path / '.mediavault.lock')
    fd = run.acquire_instance_lock(lock)
    try:
        assert _second_acquire_exit_code(lock) == 2
    finally:
        fd.close()
        run._INSTANCE_LOCK_FD = None


def test_lock_reacquirable_after_release(tmp_path):
    lock = str(tmp_path / '.mediavault.lock')
    fd = run.acquire_instance_lock(lock)
    fd.close()
    run._INSTANCE_LOCK_FD = None
    fd2 = run.acquire_instance_lock(lock)
    try:
        assert _second_acquire_exit_code(lock) == 2
    finally:
        fd2.close()
        run._INSTANCE_LOCK_FD = None
