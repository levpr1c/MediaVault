"""Cryptomator vault supervision — Approach A (in-app VaultManager).

Locked decisions (grilling rounds 1–2, plan `.omo/plans/backend-cleanup.md`
vault section, lavish `.lavish/vault-approaches.html`):
- 1 vault, read/write FUSE mount; FUSE is a hard dependency (no fallbacks).
- Start locked; unlock on user login (after full auth incl. 2FA) or on
  file operations when the password is stored (keyring/env).
- Idle auto-lock: default 15 min, configurable via settings
  (``vault_idle_minutes``); file serving resets the timer.
- Lock sequence: freeze new opens (callers return 423) → grace period
  (``vault_grace_seconds``, default 30) letting open FDs drain → SIGINT →
  ``fusermount -u`` on stale mount. Re-unlock is transparent via keyring.
- Password lives in KeyringStore (``credential_store``) with chmod-600
  env-file fallback; passed to cryptomator-cli ONLY via stdin, never logged.
- Single Granian worker owns the mount lifecycle (``workers=1`` forced).
"""

import asyncio
import os
import shutil
import signal
import time

from fastapi.responses import JSONResponse

from ..logging_setup import get_logger

log = get_logger(__name__)

MOUNT_TIMEOUT = 30
MOUNT_POLL_INTERVAL = 0.5

_CLI_CANDIDATES = (
    '/opt/cryptomator-cli/cryptomator-cli',
    os.path.expanduser('~/.local/share/cryptomator-cli/cryptomator-cli'),
)


class VaultLocked(Exception):
    """Raised when vault access is attempted while locked and no stored password exists."""


