"""The socket at the app boundary — see `.scratch/foundational-chess-app/spec.md#seams`.

Every test here opens `/api/ws` over the fixtures in `conftest.py` and asserts
on the frames that come back, exactly as the browser does. Nothing reaches into
`app/ws/registry.py` to check who it thinks is Online.
"""

import pytest
from httpx_ws import AsyncWebSocketSession, WebSocketDisconnect

from app.ws import endpoint
from tests.conftest import RegisterUser, WsConnect, WsOpen

# Long enough that a slow machine does not fail, short enough that a frame that
# is never coming fails the test instead of hanging the run.
RECEIVE_TIMEOUT = 2.0


async def close_code(ws: AsyncWebSocketSession) -> int:
    """Drain `ws` until the server hangs up, and report the code it used.

    Must be called inside the `async with`: a `WebSocketDisconnect` that escapes
    it comes back wrapped in an `ExceptionGroup`.
    """
    with pytest.raises(WebSocketDisconnect) as closed:
        while True:
            await ws.receive_json(timeout=RECEIVE_TIMEOUT)
    return closed.value.code


async def presence_list(ws: AsyncWebSocketSession) -> list[dict[str, str]]:
    """The Online Users from the `presence:list` every connection opens with.

    `ws_connect` consumes only `auth:ok`, so this frame is still queued and has
    to come off before a test can assert on anything it went on to send.
    """
    frame = await ws.receive_json(timeout=RECEIVE_TIMEOUT)
    assert frame["type"] == "presence:list", f"expected presence:list, got {frame}"
    users: list[dict[str, str]] = frame["data"]["users"]
    return users


