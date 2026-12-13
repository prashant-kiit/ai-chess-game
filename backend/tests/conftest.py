"""Shared fixtures. Every test drives the app at its boundary — see
`.scratch/foundational-chess-app/spec.md#seams`, so these fixtures hand out
clients, not sessions. The `db_session` fixture exists to build fixture data
and to give the app a transaction that is rolled back, not for tests to assert
against.
"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from alembic.config import Config
from httpx import ASGITransport, AsyncClient
from httpx_ws import AsyncWebSocketSession, aconnect_ws
from httpx_ws.transport import ASGIWebSocketTransport
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from alembic import command
from app import db
from app.config import settings
from app.db import get_session
from app.main import app
from app.models import Game, GameStatus, User
from app.services import clocks, time_source
from app.ws import clocks as ws_clocks
from app.ws.clocks import scheduler
from app.ws.registry import registry

BACKEND_DIR = Path(__file__).resolve().parents[1]
BASE_URL = "http://test"
DEFAULT_PASSWORD = "correct-horse-battery"

# Postgres, never SQLite: the schema leans on native enums, partial unique
# indexes and SELECT … FOR UPDATE. `str(URL)` masks the password, so render it.
TEST_DATABASE_URL = (
    make_url(settings.database_url).set(database="test_chess").render_as_string(hide_password=False)
)

# The starting Position of a chess game.
INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


async def _create_test_database() -> None:
    """Create `test_chess` if it is not there yet, from the configured database."""
    name = make_url(TEST_DATABASE_URL).database
    admin = create_async_engine(settings.database_url, isolation_level="AUTOCOMMIT")
    try:
        async with admin.connect() as conn:
            exists = await conn.scalar(
                text("SELECT 1 FROM pg_database WHERE datname = :name"), {"name": name}
            )
            if not exists:
                await conn.execute(text(f'CREATE DATABASE "{name}"'))
    finally:
        await admin.dispose()


def _migrate() -> None:
    """Alembic owns the schema — never Base.metadata.create_all()."""
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    config.set_main_option("sqlalchemy.url", TEST_DATABASE_URL)
    command.upgrade(config, "head")


@pytest.fixture(scope="session")
async def db_engine() -> AsyncIterator[AsyncEngine]:
    """One engine for the run, against a migrated `test_chess`."""
    await _create_test_database()
    # Alembic's env.py calls asyncio.run, so it needs a thread without a loop.
    await asyncio.to_thread(_migrate)

    engine = create_async_engine(TEST_DATABASE_URL)
    yield engine
    await engine.dispose()


@pytest.fixture
async def db_connection(db_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    """A connection held open in a transaction that is rolled back after the test."""
    async with db_engine.connect() as connection:
        transaction = await connection.begin()
        try:
            yield connection
        finally:
            await transaction.rollback()


@pytest.fixture
async def db_session(db_connection: AsyncConnection) -> AsyncIterator[AsyncSession]:
    """The session the app and the test share.

    `join_transaction_mode="create_savepoint"` turns the app's `commit()` into
    a savepoint release, so committed work is visible within the test but dies
    with the outer rollback.
    """
    async with AsyncSession(
        bind=db_connection,
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    ) as session:
        yield session


@pytest.fixture
async def client(db_session: AsyncSession) -> AsyncIterator[AsyncClient]:
    """An unauthenticated client on the app's ASGI transport."""

    async def _session_override() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_session] = _session_override
    try:
        async with AsyncClient(transport=ASGITransport(app), base_url=BASE_URL) as http_client:
            yield http_client
    finally:
        app.dependency_overrides.pop(get_session, None)


