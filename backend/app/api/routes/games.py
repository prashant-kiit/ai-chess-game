"""The one thing about a Game that the socket cannot do.

A client that has just loaded has no board — it was not connected when the
Moves landed. Everything else about a Game travels over the socket (ADR-0004);
this endpoint exists only so a refresh does not lose the Game in progress.

It carries the Clock gate all the same. Every other way of asking after a Game
has one — a Move and a Resignation are refused behind it, and a socket
handshake arms a timer that fires at once on a deadline already past — and this
is the one way in that reaches none of them. Without it a Player who refreshed
and nothing more would be handed a Game that is In Progress with a Clock
reading zero, which is a board they can neither move on nor be told the end of.
"""

from fastapi import APIRouter

from app.api.deps import CurrentUser, SessionDep
from app.services import games
from app.ws import endings, protocol
from app.ws import games as ws_games
from app.ws.clocks import scheduler

router = APIRouter(tags=["games"])


@router.get("/games/active", response_model=protocol.GameStateData | None)
async def active(user: CurrentUser, session: SessionDep) -> protocol.GameStateData | None:
    """My Game in progress, if any. `null` when I am not playing.

    `null` rather than a 404: "am I in a Game?" is a question with two ordinary
    answers, and one of them is no. Deliberately the same `GameStateData` the
    socket pushes on `game:state`, so a Player who refreshed and a Player who
    reconnected get the same answer in the same shape.

    A Game whose Clock emptied while nobody was looking is ended here rather
    than described: it is not a Game In Progress, whatever the row still says,
    so the honest answer to this question becomes `null`. Both Players are told
    why over their sockets — the asking Player's may not be up yet, but their
    Opponent's very likely is, and today neither of them would hear anything
    until somebody tried to move.
    """
    view = await games.view_for(session, user.id)
    if view is None:
        return None

    timed_out = await games.time_out(session, view.game.id)
    if timed_out is not None:
        await endings.announce(timed_out)
        return None

    # Still running, so make sure something is watching it. The timers live in
    # one process and die with it (ADR-0005), and a Player who only ever
    # refreshes would otherwise leave this Game unwatched until they opened a
    # socket. Idempotent, like every other arming.
    await scheduler.arm_for(session, view.game.id)
    return ws_games.state(view)
