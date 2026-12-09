"""One authenticated socket, and the shape of a handler for it.

Its own module so that handler modules (`app/ws/invites.py` and the `game:*`
ones to come) can type their arguments without importing the endpoint that
dispatches to them.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket
from sqlalchemy.ext.asyncio import AsyncSession

from app.ws import protocol


@dataclass(frozen=True)
class Connection:
    """One authenticated socket: who is on it, and what a handler may reach.

    `user` is `protocol.User` and deliberately not `app.models.User`: a
    SQLAlchemy instance would be expired by any `rollback()` on `session`, and
    reading an expired attribute outside a greenlet raises `MissingGreenlet`.
    One refused frame would then break every frame after it on this socket.
    A connection's id and username cannot change while it is open, so there is
    nothing to be gained by keeping the row around either.
    """

    user: protocol.User
    socket: WebSocket
    session: AsyncSession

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