@pytest.fixture
async def unshared_sessions(
    client: AsyncClient, db_engine: AsyncEngine
) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """Give the app a session of its own per connection, committing for real.

    Every other test shares one `AsyncSession` with the app, which is what
    makes the rollback-per-test trick work. One `AsyncSession` cannot serve two
    sockets at once, though — SQLAlchemy refuses concurrent operations on it —
    so a test about two Users acting at the *same instant* has to give each
    connection its own. The writes are then real, and the tables are emptied
    afterwards instead of rolled back.

    Request it alongside `client`, whose override it replaces, and use the
    factory it yields for any reads of your own.
    """
    factory = async_sessionmaker(db_engine, expire_on_commit=False, autoflush=False)

    async def _session_override() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_session] = _session_override
    try:
        yield factory
    finally:
        # Before the TRUNCATE, and awaited: a Clock timer released by this test
        # may still be holding row locks on its own connection, and dropping
        # the tables underneath it deadlocks against them.
        await scheduler.drain()
        async with db_engine.begin() as connection:
            await connection.execute(text("TRUNCATE moves, invites, games, users"))


@dataclass
class AuthedUser:
    """A registered User plus a client that carries their bearer token."""

    id: uuid.UUID
    username: str
    password: str
    token: str
    client: AsyncClient


RegisterUser = Callable[..., Awaitable[AuthedUser]]


@pytest.fixture
async def register_user(client: AsyncClient) -> AsyncIterator[RegisterUser]:
    """Register a User through the API and return an authenticated client.

    Depends on `POST /api/auth/register` returning `{"access_token": ...}`
    (issue 03) and `GET /api/me` returning `{"id": ...}`.
    """
    clients: list[AsyncClient] = []

    async def _register(
        username: str | None = None, password: str = DEFAULT_PASSWORD
    ) -> AuthedUser:
        username = username or f"u{uuid.uuid4().hex[:10]}"
        response = await client.post(
            "/api/auth/register", json={"username": username, "password": password}
        )
        response.raise_for_status()
        token = response.json()["access_token"]

        # A client of their own, so two Users can act in one test.
        authed = AsyncClient(
            transport=ASGITransport(app),
            base_url=BASE_URL,
            headers={"Authorization": f"Bearer {token}"},
        )
        clients.append(authed)

        me = await authed.get("/api/me")
        me.raise_for_status()
        return AuthedUser(
            id=uuid.UUID(me.json()["id"]),
            username=username,
            password=password,
            token=token,
            client=authed,
        )

    yield _register

    for authed in clients:
        await authed.aclose()


WsOpen = Callable[[], AbstractAsyncContextManager[AsyncWebSocketSession]]
WsConnect = Callable[[str], AbstractAsyncContextManager[AsyncWebSocketSession]]


@pytest.fixture(autouse=True)
def _empty_registry() -> Iterator[None]:
    """No socket from a previous test is Online during this one.

    The registry is process-global (ADR-0005), so a test that left one behind
    would otherwise show up as a stranger in the next test's `presence:list`.
    """
    registry.clear()
    yield
    registry.clear()


@pytest.fixture(autouse=True)
def _disarm_timers() -> Iterator[None]:
    """No Clock timer outlives the test that armed it.

    Process-global for the same reason the registry is (ADR-0005). A timer left
    behind is a task sleeping until a deadline half an hour away, holding a
    session the next test is about to roll back underneath it.
    """
    scheduler.forget_all()
    yield
    scheduler.forget_all()


@dataclass
class FakeTime:
    """The instant `time_source.now()` reports, under the test's control.

    Starts at the real now rather than at an arbitrary epoch: the database
    still stamps its own rows with `now()`, and a fake clock a decade away from
    the database's would make every gap nonsense. From there the test moves it
    by hand — see `app/services/time_source.py` for why nothing is measured
    against real elapsed time.
    """

    at: datetime = field(default_factory=lambda: datetime.now(UTC))

    def advance(self, **delta: float) -> None:
        """Move time forward — `advance(minutes=31)`."""
        self.at += timedelta(**delta)


