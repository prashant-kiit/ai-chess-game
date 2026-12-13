"""The `game:*` frames: one handler per client request, plus the fan-out.

`app/services/games.py` owns the rules and the rows and returns what it
changed; everything here is translation — rows to frames, refusals to `error`
codes, and one Game to the two Players who have to be told about it.

A refusal is answered with the server's authoritative FEN as well as a code.
The client paints a Move before sending it (ADR-0002), so a refusal that did
not say what the Position actually is would leave it stuck with a board the
server does not agree with.
"""

import logging

from app.models import Game
from app.services import games
from app.ws import endings, protocol, refusals
from app.ws.clocks import scheduler
from app.ws.connection import Connection, Handler
from app.ws.registry import registry

logger = logging.getLogger(__name__)

# One code per rule, and the client branches on them. Kept here rather than on
# the exceptions so the service stays unaware of the protocol.
REFUSAL_CODES: dict[type[games.GameRefused], str] = {
    games.GameNotFound: protocol.GAME_NOT_FOUND,
    games.GameFinished: protocol.GAME_FINISHED,
    games.StalePly: protocol.STALE_PLY,
    games.NotYourTurn: protocol.NOT_YOUR_TURN,
    games.IllegalMove: protocol.ILLEGAL_MOVE,
    games.OutOfTime: protocol.TIMED_OUT,
}


async def refuse(connection: Connection, exc: games.GameRefused, ref: str | None) -> None:
    """Tell this Player their `game:*` frame was refused — and why the Game ended.

    Two frames for a Timeout and one for everything else. The `error` goes
    first, because it is the reply to what they sent and the board snaps back
    to the Position it carries; the `game:ended` that follows is the news that
    there is nothing to snap back *to*. A Timeout is the one refusal that also
    ends the Game (ADR-0009), and the Game is re-read because the refusal rolled
    its own transaction back.
    """
    await connection.send(await refusal(connection, exc, ref))
    if not isinstance(exc, games.OutOfTime):
        # Every other refusal leaves the Game exactly as it found it. A
        # `game:finished` refusal in particular must not announce an ending a
        # second time: the frame that *caused* it already did.
        return
    ended = await games.finished_game(connection.session, connection.user.id, exc.game_id)
    if ended is not None:
        await _announce_ending(connection, ended, ref)


async def refusal(
    connection: Connection, exc: games.GameRefused, ref: str | None
) -> protocol.Error:
    """The `error` frame that names why a `game:*` frame was refused.

    The FEN is read here rather than captured when the refusal was raised, and
    read after the refusing transaction rolled back. That is the point: a
    `stale_ply` means somebody else's Move landed, and the Position worth
    sending is the one that includes it. It is `None` for a Game this User is
    not a Player in — the one refusal with no Position to offer.
    """
    fen = await games.current_fen(connection.session, connection.user.id, exc.game_id)
    return protocol.error(refusals.code_for(REFUSAL_CODES, exc), str(exc), ref, fen=fen)


async def handle_move(connection: Connection, message: protocol.GameMoveMessage) -> None:
    """Validate and append one Move, then tell both Players.

    `game:ended` follows `game:move` and never replaces it: the Move that
    delivered the checkmate is still a Move, and the client needs it to paint
    the final Position before the board freezes.
    """
    made = await games.move(
        connection.session,
        connection.user.id,
        message.data.game_id,
        message.data.ply,
        message.data.uci,
    )
    played = protocol.GameMoveOut(
        game_id=made.game.id,
        ply=made.move.ply,
        uci=made.move.uci,
        san=made.move.san,
        fen=made.move.fen_after,
        # Off the Game, which the service has just written them onto, and the
        # Move's own stamp: the Opponent's Clock starts from exactly the
        # instant this Move landed.
        white_ms=made.game.white_ms_remaining,
        black_ms=made.game.black_ms_remaining,
        now=made.move.created_at,
    )
    # Before the frames and not after: the Turn has changed hands, so the
    # deadline has moved, and the new one is as much a consequence of this Move
    # as the Position is. Every database read this handler makes belongs on the
    # near side of the first `send`, so that nothing it still has to do can be
    # overtaken by the next frame to arrive. A Game this Move finished has no
    # deadline left, and `arm_for` disarms it.
    await scheduler.arm_for(connection.session, made.game.id)

    await connection.send(protocol.GameMove(data=played, ref=message.ref))
    await registry.send_to(
        made.game.opponent_of(connection.user.id), protocol.GameMove(data=played)
    )
    await _announce_ending(connection, made.game, message.ref)


