"""TOTP replay guard — one code, one login (RFC 6238 step bookkeeping).

A six-digit TOTP code is valid for its whole 30-second step, and
``pyotp.TOTP.verify(..., valid_window=1)`` widens that to the neighbouring
two steps — roughly 90 seconds in which the SAME code is accepted again and
again. Nothing about the ``users`` row remembered that a code had already been
used, so an observed code could be replayed inside that window.

``users.totp_last_step`` closes it: the highest step ever accepted for a user.
A code is accepted only when the step it belongs to is strictly greater than
the stored one, so a replay — and any code from an older window — is refused.

Why the step and not the code:

* no secret material is added to the database — the step says nothing about
  the code, and the code is derived from the secret anyway;
* the comparison carries no timezone semantics: a step is
  ``int(unix_time // 30)``, an absolute count;
* a client whose clock is one window ahead still logs in exactly once — the
  accepted step is remembered as-is and the next window moves forward from it.

The consumption itself is a single conditional UPDATE
(:data:`CLAIM_TOTP_STEP_SQL`) so two concurrent logins cannot both pass the
same code: whichever statement runs second matches zero rows.
"""

import hmac
import time
from datetime import datetime, timezone

#: RFC 6238 default step, and pyotp's `TOTP.interval`.
STEP_SECONDS = 30

#: Same tolerance as the existing `pyotp ... verify(code, valid_window=1)`:
#: the current step plus one step either side (~90 s of wall clock).
VALID_WINDOW = 1

#: Claim a step for a user. `COALESCE(..., -1)` makes "never used" (-1) lose
#: against every real step, which is >= 0. `rowcount` is the decision:
#: 1 = this request consumed the code, 0 = somebody else already did.
CLAIM_TOTP_STEP_SQL = (
    'UPDATE users SET totp_last_step = :step '
    'WHERE id = :id AND COALESCE(totp_last_step, -1) < :step'
)


def current_step(now: float | None = None) -> int:
    """RFC 6238 step number for `now` (unix seconds, default: right now)."""
    return int((time.time() if now is None else now) // STEP_SECONDS)


def matched_step(
    totp,
    code: str,
    now: float | None = None,
    valid_window: int = VALID_WINDOW,
) -> int | None:
    """Return the step whose code equals `code`, or ``None`` if none does.

    Mirrors ``pyotp.TOTP.verify(code, valid_window=N)`` exactly — same window
    (``now`` step, offsets -N..+N), same string comparison — but reports WHICH
    step matched instead of only a boolean, because the step is what gets
    persisted. `now` is threaded through from the caller so verification and
    bookkeeping cannot straddle a step boundary.
    """
    base = current_step(now)
    ref = datetime.fromtimestamp(base * STEP_SECONDS, tz=timezone.utc)
    for offset in range(-valid_window, valid_window + 1):
        if hmac.compare_digest(str(totp.at(ref, counter_offset=offset)), str(code)):
            return base + offset
    return None
