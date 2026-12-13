"""Clock arithmetic — seam 2, the same bargain `test_chess_rules.py` strikes.

Pure: datetimes in, milliseconds out. No session, no socket, no Game. The
Timeout a Player actually suffers is seam 1's job
(`tests/test_clock_timeouts.py`); this is the sum that decides it.

Every expected value here is worked out by hand from the wall-clock gaps, never
by calling the code twice.
"""

from datetime import UTC, datetime, timedelta

from app.models import Colour
from app.services import clocks

# An arbitrary instant to measure from. Fixed, so a gap is a subtraction.
START = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)

# Thirty minutes, the `APP_GAME_MINUTES` default, in milliseconds.
FULL_MS = 30 * 60 * 1000


def at(seconds: float) -> datetime:
    """`seconds` after START."""
    return START + timedelta(seconds=seconds)


def test_a_game_with_no_moves_has_spent_nothing() -> None:
    assert clocks.replay(START, []) == clocks.Clocks(white_ms=FULL_MS, black_ms=FULL_MS)


def test_each_player_is_charged_for_their_own_plies() -> None:
    # Gaps of 10s, 15s and 15s. The first and third are White's Plies, the
    # second is Black's: White has spent 25s, Black 15s.
    played = clocks.replay(START, [at(10), at(25), at(40)])

    assert played.white_ms == FULL_MS - 25_000
    assert played.black_ms == FULL_MS - 15_000


def test_the_side_to_move_is_charged_for_the_pending_gap() -> None:
    held = clocks.Clocks(white_ms=FULL_MS, black_ms=FULL_MS)

    spent = clocks.spend(held, Colour.WHITE, since=START, now=at(12))

    assert spent.white_ms == FULL_MS - 12_000
    assert spent.black_ms == FULL_MS


def test_a_clock_never_goes_below_zero() -> None:
    held = clocks.Clocks(white_ms=5_000, black_ms=FULL_MS)

    spent = clocks.spend(held, Colour.BLACK, since=START, now=at(3600))

    assert spent.black_ms == 0


def test_a_clock_empties_exactly_on_its_deadline() -> None:
    held = clocks.Clocks(white_ms=FULL_MS, black_ms=90_000)

    due = clocks.deadline(held, Colour.BLACK, since=START)

    assert due == at(90)
    assert clocks.has_time(held, Colour.BLACK, since=START, now=at(89.999))
    assert not clocks.has_time(held, Colour.BLACK, since=START, now=due)


def test_a_full_clock_comes_from_the_setting() -> None:
    assert clocks.full() == clocks.Clocks(white_ms=FULL_MS, black_ms=FULL_MS)
