"""The one thing about a Game that the socket cannot do.

A client that has just loaded has no board — it was not connected when the
Moves landed. Everything else about a Game travels over the socket (ADR-0004);
this endpoint exists only so a refresh does not lose the Game in progress.
"""

from fastapi import APIRouter

from app.api.deps import CurrentUser, SessionDep
from app.services import games
from app.ws import games as ws_games
from app.ws import protocol

router = APIRouter(tags=["games"])


@router.get("/games/active", response_model=protocol.GameStateData | None)
async def active(user: CurrentUser, session: SessionDep) -> protocol.GameStateData | None:
    """My Game in progress, if any. `null` when I am not playing.

    `null` rather than a 404: "am I in a Game?" is a question with two ordinary
    answers, and one of them is no. Deliberately the same `GameStateData` the
    socket pushes on `game:state`, so a Player who refreshed and a Player who
    reconnected get the same answer in the same shape.
    """
    view = await games.view_for(session, user.id)
    return None if view is None else ws_games.state(view)
