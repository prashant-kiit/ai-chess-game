"""The timers that end a Game nobody is touching.

Every other Termination is produced by a frame somebody sent. A Timeout is
produced by silence, so something has to be awake to notice it — ADR-0008.

This is the `ws/` side of the line `app/services/games.py` draws in its own
docstring. It owns no rules: it sleeps until a deadline the service worked out,
asks the service to end the Game, and pushes the frames. Whether the Game
actually ended is the service's answer and not this module's guess, which is
what makes a timer a reminder rather than a verdict — woken early by a
rescheduled deadline, a restart or a sleep that came back a hair short, it
finds time left, says nothing, and goes back to sleep for the rest.

A timer is never the only thing standing between a Game and its Clock. The
service checks the Clock ahead of every Move and Resignation as well, so a
timer that was cancelled, never armed, or lost with the process costs
punctuality and nothing else.

The task map lives in this process, exactly as the connection registry does
(ADR-0005), and for a sharper reason: a second worker would hold a second set
of sockets, so the frames this module sends would reach half the Players.
Tasks die with the process, which is why `game:state` re-arms on every
reconnect — `.scratch/timed-games/spec.md#who-notices`.
"""

import asyncio
import logging
import uuid
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app import db
from app.services import games, time_source
from app.ws import endings

logger = logging.getLogger(__name__)

# How far past the deadline a timer sleeps, so that the wall clock agrees with
# it when it wakes. A quarter of a second on a thirty-minute Clock is beneath
# notice to a Player, and it is the difference between a Timeout announcing
# itself and one waiting for the next frame somebody sends.
WAKE_GRACE = timedelta(milliseconds=250)


async def sleep(seconds: float) -> None:
    """Wait, interruptibly.

    A seam, and the only reason this is not `asyncio.sleep` inline: a
    thirty-minute Clock is untestable against real time, so the suite replaces
    this with a wait it can release by hand.
    """
    await asyncio.sleep(seconds)


class _Scheduler:
    """The Games with a timer against them, one task each.

    Keyed by Game, holding the deadline the task is sleeping towards as well as
    the task itself: re-arming is idempotent, and the deadline is how it knows
    whether it has anything to do.
    """

    def __init__(self) -> None:
        self._timers: dict[uuid.UUID, tuple[datetime, asyncio.Task[None]]] = {}

    async def arm_for(self, session: AsyncSession, game_id: uuid.UUID) -> None:
        """Watch this Game's Clock, whether or not it is already being watched.

        Idempotent, because it is called from three places that cannot know
        about each other: an Accepted Invite, a Move landing, and a Player
        reconnecting. A Game whose deadline has not changed keeps the task it
        has; one with a new deadline — which is every Move — has its task
        replaced; one with no deadline left has it cancelled.
        """
        deadline = await games.deadline_of(session, game_id)
        if deadline is None:
            self.disarm(game_id)
            return

        armed = self._timers.get(game_id)
        if armed is not None and armed[0] == deadline:
            return
        self.disarm(game_id)
        self._timers[game_id] = (deadline, asyncio.create_task(self._watch(game_id, deadline)))

    def disarm(self, game_id: uuid.UUID) -> None:
        """Stop watching this Game. A Game with no timer is left alone."""
        armed = self._timers.pop(game_id, None)
        if armed is not None:
            armed[1].cancel()

    def forget_all(self) -> None:
        """Cancel every timer, leaving no Game watched.

        Returns without waiting, so a timer part-way through a query is still
        unwinding when this comes back — `drain` is the one to await when that
        matters. The map is process-global, so the test suite needs a way back
        to empty between tests; nothing in the application should call either.
        """
        for _, task in self._timers.values():
            task.cancel()
        self._timers.clear()

    async def drain(self) -> None:
        """Cancel every timer and wait for each to finish unwinding.

        A cancelled timer does not stop where it stands: if it was mid-query
        its session has a connection to give back, and anything that tears the
        database down underneath it deadlocks against the locks it still holds.
        That is a test-harness concern only — in the application the timers
        outlive nothing and die with the process — so, like `forget_all`,
        nothing here should call it.
        """
        tasks = [task for _, task in self._timers.values()]
        self._timers.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _watch(self, game_id: uuid.UUID, deadline: datetime) -> None:
        """Sleep until `deadline`, then end the Game if its Clock has run out.

        A session of its own, from the factory rather than from any connection:
        this outlives the frame that armed it, and the Player whose socket
        armed it may well be gone by the time it fires.

        A wake that finds time left sleeps again rather than retiring. The
        Clock is the verdict and a timer only a reminder, but a reminder that
        gives up on its first early wake leaves nothing watching: `sleep` is
        measured against the monotonic clock and the deadline against the wall
        clock, so over half an hour the two drift and the sleep comes back a
        few milliseconds short of the deadline it was waiting for. `WAKE_GRACE`
        makes that the exception rather than the rule, and the loop covers what
        is left of it — including a wall clock that stepped backwards, which no
        grace can cover.

        Failures are logged and swallowed. A task that raised would do so into
        nobody's hands, and the Clock is checked again on the next Move either
        way.
        """
        try:
            while True:
                await sleep(max((deadline + WAKE_GRACE - time_source.now()).total_seconds(), 0))
                async with db.session_factory() as session:
                    timed_out = await games.time_out(session, game_id)
                    if timed_out is not None:
                        await endings.announce(timed_out)
                        return
                    # Time left, so this wake was early or the deadline moved
                    # under it. Either way the Game still has one to wait for;
                    # a Game that ended some other way has none, and the timer
                    # is done.
                    ahead = await games.deadline_of(session, game_id)
                if ahead is None:
                    return
                deadline = ahead
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("clock timer for game %s failed", game_id)
        finally:
            # Only if it is still ours: a re-arm may have replaced this task
            # with a newer one while it was being torn down.
            armed = self._timers.get(game_id)
            if armed is not None and armed[1] is asyncio.current_task():
                del self._timers[game_id]


scheduler = _Scheduler()
