"""Moves at the app boundary — seam 1, `spec.md#seams`.

Two socket clients, driven exactly as a browser drives them: register, log in,
invite, accept, and then send `game:move` frames and assert on what comes back.
Nothing here calls into `app/services/` and nothing asserts by querying a
table — `GET /api/games/active` is the protocol's own answer to "what does the
server think the Position is", so that is what the assertions read.

The draw-rule matrix is not here. It is seam 2's job
(`tests/test_chess_rules.py`), and routing twenty Positions through a socket
would test the transport twenty times over and the rules once. One terminal
Position is played end to end, to prove the two halves are wired together.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import pytest
from httpx import AsyncClient

from app.models import INITIAL_FEN
from tests.conftest import OnlineUser, RegisterUser, WsConnect, online

# Fool's mate: the shortest Game there is. White opens the diagonal to h4 and
# Black's queen arrives on it. Four Plies, played as (uci, san) pairs.
FOOLS_MATE = [("f2f3", "f3"), ("e7e5", "e5"), ("g2g4", "g4"), ("d8h4", "Qh4#")]


@dataclass
class Players:
    """Two Players in a Game, each on their own socket, Colours known.

    The Colour is a coin flip (ADR-0006), so it is read back from the server
    rather than assumed — and read from `GET /api/games/active`, which is this
    ticket's own answer to the question.
    """

    white: OnlineUser
    black: OnlineUser
    game_id: str

    def mover(self, ply: int) -> tuple[OnlineUser, OnlineUser]:
        """Whose Turn Ply `ply` is, and whose it is not. White has the odd ones."""
        return (self.white, self.black) if ply % 2 else (self.black, self.white)

    async def play(self, ply: int, uci: str, ref: str | None = None) -> dict[str, Any]:
        """Send Ply `ply` from the Player whose Turn it is, and read both copies.

        Returns the `game:move` payload, having asserted that both Players were
        sent the same one — fan-out to *both* sides is the whole point of the
        frame, so no test gets to forget to check it.
        """
        mover, waiting = self.mover(ply)
        await mover.send("game:move", ref=ref, game_id=self.game_id, ply=ply, uci=uci)
        acked = await mover.expect("game:move")
        pushed = await waiting.expect("game:move")
        assert acked["ref"] == ref
        assert pushed["ref"] is None
        assert acked["data"] == pushed["data"]
        payload: dict[str, Any] = acked["data"]
        return payload

    async def both_told_it_ended(
        self, ended_by: OnlineUser, ref: str | None = None
    ) -> dict[str, Any]:
        """The `game:ended` each Player is sent, asserted to be the same one."""
        acked = await ended_by.expect("game:ended")
        other = self.white if ended_by is self.black else self.black
        pushed = await other.expect("game:ended")
        assert acked["ref"] == ref
        assert pushed["ref"] is None
        assert acked["data"] == pushed["data"]
        payload: dict[str, Any] = acked["data"]
        return payload


async def active_game(player: OnlineUser) -> dict[str, Any] | None:
    """`GET /api/games/active` for this Player — the server's own account."""
    response = await player.user.client.get("/api/games/active")
    assert response.status_code == 200, response.text
    state: dict[str, Any] | None = response.json()
    return state


async def untouched(players: Players, ply: int = 0, fen: str = INITIAL_FEN) -> None:
    """The log is where it was, as both Players are told it is.

    A refused Move must leave nothing behind, and "nothing behind" is checked
    against the protocol's own account of the Game rather than against `moves`.
    Asked of both Players, because one Player's view of a Game that moved on
    without them is exactly the bug this guards.
    """
    for player in (players.white, players.black):
        state = await active_game(player)
        assert state is not None
        assert (state["ply"], state["fen"]) == (ply, fen)


async def pair_up(inviter: OnlineUser, invitee: OnlineUser) -> Players:
    """These two Users through invite and accept, into a Game at the opening.

    The real flow rather than a `games` row inserted behind the app's back: a
    Game that was never Invited into being is not a Game any client can reach.
    """
    await inviter.send("invite:send", invitee_id=str(invitee.user.id))
    invite = await inviter.expect("invite:sent")
    await invitee.expect("invite:received")
    await invitee.send("invite:accept", invite_id=invite["data"]["id"])
    await invitee.expect("invite:resolved")
    await inviter.expect("invite:resolved")

    state = await active_game(inviter)
    assert state is not None, "accepting an Invite starts a Game — ADR-0006"
    white, black = (inviter, invitee) if state["colour"] == "white" else (invitee, inviter)
    return Players(white=white, black=black, game_id=state["game_id"])


@asynccontextmanager
async def started(register_user: RegisterUser, ws_connect: WsConnect) -> AsyncIterator[Players]:
    """Two fresh Users, Online and in a Game together."""
    async with online(register_user, ws_connect) as (one, two):
        yield await pair_up(one, two)


