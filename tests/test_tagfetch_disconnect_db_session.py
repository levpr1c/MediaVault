"""Cancel-unwind hardening for the central get_async_session (T2 / Wave 1).

Cancel during session close must not propagate OperationalError nor corrupt
the pool: the cancel itself (CancelledError) must always propagate, while a
narrow OperationalError('no active connection') raised on the cancel-unwind
path is suppressed so the next session stays usable.
"""

import asyncio
import contextlib

from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import _db_gate, get_async_session


async def test_get_async_session_cancel_unwind_shielded(monkeypatch):
    orig_close = AsyncSession.close

    async def flaky_close(self):
        raise OperationalError('SELECT 1', {}, Exception('no active connection'))

    monkeypatch.setattr(AsyncSession, 'close', flaky_close)

    entered = asyncio.Event()

    async def use_session():
        async with get_async_session():
            entered.set()
            await asyncio.sleep(60)

    task = asyncio.create_task(use_session())
    await entered.wait()
    await asyncio.sleep(0.05)
    task.cancel()
    try:
        await task
    except OperationalError as exc:
        raise AssertionError(f'RED: OperationalError propagated on cancel unwind: {exc}') from exc
    except asyncio.CancelledError:
        pass
    else:
        raise AssertionError('RED: expected CancelledError to propagate, task completed normally')
    assert task.cancelled(), 'cancel itself must propagate (task.cancelled())'

    monkeypatch.setattr(AsyncSession, 'close', orig_close)
    async with get_async_session() as session:
        await session.execute(text('SELECT 1'))


async def test_dbgate_reader_counter_stable_on_cancel():
    """T3: cancel landing in _DBGate.read() finally must not leak _readers.

    Holds the gate Condition so the finally re-acquire blocks, then injects
    a second cancel into that window. Pre-fix the acquire is cancelled and
    the decrement is skipped (_readers leaks, writer notify lost → writer
    starvation on the db_mgmt swap drain). Post-fix the decrement runs under
    shield and the cancel still propagates.
    """
    gate = _db_gate
    baseline = gate._readers
    saved_waiting = gate._writer_waiting
    cond = gate._condition()
    notified = False
    orig_notify_all = cond.notify_all

    def tracking_notify_all():
        nonlocal notified
        notified = True
        return orig_notify_all()

    cond.notify_all = tracking_notify_all  # type: ignore[method-assign]
    lock_held = False
    try:
        entered = asyncio.Event()

        async def reader():
            async with gate.read():
                entered.set()
                await asyncio.sleep(60)

        task = asyncio.create_task(reader())
        await entered.wait()
        assert gate._readers == baseline + 1
        gate._writer_waiting = True
        await cond.acquire()
        lock_held = True
        task.cancel()  # unwind body into finally; finally blocks on held cond
        await asyncio.sleep(0.05)
        task.cancel()  # cancel lands inside the finally re-acquire window
        cond.release()
        lock_held = False
        try:
            await task
        except asyncio.CancelledError:
            pass
        else:
            raise AssertionError('RED: expected CancelledError to propagate')
        assert task.cancelled(), 'cancel itself must propagate (task.cancelled())'
        assert gate._readers == baseline, (
            f'RED: _readers leaked on cancel in finally: {gate._readers!r} != baseline {baseline!r}'
        )
        assert notified, 'RED: writer notify lost on cancel in finally (swap drain would starve)'
    finally:
        if lock_held:
            with contextlib.suppress(RuntimeError):
                cond.release()
        cond.notify_all = orig_notify_all  # type: ignore[method-assign]
        gate._readers = baseline
        gate._writer_waiting = saved_waiting
