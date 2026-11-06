"""`tasks/scan_markers.py` must LOG in its except blocks, not raise NameError.

THE DEFECT
----------
`scan_markers.py` imports `log_debug, log_debug_green, log_debug_red,
log_warning` (`:10`) and then calls `log_error(...)` at five places — `:21`,
`:32`, `:45`, `:70`, `:106` — with no import for it. So every `except` block in
the module dies with `NameError` instead of the log line it was written to emit.

This is not cosmetic, and it is on the tagfetch critical path. The five sites
are the failure handlers for `ensure_auto_scan_table`, `ensure_scan_results_table`,
`mark_tags_found`, `mark_tags_not_found` and `mark_auto_scanned` — i.e. every
writer of `scan_results` / `auto_scan`, the tables `POST /api/check_status` and
`POST /api/auto_scan` read. Each one only runs when its statement FAILED
(no DB file, lock contention, schema drift, teardown race). Under those
conditions:

* the intended log line never appears, so the failure is invisible in the log;
* the `NameError` escapes the handler into the caller's `except Exception`, so a
  swallowed database hiccup is reported as a per-file `file_error` frame in the
  SSE stream (or a 500 from `/api/save_file`).

The name is already documented as known debt in `tasks/AGENTS.md`; this pins it
so it cannot come back, and so the fix cannot be reverted to "it only affects
logging".

`unittest.mock` and real DB writes are banned by `tests/AGENTS.md`; the DB seam
is monkeypatched instead and no table is dropped.
"""

import ast
import inspect
import pathlib

import pytest

import app.tasks.scan_markers as sm

_MODULE = pathlib.Path(sm.__file__)


async def _no_session(*args, **kwargs):
    raise RuntimeError('simulated database failure')


@pytest.fixture
def broken_db(monkeypatch):
    """Every session in the module fails, so each `except` block is entered."""
    monkeypatch.setattr(sm, 'get_async_session', _no_session)


@pytest.mark.parametrize('writer,args', [
    ('ensure_auto_scan_table', ()),
    ('ensure_scan_results_table', ()),
    ('mark_tags_found', ('x',)),
    ('mark_tags_not_found', ('x',)),
    ('mark_auto_scanned', ('x',)),
])
async def test_writer_failure_logs_instead_of_raising_nameerror(broken_db, caplog, writer, args):
    """The handler must COMPLETE — nothing may escape it.

    Red before the fix: `NameError: name 'log_error' is not defined` propagates
    out of the writer. Deliberately NOT wrapped in `contextlib.suppress`: a
    suppress would make this test pass with the defect still in place, which is
    exactly what happened the first time it was written.
    """
    with caplog.at_level('ERROR'):
        await getattr(sm, writer)(*args)


async def test_failure_handler_actually_emits_a_log_record(broken_db, caplog):
    """Not just "did not raise" — the log line the author wrote must appear.

    A `pass` in the handler would also stop the NameError. The point of these
    blocks is the diagnosis, so the record is asserted.
    """
    with caplog.at_level('ERROR'):
        await sm.mark_tags_not_found('x')
    errors = [r for r in caplog.records if r.levelname == 'ERROR']
    assert errors, 'the except block swallowed the failure without logging it'
    assert 'mark_tags_not_found' in errors[0].getMessage()


def test_every_log_call_has_a_module_level_logger():
    """Static guard over all five sites, so a sixth cannot be added broken.

    Every `log.<level>(...)` call must resolve against the module-level
    `log = get_logger(__name__)`; a call with no logger in scope is exactly the
    NameError this file was written for. Catches the whole class, not the five
    lines known today.
    """
    tree = ast.parse(_MODULE.read_text(encoding='utf-8'))
    defined = {
        target.id
        for node in tree.body
        if isinstance(node, ast.Assign)
        for target in node.targets
        if isinstance(target, ast.Name)
    }
    called = {
        node.func.value.id
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
        and isinstance(node.func.value, ast.Name)
        and node.func.attr in ('debug', 'info', 'warning', 'error')
        and node.func.value.id == 'log'
    }
    assert called, 'scan_markers.py no longer logs at all'
    assert called <= defined, f'{_MODULE.name} calls {sorted(called - defined)} without a logger'


def test_error_logger_is_available_at_module_scope():
    """`_no_session` aside, the logger object must exist at module scope.

    A bare `log_error(...)` call with no import is what made these five handlers
    explode; the structlog replacement is `log.error(...)` on a module-level `log`.
    """
    assert hasattr(sm, 'log'), 'no module-level logger in scan_markers'
    assert callable(sm.log.error)


def test_scan_markers_is_re_exported_by_the_scan_facade():
    """`tasks/scan.py` re-exports these writers; the facade must stay complete.

    The writers are reached through the facade from `tagfetch_ops`, `tagfetch_save`
    and `tagfetch_scan`, so a rename that leaves the facade dangling breaks three
    modules at runtime rather than at import.
    """
    import app.tasks.scan as facade

    for name in ('mark_tags_found', 'mark_tags_not_found', 'mark_auto_scanned',
                 'ensure_auto_scan_table', 'ensure_scan_results_table',
                 'is_auto_scanned', 'has_tags_found', 'was_tags_not_found'):
        assert hasattr(facade, name), f'tasks/scan.py no longer re-exports {name}'
    assert facade.mark_tags_found is sm.mark_tags_found, 'facade points elsewhere'


def test_handlers_were_not_silently_emptied():
    """Guard against 'fix' by deleting the except bodies.

    Cheaper and less brittle than asserting on log text: a handler that catches
    and does nothing would satisfy every other test here.
    """
    src = inspect.getsource(sm.mark_tags_not_found)
    assert 'except' in src, 'the failure handler was removed entirely'
    assert 'log.error' in src, 'the failure handler no longer logs'
