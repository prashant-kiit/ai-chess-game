"""A Game in progress: Moves, Terminations and Resignation.

The server is the sole authority on the rules (ADR-0002) and the Move log is
the source of truth for the Game (ADR-0003). Three consequences shape the code:

- **The client's Position is never an input.** `game:move` carries no FEN at
  all. Every Move is validated against the Position this module derives from
  its own rows, so a modified client cannot play an illegal Move, move its
  Opponent's pieces, or play out of Turn.
- `UNIQUE (game_id, ply)` is the concurrency guard, not the Ply comparison. The
  comparison is a fast path that spares the database a doomed INSERT; the
  constraint is what actually makes a double submission lose.
- Nothing here touches a socket, and nothing here knows an `error` code. Each
  function returns the rows it changed or raises a named refusal, and
  `app/ws/games.py` turns those into frames.

A Player going offline does nothing to a Game — ADR-0007. There is no timeout
here, no auto-forfeit and no "abandoned" Status. Resignation is the only early
exit, and it is a deliberate act.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Colour, Game, GameResult, GameStatus, Move, Termination, User
from app.services import chess_rules
from app.services.transaction import transaction

# The optimistic concurrency guard from ADR-0003, and the Postgres class of the
# error it raises. Named so the catch below can tell it from a server fault.
PLY_CONSTRAINT = "uq_moves_game_id_ply"
UNIQUE_VIOLATION = "23505"


class GameRefused(Exception):
    """A `game:*` request the server will not serve.

    One subclass per rule, so `app/ws/games.py` can map each to the code the
    client branches on without this module knowing the protocol.

    Carries the Game it is about. Every refusal is answered with the server's
    authoritative FEN so a client that got out of step can resync rather than
    guess, and that FEN has to be read *after* this refusal rolled its
    transaction back — by which time the only thing left to look it up by is
    what the exception brought with it.
    """

    def __init__(self, message: str, game_id: uuid.UUID) -> None:
        super().__init__(message)
        self.game_id = game_id


class GameNotFound(GameRefused):
    """No such Game, or not one this User is a Player in.

    Not a Player is reported as missing rather than forbidden, as an Invite
    addressed to somebody else is: it is not a Game this User has any business
    knowing exists.
    """


class GameFinished(GameRefused):
    """The Game has ended. The board is frozen — GLOSSARY.md, *Finished*."""


class StalePly(GameRefused):
    """That Ply is not the next one. A duplicate or a client left behind."""


class NotYourTurn(GameRefused):
    """The Position has the other Colour to move."""


class IllegalMove(GameRefused):
    """The rules do not allow that Move in this Position."""


@dataclass(frozen=True)
class MoveMade:
    """One Ply, appended — and the Game as it now stands.

    `game.status` says whether that Move also ended it, so there is no separate
    flag to keep in step with the row.
    """

    game: Game
    move: Move


@dataclass(frozen=True)
class PlayerView:
    """Everything one Player needs to draw a Game they are looking at.

    Assembled per Player, not per Game: `colour` and `opponent` are relative to
    whoever asked, which is what makes one frame serve both of them.
    """

    game: Game
    colour: Colour
    opponent: User
    ply: int


async def move(
    session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID, ply: int, uci: str
) -> MoveMade:
    """Validate `uci` as `user_id`'s Move, append it, and report the Game.

    One transaction: the Move row, the cached Position and any Termination are
    one fact about the Game, and a crash between them would leave the log
    disagreeing with `games.fen`.
    """
    async with transaction(session):
        game, colour = await _playing_in(session, game_id, user_id)

        if game.status is not GameStatus.IN_PROGRESS:
            raise GameFinished("that Game has finished", game_id)

        # A fast path, not the guarantee: `uq_moves_game_id_ply` below is what
        # two submissions of the same Ply actually collide on. This spares the
        # database a doomed INSERT in the ordinary case of a client that is
        # simply behind.
        if ply != await _current_ply(session, game_id) + 1:
            raise StalePly(f"ply {ply} is not the next one", game_id)

        # The Position, derived from the server's own log — never from the
        # client, which does not even send one (ADR-0002).
        position = chess_rules.position(game.fen)
        if position.turn is not colour:
            raise NotYourTurn(f"it is {position.turn} to move", game_id)

        try:
            applied = position.play(uci)
        except chess_rules.IllegalMove as exc:
            raise IllegalMove(str(exc), game_id) from exc

        appended = Move(game_id=game.id, ply=ply, uci=uci, san=applied.san, fen_after=applied.fen)
        session.add(appended)
        try:
            await session.flush()
        except IntegrityError as exc:
            # `uq_moves_game_id_ply` is the guard that counts: two submissions
            # of the same Ply both pass the comparison above and exactly one of
            # them lands here (ADR-0003).
            #
            # Narrowed to that one constraint on purpose. Any other integrity
            # failure on this flush is a server fault, and reporting it as a
            # stale Ply would tell the client to resync over a bug.
            #
            # Not covered by a test, and not dead: reaching it needs two Moves
            # for the same Colour in flight at once, which the protocol makes
            # hard — one Colour has one socket and its frames are served in
            # order. Verified by hand, with the comparison above and the Turn
            # check disabled, to return `stale_ply` and leave the session able
            # to read the authoritative FEN back afterwards.
            if not _is_duplicate_ply(exc):
                raise
            raise StalePly(f"ply {ply} has already been played", game_id) from exc

        # The cache follows the log, in that order — ADR-0003.
        game.fen = applied.fen
        if applied.ending is not None:
            _finish(game, applied.ending.result, applied.ending.termination)
    return MoveMade(game=game, move=appended)


async def resign(session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID) -> Game:
    """Concede `game_id`, handing the Result to the Opponent.

    The only way a Player leaves a Game early — GLOSSARY.md, *Resignation*.
    Nothing is appended to the log: a Resignation is not a Move, and the
    Position it was conceded in is already the latest `fen`.
    """
    async with transaction(session):
        game, _ = await _playing_in(session, game_id, user_id)
        if game.status is not GameStatus.IN_PROGRESS:
            raise GameFinished("that Game has finished", game_id)
        _finish(game, game.won_by(game.opponent_of(user_id)), Termination.RESIGNATION)
    return game


async def view_for(session: AsyncSession, user_id: uuid.UUID) -> PlayerView | None:
    """This User's Game in progress as they see it, or `None` if they have none.

    Behind both `game:state` and `GET /api/games/active`, so a Player who
    reconnects and a Player who refreshed are told the same thing.
    """
    game = await session.scalar(_playing(user_id))
    if game is None:
        return None

    colour = game.colour_of(user_id)
    if colour is None:
        # Unreachable: `_playing` selects on the same two columns `colour_of`
        # reads. Narrowing the type rather than asserting a comment's worth.
        raise GameNotFound("no such Game", game.id)

    opponent_id = game.opponent_of(user_id)
    opponent = await session.get(User, opponent_id)
    if opponent is None:
        # Nothing deletes a User and every foreign key to `users` is RESTRICT,
        # so this is a broken invariant rather than anything a client did.
        raise LookupError(f"no users row for {opponent_id}")
    return PlayerView(
        game=game,
        colour=colour,
        opponent=opponent,
        ply=await _current_ply(session, game.id),
    )


async def current_fen(session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID) -> str | None:
    """The Position the server holds for this Game, for a client that must resync.

    `None` when the Game is not this User's to see, which is the one refusal
    that has no FEN to offer. Read after the refusing transaction has rolled
    back, deliberately: a `stale_ply` means somebody else's Move landed, and
    the FEN worth sending is the one that includes it.
    """
    return await session.scalar(select(Game.fen).where(Game.id == game_id, _is_player(user_id)))


async def opponents_of(session: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    """Who to tell that this User's presence changed.

    A list, though the one-Game-per-User rule means it holds at most one: the
    rule has no database constraint behind it (`spec.md#scope`), and a presence
    announcement is not the place to start failing if it is ever broken.
    """
    games = await session.scalars(_playing(user_id))
    return [game.opponent_of(user_id) for game in games]


def _playing(user_id: uuid.UUID) -> Select[Game]:
    """The Games this User is a Player in that are still In Progress.

    At most one, by `spec.md#scope` — but that rule has no database constraint
    behind it, so this is written as a query and not as a scalar look-up.
    """
    return select(Game).where(_is_player(user_id), Game.status == GameStatus.IN_PROGRESS)


def _is_duplicate_ply(exc: IntegrityError) -> bool:
    """Whether this is `uq_moves_game_id_ply` and not some other constraint.

    Read off the driver's own error rather than by matching the message text:
    asyncpg raises `UniqueViolationError` carrying the constraint name, and
    `IntegrityError` covers every other integrity failure as well.
    """
    original = getattr(exc, "orig", None)
    return (
        getattr(original, "sqlstate", None) == UNIQUE_VIOLATION
        and getattr(original, "constraint_name", None) == PLY_CONSTRAINT
    )


def _is_player(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Games this User is one of the two Players in."""
    return (Game.white_player_id == user_id) | (Game.black_player_id == user_id)


