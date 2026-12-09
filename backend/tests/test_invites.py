"""The Invite state machine at the app boundary — `spec.md#seams`.

Every test here drives two (or three) authenticated sockets and asserts on the
frames they receive, because those frames are what the UI in issue 08 is built
on. Nothing calls into `app/services/invites.py` directly and nothing asserts by
querying `invites` or `games` — if a Game was created, the protocol says so.
"""

import uuid
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from typing import Any

import pytest
from httpx import AsyncClient
from httpx_ws import AsyncWebSocketSession
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import INITIAL_FEN, Game, GameStatus
from tests.conftest import AuthedUser, RegisterUser, WsConnect

# Long enough that a slow machine does not fail, short enough that a frame that
# is never coming fails the test instead of hanging the run.
RECEIVE_TIMEOUT = 2.0

# Nothing arriving is a positive assertion in several tests below, and it costs
# this long every time, so it is kept short.
SILENCE_TIMEOUT = 0.2


@dataclass
class Side:
    """One User and the socket they are Online on."""

    user: AuthedUser
    ws: AsyncWebSocketSession

    async def send(self, type_: str, ref: str | None = None, **data: Any) -> None:
        await self.ws.send_json({"type": type_, "data": data, "ref": ref})

    async def next_frame(self) -> dict[str, Any]:
        """The next frame that is not about presence.

        `presence:list` trails every connection and `presence:joined` /
        `presence:left` land whenever another test User comes or goes. None of
        that is what these tests are about, and issue 05 already covers it.
        """
        while True:
            frame: dict[str, Any] = await self.ws.receive_json(timeout=RECEIVE_TIMEOUT)
            if not frame["type"].startswith("presence:"):
                return frame

    async def expect(self, type_: str) -> dict[str, Any]:
        """The next non-presence frame, which must be a `type_`."""
        frame = await self.next_frame()
        assert frame["type"] == type_, f"expected {type_}, got {frame}"
        return frame

    async def expect_error(self, code: str, ref: str | None = None) -> dict[str, Any]:
        frame = await self.expect("error")
        assert frame["data"]["code"] == code, f"expected {code}, got {frame}"
        if ref is not None:
            assert frame["ref"] == ref
        return frame

    async def expect_silence(self) -> None:
        """No `invite:*` frame is coming for this User.

        Presence is skipped here as everywhere else: another test User
        arriving or leaving is not what any of these tests is about.
        """
        while True:
            try:
                frame = await self.ws.receive_json(timeout=SILENCE_TIMEOUT)
            except TimeoutError:
                return
            assert frame["type"].startswith("presence:"), f"expected no frame, got {frame}"


@asynccontextmanager
async def online(
    register_user: RegisterUser, ws_connect: WsConnect, count: int = 2
) -> AsyncIterator[list[Side]]:
    """`count` fresh Users, each registered and Online on a socket of their own.

    A helper rather than a fixture: `ws_connect` opens anyio cancel scopes, and
    pytest-asyncio tears an async fixture down in a different task than it set
    it up in, which those scopes refuse. Entered from the test body, they
    close in the task that opened them.
    """
    async with AsyncExitStack() as sockets:
        sides = []
        for _ in range(count):
            user = await register_user()
            sides.append(Side(user, await sockets.enter_async_context(ws_connect(user.token))))
        yield sides


async def invite(inviter: Side, invitee: Side) -> str:
    """Send an Invite, consume both sides' frames, and return its id."""
    await inviter.send("invite:send", invitee_id=str(invitee.user.id))
    sent = await inviter.expect("invite:sent")
    received = await invitee.expect("invite:received")
    assert received["data"] == sent["data"]
    invite_id: str = sent["data"]["id"]
    return invite_id


async def cancellations(side: Side, count: int) -> set[str]:
    """The ids of the next `count` Invites this User is told were cancelled."""
    ids = set()
    for _ in range(count):
        frame = await side.expect("invite:cancelled")
        assert frame["data"]["status"] == "cancelled"
        # Cancelled, so there is no Game — ADR-0006.
        assert frame["data"]["game_id"] is None
        ids.add(frame["data"]["id"])
    return ids


async def collect(side: Side) -> list[dict[str, Any]]:
    """Every frame still coming to this User, for tests with no fixed order.

    Patient about the first frame — it may be waiting on a row lock — and
    quick about deciding there are no more.
    """
    frames = []
    timeout = RECEIVE_TIMEOUT
    while True:
        try:
            frames.append(await side.ws.receive_json(timeout=timeout))
        except TimeoutError:
            return [frame for frame in frames if not frame["type"].startswith("presence:")]
        timeout = SILENCE_TIMEOUT


