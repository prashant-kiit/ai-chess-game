"""Clocks on the wire, and the timer that ends a Game nobody is touching.

Seam 1, like every other test about the socket: two Players, driven as a
browser drives them. What is unusual here is that nothing waits. The
application's clock is frozen and moved by hand (`fake_time`), and the timer's
sleep is held open until the test lets it go (`release_timers`) — see
`app/services/time_source.py` for why no test is allowed to measure real time.

Expected values are worked out from the gaps the test itself created, never by
asking `app/services/clocks.py` the same question twice.
"""

import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Game, GameStatus, Move, Termination
from app.services import clocks, games
from app.ws.clocks import scheduler
from tests.conftest import (
    FakeTime,
    GameFactory,
    RegisterUser,
    WsConnect,
    active_game,
    online,
    pair_up,
    started,
)

FULL_MS = 30 * 60 * 1000


def clock_of(payload: dict[str, Any]) -> tuple[int, int]:
    """Both Clocks out of a `game:state` or `game:move` payload."""
    return payload["white_ms"], payload["black_ms"]


async def test_a_game_starts_with_thirty_minutes_on_each_clock(
    register_user: RegisterUser, ws_connect: WsConnect, fake_time: FakeTime
) -> None:
    """A Game begins with the whole setting on both Clocks — ADR-0008."""
    async with started(register_user, ws_connect) as players:
        state = await active_game(players.white)

        assert state is not None
        assert clock_of(state) == (FULL_MS, FULL_MS)
        assert clocks.full_ms() == FULL_MS


async def test_white_is_charged_from_the_moment_the_game_exists(
    register_user: RegisterUser, ws_connect: WsConnect, fake_time: FakeTime
) -> None:
    """White's Clock starts with the Game, not with their first Move."""
    async with started(register_user, ws_connect) as players:
        fake_time.advance(seconds=20)

        state = await active_game(players.black)

        assert state is not None
        assert clock_of(state) == (FULL_MS - 20_000, FULL_MS)


async def test_a_move_charges_the_mover_and_nobody_else(
    register_user: RegisterUser, ws_connect: WsConnect, fake_time: FakeTime
) -> None:
    """Twenty seconds of White's and five of Black's, counted separately."""
    async with started(register_user, ws_connect) as players:
        fake_time.advance(seconds=20)
        first = await players.play(1, "e2e4")
        fake_time.advance(seconds=5)
        second = await players.play(2, "e7e5")

        assert clock_of(first) == (FULL_MS - 20_000, FULL_MS)
        assert clock_of(second) == (FULL_MS - 20_000, FULL_MS - 5_000)


async def test_a_timer_ends_a_game_nobody_is_touching(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    release_timers: Callable[[], None],
    unshared_sessions: Any,
) -> None:
    """The whole point of the scheduler: a Timeout with no frame to trigger it.

    Neither Player sends anything. White's Clock empties while they sit there
    and both are told the Game is over.
    """
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)

        fake_time.advance(minutes=31)
        release_timers()

        for player in (players.white, players.black):
            ended = await player.expect("game:ended")
            assert ended["ref"] is None
            assert ended["data"]["termination"] == "timeout"
            assert ended["data"]["result"] == "black_won"


async def test_a_timer_that_fires_with_time_left_ends_nothing(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    release_timers: Callable[[], None],
    unshared_sessions: Any,
) -> None:
    """A timer is a reminder, not a verdict: the Clock decides — ADR-0009.

    Woken early — a restart, a rescheduled deadline — it finds time left and
    says nothing at all.
    """
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)

        fake_time.advance(minutes=5)
        release_timers()

        for player in (players.white, players.black):
            await player.expect_silence()
        assert await active_game(players.white) is not None


async def test_a_timer_woken_a_hair_early_waits_out_the_rest_of_the_clock(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    release_timers: Callable[[], None],
    unshared_sessions: Any,
) -> None:
    """A timer that wakes short of the deadline sleeps again — it does not give up.

    Where a real timer lands: `asyncio.sleep` is measured against the monotonic
    clock and the deadline against the wall clock, and over half an hour the two
    drift, so the sleep comes back a few milliseconds early. Finding time left,
    the timer must go back to sleep; a timer that retired there would leave a
    Game whose Clock has emptied with nothing watching it, and the Timeout would
    surface only on the next frame somebody sent.
    """
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)

        fake_time.advance(minutes=30, milliseconds=-5)
        release_timers()
        for player in (players.white, players.black):
            await player.expect_silence()

        fake_time.advance(milliseconds=5)
        release_timers()

        for player in (players.white, players.black):
            ended = await player.expect("game:ended")
            assert ended["data"]["termination"] == "timeout"
            assert ended["data"]["result"] == "black_won"