async def test_a_valid_first_frame_is_acknowledged_and_followed_by_presence(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    user = await register_user()

    async with ws_connect(user.token) as ws:
        # Nobody else is connected, and you are never in your own list.
        assert await presence_list(ws) == []


async def test_auth_ok_names_you_and_echoes_the_handshake_ref(
    register_user: RegisterUser, ws_open: WsOpen
) -> None:
    user = await register_user()

    async with ws_open() as ws:
        await ws.send_json({"type": "auth", "data": {"token": user.token}, "ref": "r1"})
        ack = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert ack == {
        "type": "auth:ok",
        "ref": "r1",
        "data": {"id": str(user.id), "username": user.username},
    }


def test_the_handshake_deadline_is_the_five_seconds_the_spec_promises() -> None:
    """Pinned here because the tests below shorten it to keep the run fast."""
    assert endpoint.AUTH_TIMEOUT_SECONDS == 5.0


async def test_a_socket_that_sends_no_first_frame_is_closed(
    ws_open: WsOpen, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(endpoint, "AUTH_TIMEOUT_SECONDS", 0.05)

    async with ws_open() as ws:
        assert await close_code(ws) == 4401


async def test_a_tampered_token_is_refused(register_user: RegisterUser, ws_open: WsOpen) -> None:
    user = await register_user()
    head, payload, signature = user.token.split(".")
    forged = f"{head}.{payload}.{'x' * len(signature)}"

    async with ws_open() as ws:
        await ws.send_json({"type": "auth", "data": {"token": forged}, "ref": "r1"})

        assert await close_code(ws) == 4401


@pytest.mark.parametrize(
    ("frame", "why"),
    [
        ({"type": "auth", "data": {"token": "not-a-jwt-at-all"}}, "a token that is not a JWT"),
        ({"type": "auth", "data": {"token": ""}}, "an empty token"),
        ({"type": "auth", "data": {}}, "no token"),
        ({"type": "auth"}, "no data"),
        ({"type": "ping", "data": {}}, "a first frame that is not `auth`"),
        ({"hello": "there"}, "no envelope"),
    ],
)
async def test_a_bad_first_frame_is_refused(
    ws_open: WsOpen, frame: dict[str, object], why: str
) -> None:
    async with ws_open() as ws:
        await ws.send_json(frame)

        assert await close_code(ws) == 4401, why


async def test_a_first_frame_that_is_not_json_is_refused(ws_open: WsOpen) -> None:
    """A frame the server cannot even parse must not take the process with it."""
    async with ws_open() as ws:
        await ws.send_text("{not json")

        assert await close_code(ws) == 4401


async def test_two_users_see_each_other_join_and_leave(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    alice = await register_user()
    bob = await register_user()

    async with ws_connect(alice.token) as alice_ws:
        assert await presence_list(alice_ws) == []

        async with ws_connect(bob.token) as bob_ws:
            # Bob's own list already has Alice in it, so a User who was Online
            # before you arrived is not missed.
            assert await presence_list(bob_ws) == [
                {"id": str(alice.id), "username": alice.username}
            ]

            joined = await alice_ws.receive_json(timeout=RECEIVE_TIMEOUT)
            assert joined["type"] == "presence:joined"
            assert joined["data"] == {"id": str(bob.id), "username": bob.username}

        left = await alice_ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert left["type"] == "presence:left"
    assert left["data"] == {"id": str(bob.id), "username": bob.username}


async def test_a_second_socket_for_one_user_displaces_the_first(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """Two tabs are one connection. Keeping both loses half of this User's messages."""
    user = await register_user()

    async with ws_connect(user.token) as first, ws_connect(user.token) as second:
        # The newcomer is served normally; it is the incumbent that goes.
        await presence_list(second)

        assert await close_code(first) == 4409


async def test_being_displaced_does_not_announce_a_user_who_is_still_online(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    """The losing socket's teardown must not report a departure that never happened."""
    alice = await register_user()
    bob = await register_user()

    async with ws_connect(alice.token) as alice_ws:
        await presence_list(alice_ws)

        async with ws_connect(bob.token) as bobs_first:
            joined = await alice_ws.receive_json(timeout=RECEIVE_TIMEOUT)
            assert joined["type"] == "presence:joined"

            async with ws_connect(bob.token) as bobs_second:
                await presence_list(bobs_second)
                assert await close_code(bobs_first) == 4409

                # Bob never left, and never arrived twice.
                with pytest.raises(TimeoutError):
                    await alice_ws.receive_json(timeout=0.2)

        left = await alice_ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert left["type"] == "presence:left"
    assert left["data"]["id"] == str(bob.id)


async def test_ping_is_answered_with_pong_carrying_the_same_ref(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    user = await register_user()

    async with ws_connect(user.token) as ws:
        await presence_list(ws)
        await ws.send_json({"type": "ping", "data": {}, "ref": "r1"})

        pong = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert pong["type"] == "pong"
    assert pong["ref"] == "r1"


@pytest.mark.parametrize(
    ("frame", "code"),
    [
        ({"type": "game:teleport", "data": {}, "ref": "r1"}, "unknown_type"),
        ({"type": "auth", "data": {}, "ref": "r1"}, "invalid_data"),
        # `data` of the wrong shape entirely must still come back with its `ref`,
        # or the client cannot tell which request was refused.
        ({"type": "game:teleport", "data": None, "ref": "r1"}, "unknown_type"),
        ({"type": "auth", "data": "a-token-maybe", "ref": "r1"}, "invalid_data"),
        ({"type": "auth", "data": [], "ref": "r1"}, "invalid_data"),
    ],
)
async def test_a_bad_frame_is_refused_without_closing_the_socket(
    register_user: RegisterUser, ws_connect: WsConnect, frame: dict[str, object], code: str
) -> None:
    user = await register_user()

    async with ws_connect(user.token) as ws:
        await presence_list(ws)
        await ws.send_json(frame)
        refused = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

        # The socket is still usable, which is the whole point.
        await ws.send_json({"type": "ping", "data": {}, "ref": "r2"})
        pong = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert refused["type"] == "error"
    assert refused["data"]["code"] == code
    # Echoed, so the client can tell which of its requests was refused.
    assert refused["ref"] == "r1"
    assert pong["type"] == "pong"


async def test_a_frame_that_is_not_json_is_refused_without_closing_the_socket(
    register_user: RegisterUser, ws_connect: WsConnect
) -> None:
    user = await register_user()

    async with ws_connect(user.token) as ws:
        await presence_list(ws)
        await ws.send_text("{not json")
        refused = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

        await ws.send_json({"type": "ping", "data": {}, "ref": "r2"})
        pong = await ws.receive_json(timeout=RECEIVE_TIMEOUT)

    assert refused["type"] == "error"
    assert refused["data"]["code"] == "malformed_frame"
    assert pong["type"] == "pong"