async def test_an_invite_reaches_the_invitee_and_is_acknowledged_to_the_inviter(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        await alice.send("invite:send", ref="r1", invitee_id=str(bob.user.id))

        sent = await alice.expect("invite:sent")
        received = await bob.expect("invite:received")

    # The Inviter learns the id, which is what they will later cancel.
    assert sent["ref"] == "r1"
    assert sent["data"]["invitee"] == {"id": str(bob.user.id), "username": bob.user.username}
    # Both sides are told about the same Invite, in the same shape.
    assert received["data"] == sent["data"]
    assert received["data"]["inviter"] == {
        "id": str(alice.user.id),
        "username": alice.user.username,
    }


async def test_inviting_yourself_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """A Game has two Players — GLOSSARY.md, *Game*."""
    async with online(register_user, ws_connect, count=1) as (alice,):
        await alice.send("invite:send", ref="r1", invitee_id=str(alice.user.id))

        await alice.expect_error("self_invite", ref="r1")


async def test_inviting_a_user_who_is_not_online_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """ADR-0006: an Invitee must be Online, so unread delivery never arises."""
    absent = await register_user()

    async with online(register_user, ws_connect, count=1) as (alice,):
        await alice.send("invite:send", ref="r1", invitee_id=str(absent.id))

        await alice.expect_error("invitee_offline", ref="r1")


async def test_inviting_a_user_who_does_not_exist_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """Same refusal as an offline User: a User who is not there is not Online."""
    async with online(register_user, ws_connect, count=1) as (alice,):
        await alice.send("invite:send", ref="r1", invitee_id=str(uuid.uuid4()))

        await alice.expect_error("invitee_offline", ref="r1")


async def test_a_second_invite_to_the_same_invitee_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        await alice.send("invite:send", ref="r1", invitee_id=str(bob.user.id))
        await alice.expect("invite:sent")
        await bob.expect("invite:received")

        await alice.send("invite:send", ref="r2", invitee_id=str(bob.user.id))

        await alice.expect_error("duplicate_invite", ref="r2")
        # One Invite, so the bell must not be told about two.
        await bob.expect_silence()


async def games_of(db_session: AsyncSession, *users: AuthedUser) -> list[Game]:
    """Every Game these Users are Players in.

    The one place these tests read a table, and deliberately so — the named
    helper the spec's seam-1 note allows. "Accept creates exactly one Game,
    with a Colour assigned to each Player" has no expression in the protocol
    this issue ships: `game:state` and `GET /api/games/active` arrive with issue
    09, and the coin flip must not go unasserted until then. Every other claim
    below is made against frames.
    """
    ids = [user.id for user in users]
    games = await db_session.scalars(
        select(Game).where(
            or_(Game.white_player_id.in_(ids), Game.black_player_id.in_(ids)),
        )
    )
    return list(games)


async def test_accepting_creates_one_game_and_tells_both_players(
    register_user: RegisterUser, ws_connect: WsConnect, db_session: AsyncSession
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        await alice.send("invite:send", invitee_id=str(bob.user.id))
        invite = (await alice.expect("invite:sent"))["data"]
        await bob.expect("invite:received")

        await bob.send("invite:accept", ref="r2", invite_id=invite["id"])

        accepted = await bob.expect("invite:resolved")
        told = await alice.expect("invite:resolved")

    # The Invitee's copy is the ack for their frame; the Inviter's is a push.
    assert accepted["ref"] == "r2"
    assert told["ref"] is None
    assert accepted["data"] == told["data"]
    assert accepted["data"]["status"] == "accepted"
    assert accepted["data"]["id"] == invite["id"]

    # One Game, and it is the one both sides were pointed at.
    games = await games_of(db_session, alice.user, bob.user)
    assert len(games) == 1
    assert str(games[0].id) == accepted["data"]["game_id"]
    assert games[0].status is GameStatus.IN_PROGRESS
    assert games[0].fen == INITIAL_FEN
    # A Colour each, and never the same User twice.
    assert {games[0].white_player_id, games[0].black_player_id} == {alice.user.id, bob.user.id}


@pytest.mark.parametrize("inviter_is_white", [True, False])
async def test_colour_is_decided_by_a_coin_flip(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    inviter_is_white: bool,
) -> None:
    """Neither User chooses their Colour — GLOSSARY.md, *Colour*.

    The flip is pinned rather than sampled, so both outcomes are covered once
    instead of probably.
    """
    monkeypatch.setattr("app.services.invites.random.choice", lambda _: inviter_is_white)

    async with online(register_user, ws_connect) as (alice, bob):
        invite_id = await invite(alice, bob)
        await bob.send("invite:accept", invite_id=invite_id)
        await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

    game = (await games_of(db_session, alice.user, bob.user))[0]
    assert (game.white_player_id == alice.user.id) is inviter_is_white
    assert (game.black_player_id == alice.user.id) is not inviter_is_white


async def test_only_the_invitee_may_accept(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        invite_id = await invite(alice, bob)

        await alice.send("invite:accept", ref="r2", invite_id=invite_id)
        await alice.expect_error("invite_not_found", ref="r2")

        await carol.send("invite:accept", ref="r3", invite_id=invite_id)
        await carol.expect_error("invite_not_found", ref="r3")

        # Neither refusal consumed the Invite: the Invitee can still accept it.
        await bob.send("invite:accept", ref="r4", invite_id=invite_id)
        accepted = await bob.expect("invite:resolved")

    assert accepted["ref"] == "r4"
    assert accepted["data"]["status"] == "accepted"


async def test_accepting_twice_is_a_conflict_and_leaves_one_game(
    register_user: RegisterUser, ws_connect: WsConnect, db_session: AsyncSession
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        invite_id = await invite(alice, bob)

        await bob.send("invite:accept", ref="r2", invite_id=invite_id)
        accepted = await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

        await bob.send("invite:accept", ref="r3", invite_id=invite_id)

        await bob.expect_error("invite_not_pending", ref="r3")
        # The Inviter hears nothing the second time: nothing happened.
        await alice.expect_silence()

    games = await games_of(db_session, alice.user, bob.user)
    assert len(games) == 1
    assert str(games[0].id) == accepted["data"]["game_id"]


async def test_inviting_while_either_user_is_in_a_game_is_refused(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """One Game in progress per User, checked in both directions."""
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        invite_id = await invite(alice, bob)
        await bob.send("invite:accept", invite_id=invite_id)
        await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

        await alice.send("invite:send", ref="r3", invitee_id=str(carol.user.id))
        await alice.expect_error("game_in_progress", ref="r3")

        await carol.send("invite:send", ref="r4", invitee_id=str(bob.user.id))
        await carol.expect_error("game_in_progress", ref="r4")


async def test_accepting_supersedes_every_other_pending_invite(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """All four combinations: either User as Inviter, either as Invitee."""
    async with online(register_user, ws_connect, count=4) as (alice, bob, carol, dave):
        accepted = await invite(alice, bob)
        to_alice = await invite(carol, alice)
        from_alice = await invite(alice, dave)
        to_bob = await invite(dave, bob)
        from_bob = await invite(bob, carol)
        # Involves neither of the two, so it must survive.
        await invite(carol, dave)

        await bob.send("invite:accept", invite_id=accepted)
        await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

        # Each User hears about every superseded Invite they are a party to,
        # including the two Users who accepted: an Invite they were holding in
        # their own bell has to be seen to go.
        assert await cancellations(alice, 2) == {to_alice, from_alice}
        assert await cancellations(bob, 2) == {to_bob, from_bob}
        assert await cancellations(carol, 2) == {to_alice, from_bob}
        assert await cancellations(dave, 2) == {from_alice, to_bob}
        for side in (alice, bob, carol, dave):
            await side.expect_silence()

        # Still live, which is why a second one is a duplicate.
        await carol.send("invite:send", ref="r9", invitee_id=str(dave.user.id))
        await carol.expect_error("duplicate_invite", ref="r9")


async def test_simultaneous_mutual_accepts_produce_one_game(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    unshared_sessions: async_sessionmaker[AsyncSession],
) -> None:
    """Both Users accepting each other at the same instant. One Game, not two.

    The one-Game-per-User rule has no database constraint behind it, so this is
    the test that the accepting transaction actually serialises — and the one
    test here that needs a real connection per socket to do it, hence
    `unshared_sessions`.
    """
    async with online(register_user, ws_connect) as (alice, bob):
        alice_to_bob = await invite(alice, bob)
        bob_to_alice = await invite(bob, alice)

        # Both frames in flight before either reply is read.
        await alice.send("invite:accept", ref="a", invite_id=bob_to_alice)
        await bob.send("invite:accept", ref="b", invite_id=alice_to_bob)

        frames = await collect(alice) + await collect(bob)

    # Whichever accept arrived second is a conflict, and only one of them is.
    conflicts = [frame for frame in frames if frame["type"] == "error"]
    assert [frame["data"]["code"] for frame in conflicts] == ["invite_not_pending"]

    resolved = [frame for frame in frames if frame["type"] == "invite:resolved"]
    assert len(resolved) == 2, "both Players are told about the Game"
    assert len({frame["data"]["game_id"] for frame in resolved}) == 1

    async with unshared_sessions() as session:
        games = await games_of(session, alice.user, bob.user)
    assert len(games) == 1
    assert str(games[0].id) == resolved[0]["data"]["game_id"]


async def test_an_invite_answered_while_it_is_being_superseded_ends_once(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    unshared_sessions: async_sessionmaker[AsyncSession],
) -> None:
    """Supersession is a transition, so Pending is its only legal start.

    The accepting transaction locks the two Users accepting and nobody else, so
    a third party's Invite can be answered at the very instant it is being
    superseded. Whoever writes second has to lose rather than overwrite, or
    Carol is told her Invite was rejected *and* that it was cancelled.

    Drop the `status == pending` clause from `_supersede` and this fails.
    """
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        alice_to_bob = await invite(alice, bob)
        carol_to_alice = await invite(carol, alice)

        # Both frames in flight before either reply is read. Alice answering
        # Carol is exactly what Bob's accept is about to supersede, and the
        # accept goes first because its transaction is the longer one — the
        # reject then lands inside it rather than ahead of it.
        await bob.send("invite:accept", ref="r1", invite_id=alice_to_bob)
        await alice.send("invite:reject", ref="r2", invite_id=carol_to_alice)

        told = await collect(carol)

    assert len(told) == 1, f"Carol's Invite ended once, so she is told once: {told}"
    assert told[0]["data"]["id"] == carol_to_alice
    # Either answer is legitimate; which one wins is the interleaving's business.
    assert told[0]["data"]["status"] in {"rejected", "cancelled"}


async def test_rejecting_creates_no_game_and_leaves_nothing_behind(
    register_user: RegisterUser, ws_connect: WsConnect, db_session: AsyncSession
) -> None:
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        invite_id = await invite(alice, bob)

        await bob.send("invite:reject", ref="r2", invite_id=invite_id)

        rejected = await bob.expect("invite:resolved")
        told = await alice.expect("invite:resolved")
        # Nothing left behind: neither User is in a Game, so either can be
        # invited again, and the pair can invite each other again.
        await invite(carol, alice)
        await invite(carol, bob)
        await invite(alice, bob)

    assert rejected["ref"] == "r2"
    assert rejected["data"] == told["data"]
    assert told["ref"] is None
    assert told["data"]["status"] == "rejected"
    assert told["data"]["game_id"] is None
    assert await games_of(db_session, alice.user, bob.user) == []


async def test_only_the_invitee_may_reject(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        invite_id = await invite(alice, bob)

        await alice.send("invite:reject", ref="r2", invite_id=invite_id)
        await alice.expect_error("invite_not_found", ref="r2")

        await carol.send("invite:reject", ref="r3", invite_id=invite_id)
        await carol.expect_error("invite_not_found", ref="r3")

        await bob.expect_silence()


async def test_rejecting_an_answered_invite_is_a_conflict(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        invite_id = await invite(alice, bob)
        await bob.send("invite:reject", invite_id=invite_id)
        await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

        await bob.send("invite:reject", ref="r3", invite_id=invite_id)

        await bob.expect_error("invite_not_pending", ref="r3")
        await alice.expect_silence()


async def test_cancelling_ends_the_invite(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect) as (alice, bob):
        invite_id = await invite(alice, bob)

        await alice.send("invite:cancel", ref="r2", invite_id=invite_id)

        acked = await alice.expect("invite:cancelled")
        told = await bob.expect("invite:cancelled")
        # Gone, so the Invitee can no longer act on it.
        await bob.send("invite:accept", ref="r3", invite_id=invite_id)
        await bob.expect_error("invite_not_pending", ref="r3")
        # And the Inviter is free to try again.
        await invite(alice, bob)

    assert acked["ref"] == "r2"
    assert acked["data"] == told["data"]
    assert told["ref"] is None
    assert told["data"]["status"] == "cancelled"
    assert told["data"]["game_id"] is None


async def test_only_the_inviter_may_cancel(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        invite_id = await invite(alice, bob)

        await bob.send("invite:cancel", ref="r2", invite_id=invite_id)
        await bob.expect_error("invite_not_found", ref="r2")

        await carol.send("invite:cancel", ref="r3", invite_id=invite_id)
        await carol.expect_error("invite_not_found", ref="r3")

        # Untouched, so the Invitee can still accept it.
        await bob.send("invite:accept", ref="r4", invite_id=invite_id)
        assert (await bob.expect("invite:resolved"))["data"]["status"] == "accepted"


async def pending(user: AuthedUser) -> list[dict[str, Any]]:
    """`GET /api/invites/pending` for this User."""
    response = await user.client.get("/api/invites/pending")
    assert response.status_code == 200, response.text
    body: list[dict[str, Any]] = response.json()
    return body


async def test_pending_invites_addressed_to_me_survive_a_refresh(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """The bell is durable: a refresh must not lose an Invite."""
    async with online(register_user, ws_connect, count=3) as (alice, bob, carol):
        from_alice = await invite(alice, bob)
        from_carol = await invite(carol, bob)
        # Addressed to Alice, not Bob, and sent *by* Bob: the bell shows the
        # Invites you have to answer, never the ones you are waiting on.
        from_bob = await invite(bob, alice)

        waiting = await pending(bob.user)
        # A set, not a sequence: `created_at` is `now()`, which is the
        # *transaction* clock, and this fixture runs the whole test inside one
        # transaction — so every row here is stamped identically and the
        # endpoint's newest-first order has nothing to sort by.
        assert {row["id"] for row in waiting} == {from_alice, from_carol}
        inviters = {row["id"]: row["inviter"]["username"] for row in waiting}
        assert inviters == {
            from_alice: alice.user.username,
            from_carol: carol.user.username,
        }
        # The same shape the socket pushes, so the bell need not tell them apart.
        assert set(waiting[0]) == {"id", "inviter", "invitee", "created_at"}

        # Answered Invites leave the bell.
        await bob.send("invite:reject", invite_id=from_alice)
        await bob.expect("invite:resolved")
        await alice.expect("invite:resolved")

        assert [row["id"] for row in await pending(bob.user)] == [from_carol]
        # Alice's own bell holds only what Bob sent her.
        assert [row["id"] for row in await pending(alice.user)] == [from_bob]


async def test_pending_invites_need_authentication(client: AsyncClient) -> None:
    response = await client.get("/api/invites/pending")

    assert response.status_code == 401


async def test_a_refused_frame_does_not_poison_the_rest_of_the_connection(
    register_user: RegisterUser,
    ws_connect: WsConnect,
    unshared_sessions: async_sessionmaker[AsyncSession],
) -> None:
    """A refusal rolls its session back, which expires every row loaded on it.

    Needs `unshared_sessions`: on the shared session another connection's
    queries keep reloading the rows, which hides exactly the bug this is for.
    """
    async with online(register_user, ws_connect, count=1) as (bob,):
        alice = await register_user()
        async with ws_connect(alice.token) as socket:
            leaving = Side(alice, socket)

            from_alice = await invite(leaving, bob)

            await leaving.send("invite:accept", ref="r1", invite_id=str(uuid.uuid4()))
            await leaving.expect_error("invite_not_found", ref="r1")

            # Still this User's socket, and still working.
            await leaving.send("ping", ref="r2")
            await leaving.expect("pong")

        # And its teardown still ran, all the way to the database — the
        # refusal was the last thing on this socket.
        assert (await bob.expect("invite:cancelled"))["data"]["id"] == from_alice


async def test_going_offline_cancels_your_outbound_invites(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """An Invite from a User who has gone offline cannot be accepted (ADR-0006).

    The inbound ones stay: a refresh drops the socket for a moment, and the
    bell is durable.
    """
    async with online(register_user, ws_connect, count=2) as (bob, carol):
        alice = await register_user()
        async with ws_connect(alice.token) as socket:
            leaving = Side(alice, socket)
            from_alice = await invite(leaving, bob)
            to_alice = await invite(carol, leaving)
        # Alice's socket has closed, so Alice is no longer Online.

        cancelled = await bob.expect("invite:cancelled")
        assert cancelled["data"]["id"] == from_alice
        assert cancelled["data"]["status"] == "cancelled"
        assert cancelled["data"]["game_id"] is None
        # Carol sent hers; she has nothing cancelled.
        await carol.expect_silence()

        # Carol's Invite to Alice outlived Alice going offline: hers is the
        # bell that has to survive a refresh. Asserted while Carol is still
        # Online, because her leaving would cancel it too.
        assert [row["id"] for row in await pending(alice)] == [to_alice]
