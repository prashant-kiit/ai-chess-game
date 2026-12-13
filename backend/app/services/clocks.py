"""A Player's Clock: how much of their time is left, and when it runs out.

Pure, like `chess_rules` and for the same reason — a FEN in, a Move out; here a
pair of instants in, milliseconds out. No session, no socket, no `asyncio` and
no Game row. Everything that needs a database or a deadline to sleep until gets
its answer from here and does the waiting somewhere else.

Two ways to arrive at the same number, which is ADR-0003's bargain applied to
time rather than to Positions:

- `replay` sums the gaps in the Move log. The log is the source of truth, so
  this is the authority, and it is what the cached columns on `games` are a
  cache *of*.
- `spend` takes those cached columns and charges the side to move for the gap
  that is still open. One subtraction instead of a scan, which is what every
  frame and every timer actually uses.

A Clock is only ever spent by the Player holding the Turn, and never gains
time: there is no increment and no delay — ADR-0008.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from app.config import settings
from app.models import Colour

MS_PER_SECOND = 1000
SECONDS_PER_MINUTE = 60


@dataclass(frozen=True)
class Clocks:
    """Both Players' Clocks at one instant, in milliseconds remaining.

    The pair rather than one apiece: a Move charges one Clock and leaves the
    other alone, and every caller — the cache, the frame, the deadline — wants
    to say both in the same breath.
    """

    white_ms: int
    black_ms: int

    def of(self, colour: Colour) -> int:
        """What this Colour has left."""
        return self.white_ms if colour is Colour.WHITE else self.black_ms

    def charged(self, colour: Colour, ms: int) -> "Clocks":
        """These Clocks with `ms` taken off this Colour's, floored at zero.

        Floored and never negative: a Clock that has run out has run out, and
        how far past the deadline the server got round to noticing is an
        accident of scheduling that nothing should be able to read off a row.
        """
        return self._with(colour, max(self.of(colour) - ms, 0))

    def emptied(self, colour: Colour) -> "Clocks":
        """These Clocks with this Colour's at zero — the Clock that ran out."""
        return self._with(colour, 0)

    def _with(self, colour: Colour, ms: int) -> "Clocks":
        field = "white_ms" if colour is Colour.WHITE else "black_ms"
        return replace(self, **{field: ms})


def full_ms() -> int:
    """The time each Player starts with — `APP_GAME_MINUTES`, in milliseconds.

    Converted here and nowhere else. Minutes are what a person sets; everything
    inside this feature counts in milliseconds.
    """
    return settings.game_minutes * SECONDS_PER_MINUTE * MS_PER_SECOND


def full() -> Clocks:
    """A Game's Clocks at its first Ply: the whole of `APP_GAME_MINUTES`, each."""
    return Clocks(white_ms=full_ms(), black_ms=full_ms())


def replay(started_at: datetime, stamps: Sequence[datetime]) -> Clocks:
    """Both Clocks as the Move log has them, `stamps` in Ply order.

    `started_at` stands in as Ply zero — White's Clock starts when the Game
    does, not when they first Move (ADR-0008), so the gap before the first Ply
    is White's to pay for. Plies alternate from there, so the gap at an even
    index is always White's.

    The authority the cached columns answer to. Nothing in the request path
    calls it; a migration, a repair or a test comparing the cache against the
    log does.
    """
    clocks = full()
    previous = started_at
    for index, stamp in enumerate(stamps):
        colour = Colour.WHITE if index % 2 == 0 else Colour.BLACK
        clocks = clocks.charged(colour, _elapsed_ms(previous, stamp))
        previous = stamp
    return clocks


def spend(clocks: Clocks, to_move: Colour, since: datetime, now: datetime) -> Clocks:
    """`clocks`, with the side to move charged for the time since `since`.

    `since` is when it became their Turn: the stamp of the last Move, or the
    Game's own if none has been played. The Player not to move is untouched,
    which is the whole of what "a Clock runs only on your own Turn" means.
    """
    return clocks.charged(to_move, _elapsed_ms(since, now))


def deadline(clocks: Clocks, to_move: Colour, since: datetime) -> datetime:
    """The instant the side to move runs out, if they never Move.

    What `app/ws/clocks.py` sleeps until. A Clock already empty yields `since`
    itself, which is in the past — a timer armed for it fires at once, which is
    the right answer.
    """
    return since + timedelta(milliseconds=clocks.of(to_move))


def has_time(clocks: Clocks, to_move: Colour, since: datetime, now: datetime) -> bool:
    """Whether the side to move still has time to make a Move at `now`.

    False exactly on the deadline, not a millisecond after: a Clock that has
    reached zero has run out, and a Move offered at that instant is late
    (ADR-0009).
    """
    return spend(clocks, to_move, since, now).of(to_move) > 0


def _elapsed_ms(since: datetime, now: datetime) -> int:
    """Whole milliseconds between two instants, never negative.

    Negative is clock skew, not a Player earning time back: `now` comes from
    the app and `games.created_at` from the database, so the two can disagree
    by a hair. Nobody is charged for that, and nobody is paid for it either.
    """
    return max(int((now - since).total_seconds() * MS_PER_SECOND), 0)
