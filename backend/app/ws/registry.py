"""Who is Online, and the socket to reach them on.

The map lives in this process, so **the backend runs exactly one worker** — see
`docs/adr/0005-in-process-connection-registry-caps-one-worker.md`. Raising the
worker count or adding a replica loses messages silently.
"""

import logging
import uuid

from fastapi import WebSocket

from app.ws.protocol import WS_DISPLACED, ServerMessage

logger = logging.getLogger(__name__)


class ConnectionRegistry:
    """The live sockets, one per Online User."""

    def __init__(self) -> None:
        self._sockets: dict[uuid.UUID, WebSocket] = {}

    def __contains__(self, user_id: uuid.UUID) -> bool:
        return user_id in self._sockets

    def online(self, exclude: uuid.UUID | None = None) -> list[uuid.UUID]:
        """The Online Users. A User is never shown their own presence."""
        return [user_id for user_id in self._sockets if user_id != exclude]

    async def connect(self, user_id: uuid.UUID, socket: WebSocket) -> bool:
        """Register `socket` for `user_id`, and say whether it displaced one.

        One socket per User: a second tab takes the connection over and the
        first is closed with `4409`. Keeping both would leave the map holding
        one of them, and half of this User's messages would vanish into the
        other.

        The new socket is installed before the old one is closed, so the losing
        connection's own `finally` sees that it is no longer the registered
        socket and leaves the newcomer in place.
        """
        displaced = self._sockets.get(user_id)
        self._sockets[user_id] = socket
        if displaced is None or displaced is socket:
            return False
        try:
            await displaced.close(code=WS_DISPLACED)
        except Exception:
            # Already gone. The User is Online on the new socket either way.
            logger.debug("displaced socket for %s was already closed", user_id, exc_info=True)
        return True

    def disconnect(self, user_id: uuid.UUID, socket: WebSocket) -> bool:
        """Deregister `socket`, and say whether the User thereby went offline.

        False when this User has since reconnected elsewhere: the socket being
        torn down was displaced, so removing the entry would take the live
        connection with it and announcing `presence:left` would hide a User who
        is still Online.
        """
        if self._sockets.get(user_id) is not socket:
            return False
        del self._sockets[user_id]
        return True

    async def send_to(self, user_id: uuid.UUID, message: ServerMessage) -> None:
        """Push `message` to one User. A no-op if they are absent or gone.

        The sender must not fail because a recipient left — a Move is still
        legal and still recorded when the Opponent closed their tab mid-send.
        """
        socket = self._sockets.get(user_id)
        if socket is None:
            return
        frame = message.model_dump(mode="json")
        try:
            await socket.send_json(frame)
        except Exception:
            # Deliberately not deregistered here: the connection's own handler
            # is about to run its `finally` and broadcast `presence:left`, and
            # dropping the entry first would silence it.
            logger.debug("dropped %s for %s: socket is gone", message.type, user_id, exc_info=True)

    async def broadcast(self, message: ServerMessage, exclude: uuid.UUID | None = None) -> None:
        """Push `message` to every Online User but `exclude`."""
        for user_id in self.online(exclude=exclude):
            await self.send_to(user_id, message)

    def clear(self) -> None:
        """Forget every socket, leaving any still open.

        Only safe when nothing is connected — a live socket dropped this way
        becomes unreachable without its owner ever being told. The registry is
        process-global, so the test suite needs a way back to empty between
        tests; nothing in the application should call this.
        """
        self._sockets.clear()


# One registry per process, which is the whole point of ADR-0005.
registry = ConnectionRegistry()