async def _playing_in(
    session: AsyncSession, game_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[Game, Colour]:
    """The Game `user_id` plays in and the Colour they play, whatever its Status.

    The two together because they are one question asked of the same two
    columns: a Game this User is not in is a Game they have no Colour in, and
    both callers need the answer before they can do anything else.
    """
    game = await session.get(Game, game_id)
    colour = game.colour_of(user_id) if game is not None else None
    if game is None or colour is None:
        raise GameNotFound("no such Game", game_id)
    return game, colour


async def _current_ply(session: AsyncSession, game_id: uuid.UUID) -> int:
    """The highest Ply in this Game's log, or zero before its first Move.

    Read from `moves` and not from a counter on `games`: the log is the source
    of truth, so the next Ply is a fact about it (ADR-0003).
    """
    highest = await session.scalar(select(func.max(Move.ply)).where(Move.game_id == game_id))
    return highest or 0


def _finish(game: Game, result: GameResult, termination: Termination) -> None:
    """End a Game. Status, Result and Termination are written together.

    Together because a `finished` Game with no Result is a Game the UI cannot
    describe, and `spec.md#schema` has `result` set only when `finished`.
    """
    game.status = GameStatus.FINISHED
    game.result = result
    game.termination = termination
    game.ended_at = datetime.now(UTC)