async def test_a_timer_that_fires_after_the_game_already_ended_says_nothing_twice(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    release_timers: Callable[[], None],
    unshared_sessions: Any,
) -> None:
    """The timer and the check ahead of the next Move race for one ending.

    The Move's own check gets there first here, so the Game is announced once
    and the timer finds nothing left to do.
    """
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)

        fake_time.advance(minutes=31)
        await players.white.send("game:move", ref="r1", game_id=players.game_id, ply=1, uci="e2e4")
        await players.white.expect_error("timed_out", ref="r1")
        await players.both_told_it_ended(players.white, ref="r1")

        release_timers()

        for player in (players.white, players.black):
            await player.expect_silence()


async def test_reconnecting_arms_a_timer_for_a_game_that_had_none(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    release_timers: Callable[[], None],
    unshared_sessions: Any,
) -> None:
    """A restart loses every timer, so `game:state` re-arms — `spec.md#who-notices`."""
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)
        # As a restart would: the tasks live in this process and nothing else.
        scheduler.forget_all()

        async with ws_connect(players.white.user.token):
            fake_time.advance(minutes=31)
            release_timers()

            ended = await players.black.expect("game:ended")
            assert ended["data"]["termination"] == "timeout"


async def test_the_cached_clocks_agree_with_the_move_log(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    fake_time: FakeTime,
    db_session: AsyncSession,
) -> None:
    """The columns on `games` are a cache; the log is the truth — ADR-0003.

    The one test here that reads a table rather than the protocol, and it has to:
    comparing a cache against the thing it caches is a question the socket
    cannot be asked, because both of its answers come from the cache. So the
    log is replayed from `moves` and the two are required to agree.
    """
    async with started(register_user, ws_connect) as players:
        for ply, (uci, gap) in enumerate([("e2e4", 11), ("e7e5", 7), ("g1f3", 23)], start=1):
            fake_time.advance(seconds=gap)
            await players.play(ply, uci)
        game_id = players.game_id

    game = await db_session.get(Game, uuid.UUID(game_id))
    assert game is not None
    stamps = list(
        await db_session.scalars(
            select(Move.created_at).where(Move.game_id == game.id).order_by(Move.ply)
        )
    )

    replayed = clocks.replay(game.created_at, stamps)
    assert replayed == clocks.Clocks(
        white_ms=game.white_ms_remaining, black_ms=game.black_ms_remaining
    )
    # And the replay is the arithmetic the test set up, not merely self-consistent:
    # White paid 11s and 23s, Black 7s.
    assert replayed.white_ms == FULL_MS - 34_000
    assert replayed.black_ms == FULL_MS - 7_000


async def test_ending_a_game_on_time_twice_leaves_one_ending(
    game_factory: GameFactory, fake_time: FakeTime, db_session: AsyncSession
) -> None:
    """`time_out` reports the ending it made, and nothing on a second call.

    Called directly rather than through a socket: this is the property the
    scheduler leans on to stay out of the way of the check that runs ahead of
    every Move, and it is about the service, not the protocol.
    """
    game = await game_factory()
    fake_time.advance(minutes=31)

    first = await games.time_out(db_session, game.id)
    second = await games.time_out(db_session, game.id)

    assert first is not None
    assert first.status is GameStatus.FINISHED
    assert first.termination is Termination.TIMEOUT
    assert second is None, "the second caller has nothing to announce"


async def test_refreshing_after_a_clock_ran_out_answers_that_there_is_no_game(
    register_user: RegisterUser, ws_connect: WsConnect, fake_time: FakeTime
) -> None:
    """`GET /api/games/active` carries the Clock gate too.

    A Player who only refreshes reaches no handler that checks a Clock and arms
    no timer of their own. Without the gate on this endpoint they would be
    handed a Game that is In Progress with a Clock reading zero — a board they
    can neither move on nor be told the end of. Nothing is released here: the
    endpoint ends the Game itself, in the request, and tells both Players.
    """
    async with online(register_user, ws_connect) as (one, two):
        players = await pair_up(one, two)

        fake_time.advance(minutes=31)

        assert await active_game(players.white) is None

        for player in (players.white, players.black):
            ended = await player.expect("game:ended")
            assert ended["ref"] is None
            assert ended["data"]["termination"] == "timeout"
            assert ended["data"]["result"] == "black_won"