async def handle_resign(connection: Connection, message: protocol.GameResignMessage) -> None:
    """Concede the Game, handing the Result to the Opponent."""
    game = await games.resign(connection.session, connection.user.id, message.data.game_id)
    await _announce_ending(connection, game, message.ref)


async def resume_on_connect(connection: Connection, arrived: bool) -> None:
    """Resync this Player into their Game, and tell their Opponent they are back.

    `game:state` goes out whenever a socket opens, including the second tab
    that displaced the first: that socket has no board yet either. The
    `opponent:online` push is gated on `arrived`, because a User opening a
    second tab did not come back from anywhere.
    """
    view = await games.view_for(connection.session, connection.user.id)
    if view is None:
        return
    # Timers die with the process, so a Game in progress may have none — this
    # is where one comes back. Idempotent, so the ordinary case of a second tab
    # on a Game already watched changes nothing.
    await scheduler.arm_for(connection.session, view.game.id)
    await connection.send(protocol.GameState(data=state(view)))
    if arrived:
        await registry.send_to(view.opponent.id, protocol.OpponentOnline(data=connection.user))


async def announce_offline_on_disconnect(connection: Connection) -> None:
    """Tell this Player's Opponent that they have gone.

    A banner and nothing more — ADR-0007. The Game stays in progress, no clock
    is running and nothing is forfeited.

    Failures are logged rather than raised, as with Invites: this runs while a
    connection is being torn down, and the `presence:left` that follows it
    matters more than a banner.
    """
    try:
        opponents = await games.opponents_of(connection.session, connection.user.id)
    except Exception:
        logger.exception("could not find %s's Opponent", connection.user.id)
        return

    for opponent_id in opponents:
        await registry.send_to(opponent_id, protocol.OpponentOffline(data=connection.user))


async def _announce_ending(connection: Connection, game: Game, ref: str | None) -> None:
    """Tell both Players the Game is over, if it is.

    Only the Player who acted gets a `ref`: theirs is the reply to the frame
    they sent, while their Opponent's is unsolicited.
    """
    frame = endings.ended(game)
    if frame is None:
        return
    # Nothing left to wait for. Not required for correctness — a timer that
    # fires on a Finished Game ends nothing — but it frees a task that would
    # otherwise sleep until a deadline that no longer means anything.
    scheduler.disarm(game.id)
    await connection.send(frame.model_copy(update={"ref": ref}))
    await registry.send_to(game.opponent_of(connection.user.id), frame)


def state(view: games.PlayerView) -> protocol.GameStateData:
    """One Player's view of their Game, as a payload.

    Public because `GET /api/games/active` sends the very same shape: a Player
    who reconnected and a Player who refreshed are owed the same answer, and
    `opponent_online` can only be read off the registry, which lives here.
    """
    return protocol.GameStateData(
        game_id=view.game.id,
        fen=view.game.fen,
        ply=view.ply,
        colour=view.colour,
        status=view.game.status,
        result=view.game.result,
        termination=view.game.termination,
        opponent=protocol.User.model_validate(view.opponent),
        opponent_online=view.opponent.id in registry,
        white_ms=view.clock.white_ms,
        black_ms=view.clock.black_ms,
        now=view.clock_at,
    )


HANDLERS: dict[str, Handler] = {
    "game:move": handle_move,
    "game:resign": handle_resign,
}