@pytest.fixture
def fake_time(monkeypatch: pytest.MonkeyPatch) -> FakeTime:
    """Freeze the application's clock and hand the test the handle."""
    time = FakeTime()
    monkeypatch.setattr(time_source, "now", lambda: time.at)
    return time


@pytest.fixture
def release_timers(
    monkeypatch: pytest.MonkeyPatch, db_engine: AsyncEngine
) -> Iterator[Callable[[], None]]:
    """Hold every Clock timer at its sleep, and hand the test the release.

    Two substitutions, both needed before a timer can be tested at all:

    - the sleep becomes a wait on an Event, so a timer armed for a deadline
      half an hour away is parked rather than slept through. Calling the
      returned function hands out one wake, to the timer parked now or to the
      next one to park, which is what lets a test advance `fake_time` first and
      then let a timer go. One wake per call and not a latch: a timer that
      finds time left sleeps again, and a latch left open would spin it.
    - the session factory the timers open their own sessions from is pointed at
      `test_chess`. A timer outlives the frame that armed it, so it cannot
      borrow a connection's session — and the one in `app.db` is aimed at the
      development database.

    Pair it with `unshared_sessions`: a timer commits for real, so the test's
    own rollback cannot be what cleans up after it.
    """
    # A permit per wake rather than a latch: a timer that finds time left
    # sleeps again, and a latch left open would spin it. The permit is also
    # waiting if the task has not reached its sleep yet, so a release never
    # misses a timer armed a moment earlier.
    gate = asyncio.Semaphore(0)

    async def _parked_sleep(seconds: float) -> None:
        await gate.acquire()

    def _release() -> None:
        gate.release()

    monkeypatch.setattr(ws_clocks, "sleep", _parked_sleep)
    factory = async_sessionmaker(db_engine, expire_on_commit=False, autoflush=False)
    monkeypatch.setattr(db, "session_factory", factory)
    yield _release


@pytest.fixture
def ws_open(client: AsyncClient) -> WsOpen:
    """Open `/api/ws` and send nothing, for tests about the handshake itself.

    Takes `client` so the `get_session` override is in place; the socket needs a
    WebSocket-capable transport of its own.
    """

    @asynccontextmanager
    async def _open() -> AsyncIterator[AsyncWebSocketSession]:
        async with (
            AsyncClient(transport=ASGIWebSocketTransport(app), base_url=BASE_URL) as ws_client,
            aconnect_ws("/api/ws", ws_client) as ws,
        ):
            yield ws

    return _open


@pytest.fixture
def ws_connect(ws_open: WsOpen) -> WsConnect:
    """Open `/api/ws` and complete the `auth` first-frame handshake.

    The socket comes back live and authenticated, so tests start from the state
    a browser reaches after connecting. Later tickets use this rather than
    writing their own.

        async with ws_connect(user.token) as ws:
            await ws.send_json({"type": "ping", "data": {}, "ref": "r1"})

    Only the `auth:ok` frame is consumed. The endpoint sends `presence:list`
    right after it, so the next `receive_json()` is that, not the reply to
    whatever you sent first — read it off before asserting.
    """

    @asynccontextmanager
    async def _connect(token: str) -> AsyncIterator[AsyncWebSocketSession]:
        async with ws_open() as ws:
            await ws.send_json({"type": "auth", "data": {"token": token}, "ref": "auth"})
            ack = await ws.receive_json()
            assert ack["type"] == "auth:ok", f"handshake failed: {ack}"
            yield ws

    return _connect


# Long enough that a slow machine does not fail, short enough that a frame that
# is never coming fails the test instead of hanging the run.
RECEIVE_TIMEOUT = 2.0

# Nothing arriving is a positive assertion in several tests, and it costs this
# long every time, so it is kept short.
SILENCE_TIMEOUT = 0.2


