"""The one frame that says a Game is over, and the unsolicited way to send it.

Three things announce an ending and none of them may own the shape:
`app/ws/games.py`, when a Player's own frame finished the Game;
`app/ws/clocks.py`, when a timer did; and `app/api/routes/games.py`, when a
Player who only refreshed turned out to have run out of time. The second arms
the timers the first schedules, so one importing the other would be a cycle —
and duplicating a four-field frame to avoid one is worse than a module that
holds it for both.

`ended` is the frame. `announce` is for an ending nobody asked about, which is
every ending a Clock produced: it goes to both Players through the registry,
because neither of them sent anything to be answered and one of them may not be
Online to hear it. An ending that answers a frame is `app/ws/games.py`'s to
send, so that the Player who acted gets their `ref` on it.
"""

import logging

from app.models import Game
from app.ws import protocol
from app.ws.registry import registry

logger = logging.getLogger(__name__)


def ended(game: Game) -> protocol.GameEnded | None:
    """How this Game finished, as a frame — or `None` if it has not.

    `None` covers a Game still In Progress and, in principle, a Finished Game
    with no Result. The service writes Status, Result and Termination together,
    so the second is a broken invariant rather than a Game to describe, and
    saying nothing is the only honest thing a frame can do about it.
    """
    if game.result is None or game.termination is None:
        return None
    return protocol.GameEnded(
        data=protocol.GameEndedData(
            game_id=game.id,
            result=game.result,
            termination=game.termination,
            # Carried here too because a Resignation and a Timeout append no
            # Move, so this can be the only frame that announces the Position.
            fen=game.fen,
        )
    )


async def announce(game: Game) -> None:
    """Tell both Players this Game is over, with no `ref` on it for anyone."""
    frame = ended(game)
    if frame is None:
        logger.error("game %s finished without a Result", game.id)
        return
    for player_id in (game.white_player_id, game.black_player_id):
        await registry.send_to(player_id, frame)