class VaultManager:
    """Owns one cryptomator-cli unlock subprocess + its FUSE mount."""

    def __init__(self, settings_getter, credential_getter=None):
        """
        settings_getter: () -> settings dict (vault_path, vault_mountpoint,
            cryptomator_cli_path, vault_idle_minutes, vault_grace_seconds).
        credential_getter: () -> password str | None (KeyringStore/env).
        """
        self._settings_getter = settings_getter
        self._credential_getter = credential_getter
        self._process = None
        self._state = 'locked'
        self._idle_task = None
        self._last_activity = 0.0
        self._lock = asyncio.Lock()

    # ── Introspection ──

    @property
    def state(self):
        return self._state

    def cli_path(self):
        s = self._settings_getter()
        configured = (s.get('cryptomator_cli_path') or '').strip()
        if configured and os.path.isfile(configured) and os.access(configured, os.X_OK):
            return configured
        found = shutil.which('cryptomator-cli')
        if found:
            return found
        for candidate in _CLI_CANDIDATES:
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
        return None

    def is_mounted(self):
        s = self._settings_getter()
        mountpoint = (s.get('vault_mountpoint') or s.get('media_dir') or '').strip()
        if not mountpoint:
            return False
        try:
            return os.path.ismount(mountpoint)
        except OSError:
            return False

    def status(self):
        s = self._settings_getter()
        idle_left = None
        if self._state == 'ready' and self._last_activity:
            idle_min = self._idle_minutes()
            idle_left = max(0, int(idle_min * 60 - (time.monotonic() - self._last_activity)))
        return {
            'state': self._state,
            'mounted': self.is_mounted(),
            'cli_available': self.cli_path() is not None,
            'vault_configured': bool((s.get('vault_path') or '').strip()),
            'idle_seconds_left': idle_left,
        }

    # ── Settings helpers ──

    def _vault_path(self):
        return (self._settings_getter().get('vault_path') or '').strip()

    def _mountpoint(self):
        s = self._settings_getter()
        return ((s.get('vault_mountpoint') or s.get('media_dir') or '').strip())

    def _idle_minutes(self):
        try:
            return max(1, int(self._settings_getter().get('vault_idle_minutes', 15)))
        except (TypeError, ValueError):
            return 15

    def _grace_seconds(self):
        try:
            return max(0, int(self._settings_getter().get('vault_grace_seconds', 30)))
        except (TypeError, ValueError):
            return 30

    def _password(self, explicit=None):
        if explicit:
            return explicit
        if self._credential_getter is not None:
            try:
                pw = self._credential_getter()
            except Exception as e:
                log.error('vault: credential lookup failed', error=e)
                pw = None
            if pw:
                return pw
        return None

    # ── Lifecycle ──

    async def unlock(self, password=None, timeout=MOUNT_TIMEOUT):
        """Unlock vault (idempotent when ready). Raises VaultLocked/RuntimeError."""
        async with self._lock:
            if self._state == 'ready' and self.is_mounted():
                self._touch()
                return True
            cli = self.cli_path()
            if not cli:
                raise RuntimeError('cryptomator-cli not found (settings cryptomator_cli_path)')
            vault_path = self._vault_path()
            if not vault_path:
                raise RuntimeError('vault_path not configured')
            pw = self._password(password)
            if not pw:
                raise VaultLocked('vault locked and no stored password')
            mountpoint = self._mountpoint()
            if not mountpoint:
                raise RuntimeError('no mountpoint (vault_mountpoint/media_dir)')
            os.makedirs(mountpoint, exist_ok=True)
            self._state = 'mounting'
            log.info('vault: unlocking (FUSE) ->', mountpoint=mountpoint)
            try:
                self._process = await asyncio.create_subprocess_exec(
                    cli, 'unlock', '--password:stdin',
                    '--mounter=org.cryptomator.frontend.fuse.mount.LinuxFuseMountProvider',
                    '--mountPoint', mountpoint, vault_path,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                assert self._process.stdin is not None
                self._process.stdin.write(pw.encode())
                await self._process.stdin.drain()
                self._process.stdin.close()
            finally:
                pw = ''
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                if self._process.returncode is not None:
                    raise RuntimeError(
                        f'cryptomator-cli exited during unlock (code {self._process.returncode})')
                if self.is_mounted():
                    break
                await asyncio.sleep(MOUNT_POLL_INTERVAL)
            else:
                await self._terminate_process()
                raise RuntimeError('FUSE mount did not appear in time')
            self._state = 'ready'
            self._touch()
            self._arm_idle()
            log.info('vault: ready at', mountpoint=mountpoint)
            return True

    async def lock(self):
        """Freeze → grace → SIGINT → fusermount fallback. Idempotent."""
        async with self._lock:
            if self._state == 'locked':
                return True
            self._state = 'locking'
            self._cancel_idle()
            grace = self._grace_seconds()
            if grace > 0:
                log.info('vault: grace for open handles', grace=grace)
                await asyncio.sleep(grace)
            await self._terminate_process()
            mountpoint = self._mountpoint()
            if mountpoint and self.is_mounted():
                log.error('vault: stale mount, fusermount -u', mountpoint=mountpoint)
                proc = await asyncio.create_subprocess_exec(
                    'fusermount', '-u', mountpoint,
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                await proc.wait()
            self._state = 'locked'
            log.info('vault: locked')
            return True

    async def ensure_ready(self, timeout=MOUNT_TIMEOUT):
        """Transparent re-unlock for file operations (keyring password)."""
        if self._state == 'ready' and self.is_mounted():
            self._touch()
            return True
        return await self.unlock(timeout=timeout)

    def touch(self):
        """Record file activity (resets idle timer)."""
        if self._state == 'ready':
            self._touch()

    async def gate(self, timeout=15):
        """File-serving gate: touch idle timer, transparent unlock, else 423/503.

        Returns None when serving may proceed, else a JSONResponse to return.
        No vault configured -> None (zero behavior change).
        """
        s = self._settings_getter()
        if not (s.get('vault_path') or '').strip():
            return None
        self.touch()
        if self._state == 'ready' and self.is_mounted():
            return None
        try:
            await self.ensure_ready(timeout=timeout)
        except VaultLocked:
            return JSONResponse(status_code=423, content={'error': 'locked_no_password'})
        except Exception as e:
            log.error('vault gate: unlock failed', error=e)
            return JSONResponse(status_code=503, content={'error': 'vault_unavailable'})
        return None

    async def teardown(self):
        """Lifespan shutdown hook: cancel idle, lock, free the mount."""
        self._cancel_idle()
        try:
            await self.lock()
        except Exception as e:
            log.error('vault teardown failed', error=e)
            await self._terminate_process()
            self._state = 'locked'

    # ── Internals ──

    def _touch(self):
        self._last_activity = time.monotonic()
        self._arm_idle()

    def _arm_idle(self):
        self._cancel_idle()
        idle_min = self._idle_minutes()

        async def _watchdog():
            try:
                await asyncio.sleep(idle_min * 60)
                log.info('vault: idle min reached, auto-locking', idle_min=idle_min)
                await self.lock()
            except asyncio.CancelledError:
                pass

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._idle_task = loop.create_task(_watchdog())

    def _cancel_idle(self):
        task, self._idle_task = self._idle_task, None
        if task is not None and not task.done():
            task.cancel()

    async def _terminate_process(self):
        proc, self._process = self._process, None
        if proc is None:
            return
        if proc.returncode is not None:
            return
        try:
            proc.send_signal(signal.SIGINT)
        except ProcessLookupError:
            return
        try:
            await asyncio.wait_for(proc.wait(), timeout=10)
        except asyncio.TimeoutError:
            log.error('vault: SIGINT ignored, SIGKILL')
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()
