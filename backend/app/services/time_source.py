"""The one place the application asks what time it is.

A thirty-minute Clock cannot be tested against real elapsed time, and testing
it by writing rows with doctored stamps tests the fixture rather than the sum.
So every instant this feature records or compares comes from here, and the test
suite replaces `now` with one it drives — `tests/conftest.py`, `fake_time`.

Two rules keep that substitution honest:

- Call it as `time_source.now()`, never `from app.services.time_source import
  now`. A name bound at import time is not the one a test replaces.
- Nothing else calls `datetime.now`, and no Clock is computed from a stamp the
  database generated for itself. `func.now()` is transaction-start time in
  Postgres, so a long transaction would mis-charge a Player for the time its
  own commit took.

`games.created_at` and `moves.created_at` are therefore written explicitly from
here, overriding the `server_default` the mixin carries for every other table.
"""

from datetime import UTC, datetime


def now() -> datetime:
    """The current instant, timezone-aware.

    Aware and never naive: it is subtracted from stamps read back out of
    `timestamptz` columns, and mixing the two raises rather than merely being
    wrong.
    """
    return datetime.now(UTC)