async def test_a_legal_move_appends_one_ply_and_reaches_both_players(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with started(register_user, ws_connect) as players:
        # `play` asserts the fan-out itself: the mover's copy carries their
        # `ref`, the Opponent's is an unsolicited push, and the `data` is one
        # and the same.
        played = await players.play(1, "e2e4", ref="r1")

        assert played == {
            "game_id": players.game_id,
            "ply": 1,
            "uci": "e2e4",
            "san": "e4",
            "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        }
        # And the server's own account of the Game agrees with what it sent.
        assert played["fen"] != INITIAL_FEN
        await untouched(players, ply=1, fen=played["fen"])


async def test_moving_out_of_turn_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """A Player cannot move on their Opponent's Turn — ADR-0002.

    Black's Ply 1 is the next Ply the Game wants, so this gets past the Ply
    check and is caught by the Position, which is the point: the Turn lives in
    the FEN, not in the count.
    """
    async with started(register_user, ws_connect) as players:
        await players.black.send("game:move", ref="r1", game_id=players.game_id, ply=1, uci="e7e5")

        refusal = await players.black.expect_error("not_your_turn", ref="r1")

        assert refusal["data"]["fen"] == INITIAL_FEN
        await untouched(players)


async def test_an_illegal_move_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with started(register_user, ws_connect) as players:
        await players.white.send("game:move", ref="r1", game_id=players.game_id, ply=1, uci="e2e5")

        refusal = await players.white.expect_error("illegal_move", ref="r1")

        assert refusal["data"]["fen"] == INITIAL_FEN
        await untouched(players)


async def test_a_ply_that_is_not_the_next_one_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """The optimistic concurrency token from ADR-0003, in both directions."""
    async with started(register_user, ws_connect) as players:
        await players.white.send("game:move", ref="r1", game_id=players.game_id, ply=2, uci="e2e4")
        refusal = await players.white.expect_error("stale_ply", ref="r1")
        assert refusal["data"]["fen"] == INITIAL_FEN

        await players.white.send("game:move", ref="r2", game_id=players.game_id, ply=0, uci="e2e4")
        await players.white.expect_error("stale_ply", ref="r2")

        await untouched(players)


async def test_replaying_a_ply_that_already_landed_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """A retried submission is a conflict, never a second Move.

    The refusal carries the Position *including* the Move that did land, which
    is what lets a client that never saw its own ack catch up.

    This is caught by the Ply comparison in `games.move`, which is the fast
    path and not the guarantee. `uq_moves_game_id_ply` is the guarantee, and no
    test here reaches it: a collision needs two Moves for the same Colour in
    flight at once, and the protocol gives one Colour one socket whose frames
    are served in order. See the note on that `except` for what it is for.
    """
    async with started(register_user, ws_connect) as players:
        await players.white.send("game:move", game_id=players.game_id, ply=1, uci="e2e4")
        played = (await players.white.expect("game:move"))["data"]
        await players.black.expect("game:move")

        await players.white.send("game:move", ref="r2", game_id=players.game_id, ply=1, uci="e2e4")

        refusal = await players.white.expect_error("stale_ply", ref="r2")
        assert refusal["data"]["fen"] == played["fen"]
        # One Ply in the log, not two.
        await untouched(players, ply=1, fen=played["fen"])
        # And the Opponent was not told twice.
        await players.black.expect_silence()


async def test_a_move_in_a_game_you_are_not_playing_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """A Game you are not in is reported as missing, not as forbidden.

    Same reasoning as an Invite addressed to somebody else: it is not a Game
    this User has any business knowing exists, so there is no FEN either.
    """
    async with started(register_user, ws_connect) as players:
        async with online(register_user, ws_connect, count=1) as (stranger,):
            await stranger.send("game:move", ref="r1", game_id=players.game_id, ply=1, uci="e2e4")

            refusal = await stranger.expect_error("game_not_found", ref="r1")

        assert refusal["data"]["fen"] is None
        await untouched(players)
        for player in (players.white, players.black):
            await player.expect_silence()


async def test_a_game_played_to_checkmate_ends_itself(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """One terminal Position end to end. The matrix is seam 2's job.

    Fool's mate, played Ply by Ply over two sockets: `game:move` for the Move
    that delivered the mate *and then* `game:ended`, in that order, because the
    client needs the final Position before the board freezes.
    """
    async with started(register_user, ws_connect) as players:
        for ply, (uci, san) in enumerate(FOOLS_MATE, start=1):
            played = await players.play(ply, uci, ref=f"r{ply}")
            assert (played["ply"], played["san"]) == (ply, san)

        ended = await players.both_told_it_ended(players.black, ref=f"r{len(FOOLS_MATE)}")

        assert ended == {
            "game_id": players.game_id,
            "result": "black_won",
            "termination": "checkmate",
            "fen": played["fen"],
        }
        # Finished, so neither Player has a Game in progress any more.
        for player in (players.white, players.black):
            assert await active_game(player) is None


async def test_resigning_hands_the_game_to_the_opponent(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """The only way a Player leaves a Game early — GLOSSARY.md, *Resignation*."""
    async with started(register_user, ws_connect) as players:
        played = await players.play(1, "e2e4")

        await players.white.send("game:resign", ref="r2", game_id=players.game_id)

        ended = await players.both_told_it_ended(players.white, ref="r2")

        assert ended == {
            "game_id": players.game_id,
            "result": "black_won",
            "termination": "resignation",
            # No Move is appended: a Resignation is not a Move, and the
            # Position conceded in is the one the log already ends at.
            "fen": played["fen"],
        }
        for player in (players.white, players.black):
            assert await active_game(player) is None


async def test_a_move_on_a_finished_game_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """The board freezes — GLOSSARY.md, *Finished*."""
    async with started(register_user, ws_connect) as players:
        await players.white.send("game:resign", game_id=players.game_id)
        ended = await players.both_told_it_ended(players.white)

        await players.black.send("game:move", ref="r2", game_id=players.game_id, ply=1, uci="e7e5")

        refusal = await players.black.expect_error("game_finished", ref="r2")
        assert refusal["data"]["fen"] == ended["fen"]
        await players.white.expect_silence()


async def test_resigning_twice_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with started(register_user, ws_connect) as players:
        await players.white.send("game:resign", game_id=players.game_id)
        await players.both_told_it_ended(players.white)

        await players.white.send("game:resign", ref="r2", game_id=players.game_id)

        await players.white.expect_error("game_finished", ref="r2")
        # The Game ended once, so the Opponent is told once.
        await players.black.expect_silence()


async def test_resigning_a_game_you_are_not_playing_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with started(register_user, ws_connect) as players:
        async with online(register_user, ws_connect, count=1) as (stranger,):
            await stranger.send("game:resign", ref="r1", game_id=players.game_id)

            await stranger.expect_error("game_not_found", ref="r1")

        await untouched(players)
        for player in (players.white, players.black):
            await player.expect_silence()


async def test_reconnecting_mid_game_resyncs_the_board(
    register_user: RegisterUser, ws_connect: WsConnect, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A disconnect is not a loss — ADR-0007.

    The Game waits, the Opponent gets a banner, and the Player who dropped is
    handed the Position back on their next socket without having asked for it.
    The coin flip is pinned so the Player who leaves is the one who has moved.
    """
    monkeypatch.setattr("app.services.invites.random.choice", lambda _: True)

    async with online(register_user, ws_connect, count=1) as (black,):
        white_user = await register_user()
        async with ws_connect(white_user.token) as socket:
            players = await pair_up(OnlineUser(white_user, socket), black)
            assert players.white.user.id == white_user.id, "the pinned flip made the Inviter white"
            played = await players.play(1, "e2e4")
        # White's socket has closed, so White is no longer Online.

        gone = await black.expect("opponent:offline")
        assert gone["data"] == {"id": str(white_user.id), "username": white_user.username}
        # The Game is untouched by it: still in progress, still White's log.
        waiting = await active_game(black)
        assert waiting is not None
        assert waiting["status"] == "in_progress"
        assert waiting["opponent_online"] is False

        async with ws_connect(white_user.token) as socket:
            resumed = await OnlineUser(white_user, socket).expect("game:state")
            back = await black.expect("opponent:online")

    assert back["data"] == {"id": str(white_user.id), "username": white_user.username}
    assert resumed["ref"] is None, "nobody asked for it; the server pushed it"
    assert resumed["data"] == {
        "game_id": players.game_id,
        "fen": played["fen"],
        "ply": 1,
        "colour": "white",
        "status": "in_progress",
        "result": None,
        "termination": None,
        "opponent": {"id": str(black.user.id), "username": black.user.username},
        "opponent_online": True,
    }


async def test_a_user_with_no_game_is_told_so(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """`null`, not a 404: "am I playing?" has two ordinary answers.

    And no `game:state` is pushed to a socket whose User is not in a Game —
    there is no board to send.
    """
    async with online(register_user, ws_connect, count=1) as (alone,):
        assert await active_game(alone) is None

        await alone.send("ping", ref="r1")
        assert (await alone.expect("pong"))["ref"] == "r1"


async def test_the_active_game_needs_authentication(client: AsyncClient) -> None:
    response = await client.get("/api/games/active")

    assert response.status_code == 401
