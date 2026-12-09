"""`GET /api/ws` — the one socket every mutation travels over (ADR-0004).

The shape of a connection's life:

1. accept, then wait `AUTH_TIMEOUT_SECONDS` for a valid `auth` frame;
2. register the socket, acknowledge, and announce the arrival;
3. read frames and hand each to the handler registered for its `type`;
4. deregister and announce the departure, whatever went wrong.

Later issues add their `invite:*` and `game:*` entries to `HANDLERS`; this one
ships `auth` and `ping`.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import SessionDep, user_from_token
from app.models import User
from app.security import InvalidToken, decode_access_token
from app.ws import protocol
from app.ws.registry import registry

logger = logging.getLogger(__name__)

router = APIRouter()

# A connection that has not authenticated this soon is closed. The browser
# cannot set an `Authorization` header on a WebSocket and the token must never
# reach the query string, so the credential arrives in the first frame instead —
# and an unauthenticated socket must not be left open waiting for it.
AUTH_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class Connection:
    """One authenticated socket: who is on it, and what a handler may reach."""

    user: User
    socket: WebSocket
    session: AsyncSession

    @property
    def whoami(self) -> protocol.User:
        """This User as the rest of the lobby sees them."""
        return protocol.User.model_validate(self.user)

    async def send(self, message: protocol.ServerMessage) -> None:
        """Push a frame to this socket.

        Unlike `registry.send_to`, a vanished socket raises here rather than
        being swallowed: this is the frame going to *this* connection, so a
        failure means this connection is over and the read loop should unwind
        to the `finally` that deregisters it. Swallowing belongs to messages
        bound for somebody else, who may leave at any moment.
        """
        await self.socket.send_json(message.model_dump(mode="json"))


Handler = Callable[[Connection, Any], Awaitable[None]]


@router.websocket("/ws")
async def websocket(socket: WebSocket, session: SessionDep) -> None:
    await socket.accept()

    handshake = await _authenticate(socket, session)
    if handshake is None:
        return
    user, ref = handshake

    connection = Connection(user=user, socket=socket, session=session)

    # `auth:ok` goes out before the socket is registered, in the order the spec
    # pins. Registering first would publish this socket to every broadcaster
    # while `registry.connect` is still awaiting the close of the socket it
    # displaced, and a `presence:joined` for somebody else could overtake our
    # own `auth:ok` — the one frame a client is entitled to receive first.
    # Nothing is missed by waiting: `presence:list` below is the current truth.
    await connection.send(protocol.AuthOk(data=connection.whoami, ref=ref))

    displaced = await registry.connect(user.id, socket)
    try:
        await connection.send(
            protocol.PresenceList(
                data=protocol.PresenceListData(users=await _online_users(connection))
            )
        )
        # A second tab is this User arriving twice, not a new User arriving.
        # Issue 06 keys its store by id and would dedupe a repeat, but a
        # `presence:joined` for a User who was already Online is simply untrue.
        if not displaced:
            await registry.broadcast(
                protocol.PresenceJoined(data=connection.whoami), exclude=user.id
            )
        await _serve(connection)
    finally:
        # In a `finally` so a handler that blew up cannot leave this socket in
        # the registry, where every later message to this User would vanish
        # into it. `disconnect` is False when a newer socket has taken over, in
        # which case this User is still Online and has not left.
        if registry.disconnect(user.id, socket):
            await registry.broadcast(protocol.PresenceLeft(data=connection.whoami))


async def _authenticate(socket: WebSocket, session: AsyncSession) -> tuple[User, str | None] | None:
    """The User behind the first frame and its `ref`, to echo on `auth:ok`.

    `None` with the socket closed `4401` on any failure. Everything about the
    first frame is the same failure: absent, late, malformed, not an `auth`, or
    carrying a token the server will not have. The client learns only that it
    must log in again.
    """
    try:
        frame = await asyncio.wait_for(socket.receive_json(), AUTH_TIMEOUT_SECONDS)
        message = protocol.AuthMessage.model_validate(frame)
        return await user_from_token(session, message.data.token), message.ref
    except (TimeoutError, ValidationError, InvalidToken, ValueError):
        await socket.close(code=protocol.WS_UNAUTHENTICATED)
        return None
    except WebSocketDisconnect:
        # Hung up before authenticating. Nothing to close.
        return None


async def _serve(connection: Connection) -> None:
    """Read frames until the client goes away."""
    while True:
        try:
            frame = await connection.socket.receive_json()
        except WebSocketDisconnect:
            return
        except ValueError:
            # Not JSON. Say so and keep reading — one bad frame is not a reason
            # to drop a Game.
            await connection.send(protocol.error(protocol.MALFORMED_FRAME, "frame is not JSON"))
            continue
        await _dispatch(connection, frame)


async def _dispatch(connection: Connection, frame: Any) -> None:
    """Hand one frame to its handler.

    Every failure answers with an `error` carrying the client's `ref` and leaves
    the socket open, so a client can tell which of its requests was refused and
    carry on with the rest.
    """
    try:
        envelope = protocol.Envelope.model_validate(frame)
    except ValidationError:
        # No `ref` to echo: the frame was not even an envelope.
        await connection.send(
            protocol.error(protocol.MALFORMED_FRAME, "frame is not a {type, data, ref} envelope")
        )
        return

    handler = HANDLERS.get(envelope.type)
    if handler is None:
        await connection.send(
            protocol.error(
                protocol.UNKNOWN_TYPE, f"unknown message type {envelope.type!r}", envelope.ref
            )
        )
        return

    try:
        message = protocol.client_message.validate_python(frame)
    except ValidationError as exc:
        await connection.send(
            protocol.error(protocol.INVALID_DATA, _first_validation_failure(exc), envelope.ref)
        )
        return

    try:
        await handler(connection, message)
    except WebSocketDisconnect:
        raise
    except Exception:
        # The frame was well-formed and we still could not serve it. The client
        # gets an `error` it can tie to its request rather than a dead socket.
        logger.exception("handler for %r failed", envelope.type)
        await connection.send(
            protocol.error(protocol.INTERNAL_ERROR, "could not handle that frame", envelope.ref)
        )


async def _handle_auth(connection: Connection, message: protocol.AuthMessage) -> None:
    """A repeat `auth` on a socket that already has one.

    The client sends `auth` first on every (re)connect, so a client that
    believes it reconnected when the socket never actually dropped must be
    acknowledged rather than punished. A token for somebody else is refused: a
    socket's User is fixed at the handshake and cannot be swapped underneath it.
    """
    try:
        claimed = decode_access_token(message.data.token)
    except InvalidToken as exc:
        await connection.send(protocol.error(protocol.INVALID_DATA, str(exc), message.ref))
        return

    if claimed != connection.user.id:
        await connection.send(
            protocol.error(
                protocol.INVALID_DATA, "this socket belongs to another User", message.ref
            )
        )
        return

    await connection.send(protocol.AuthOk(data=connection.whoami, ref=message.ref))


async def _handle_ping(connection: Connection, message: protocol.PingMessage) -> None:
    """Liveness. Touches nothing, so it is also the cheapest `error` smoke test."""
    await connection.send(protocol.Pong(ref=message.ref))


HANDLERS: dict[str, Handler] = {
    "auth": _handle_auth,
    "ping": _handle_ping,
}


async def _online_users(connection: Connection) -> list[protocol.User]:
    """The Online Users other than the one on `connection`, named.

    The registry holds ids and sockets only — usernames live in the database.
    """
    online = registry.online(exclude=connection.user.id)
    if not online:
        return []
    users = await connection.session.scalars(select(User).where(User.id.in_(online)))
    return [protocol.User.model_validate(user) for user in users]


def _first_validation_failure(exc: ValidationError) -> str:
    """The first validation failure, in a form a client can act on."""
    first = exc.errors()[0]
    return f"{'.'.join(str(part) for part in first['loc'])}: {first['msg']}"