def _is_presence(frame: dict[str, Any]) -> bool:
    """Whether this frame is about the lobby rather than about the test.

    `presence:list` trails every connection and `presence:joined` /
    `presence:left` land whenever another test User comes or goes. None of that
    is what the seam-1 tests are about, and issue 05 already covers it — so
    every read below skips them.
    """
    return str(frame["type"]).startswith("presence:")


@dataclass
class OnlineUser:
    """One User and the socket they are Online on.

    Every seam-1 test about the socket is written against this: send a frame,
    read the frames that come back. Shared because `game:*` and `invite:*` are
    read the same way, and issue 11 spans both.
    """

    user: AuthedUser
    ws: AsyncWebSocketSession

    async def send(self, type_: str, ref: str | None = None, **data: Any) -> None:
        await self.ws.send_json({"type": type_, "data": data, "ref": ref})

    async def next_frame(self) -> dict[str, Any]:
        """The next frame that is not about presence."""
        while True:
            frame: dict[str, Any] = await self.ws.receive_json(timeout=RECEIVE_TIMEOUT)
            if not _is_presence(frame):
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
        """No frame of consequence is coming for this User."""
        while True:
            try:
                frame = await self.ws.receive_json(timeout=SILENCE_TIMEOUT)
            except TimeoutError:
                return
            assert _is_presence(frame), f"expected no frame, got {frame}"

    async def collect(self) -> list[dict[str, Any]]:
        """Every frame still coming to this User, for tests with no fixed order.

        Patient about the first frame — it may be waiting on a row lock — and
        quick about deciding there are no more.
        """
        frames = []
        timeout = RECEIVE_TIMEOUT
        while True:
            try:
                frames.append(await self.ws.receive_json(timeout=timeout))
            except TimeoutError:
                return [frame for frame in frames if not _is_presence(frame)]
            timeout = SILENCE_TIMEOUT


@asynccontextmanager
async def online(
    register_user: RegisterUser, ws_connect: WsConnect, count: int = 2
) -> AsyncIterator[list[OnlineUser]]:
    """`count` fresh Users, each registered and Online on a socket of their own.

    A helper rather than a fixture: `ws_connect` opens anyio cancel scopes, and
    pytest-asyncio tears an async fixture down in a different task than it set
    it up in, which those scopes refuse. Entered from the test body, they close
    in the task that opened them.
    """
    async with AsyncExitStack() as sockets:
        users = []
        for _ in range(count):
            user = await register_user()
            socket = await sockets.enter_async_context(ws_connect(user.token))
            users.append(OnlineUser(user, socket))
        yield users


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


UserFactory = Callable[..., Awaitable[User]]
GameFactory = Callable[..., Awaitable[Game]]


@pytest.fixture
def user_factory(db_session: AsyncSession) -> UserFactory:
    """A User row, for tests that need one to exist but not to log in as it."""

    async def _make(username: str | None = None, password_hash: str = "not-a-real-hash") -> User:
        user = User(username=username or f"u{uuid.uuid4().hex[:10]}", password_hash=password_hash)
        db_session.add(user)
        await db_session.flush()
        return user

    return _make


@pytest.fixture
def game_factory(db_session: AsyncSession, user_factory: UserFactory) -> GameFactory:
    """A Game in progress between two Users, at whatever Position is given.

    Full Clocks and a `created_at` from the time source, as `invites.accept`
    writes them: White's Clock is measured from the Game's own stamp, so a
    Game built here under a `fake_time` has to start when that clock says.
    """

    async def _make(
        white: User | None = None,
        black: User | None = None,
        fen: str = INITIAL_FEN,
    ) -> Game:
        white = white or await user_factory()
        black = black or await user_factory()
        starting = clocks.full()
        game = Game(
            white_player_id=white.id,
            black_player_id=black.id,
            fen=fen,
            status=GameStatus.IN_PROGRESS,
            white_ms_remaining=starting.white_ms,
            black_ms_remaining=starting.black_ms,
            created_at=time_source.now(),
        )
        db_session.add(game)
        await db_session.flush()
        return game

    return _make
