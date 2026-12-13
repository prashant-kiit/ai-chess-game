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

A Player going offline does nothing to a Game — ADR-0007, and there is no
"abandoned" Status. Their Clock goes on spending, though, and a Game does end
when one empties: Resignation is no longer the only early exit (ADR-0008).

The Clock is checked **before** the Ply, the Turn and legality, and that order
is the point rather than an accident — ADR-0009. It also means the ending a
Timeout produces has to be committed and only then refused, which is why the
check is its own transaction ahead of the one that appends the Move: a refusal
raised inside a transaction takes the ending down with it.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Colour, Game, GameResult, GameStatus, Move, Termination, User
from app.services import chess_rules, clocks, time_source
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


class OutOfTime(GameRefused):
    """A Clock had already emptied, so this Game ended on time instead.

    Raised at whoever sent the frame, and not only at the Player who ran out:
    the Clock is checked ahead of the Turn (ADR-0009), so an Opponent can be
    the one to discover it. The `game:ended` that follows says who won.
    """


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
    # Both Clocks as of `clock_at`. The instant travels with them because a
    # client is about to count down from these numbers and has to know what
    # they were true at.
    clock: clocks.Clocks
    clock_at: datetime


async def move(
    session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID, ply: int, uci: str
) -> MoveMade:
    """Validate `uci` as `user_id`'s Move, append it, and report the Game.

    One transaction: the Move row, the cached Position, the cached Clocks and
    any Termination are one fact about the Game, and a crash between them would
    leave the log disagreeing with `games.fen`.

    `now` is taken once and used for everything — the Clock the Move is checked
    against, the stamp the Move is written with, and the Clock the next Move
    will be checked against. Reading the time twice would charge the mover for
    the gap between the two readings.
    """
    now = time_source.now()
    await _refuse_unless_in_time(session, user_id, game_id, now)

    async with transaction(session):
        game, colour = await _playing_in(session, game_id, user_id)

        # A fast path, not the guarantee: `uq_moves_game_id_ply` below is what
        # two submissions of the same Ply actually collide on. This spares the
        # database a doomed INSERT in the ordinary case of a client that is
        # simply behind.
        latest, since = await _clock_anchor(session, game)
        if ply != latest + 1:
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

        # `created_at` is written rather than left to the column default: it is
        # the stamp every Clock is measured against, so it comes from the one
        # time source and not from the database's own `now()`, which is
        # transaction-start time — `app/services/time_source.py`.
        appended = Move(
            game_id=game.id,
            ply=ply,
            uci=uci,
            san=applied.san,
            fen_after=applied.fen,
            created_at=now,
        )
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

        # The caches follow the log, in that order — ADR-0003. Both of them:
        # the Position the Move produced, and the time it cost the mover.
        game.fen = applied.fen
        _cache(game, clocks.spend(_cached(game), colour, since, now))
        if applied.ending is not None:
            _finish(game, applied.ending.result, applied.ending.termination)
    return MoveMade(game=game, move=appended)


async def resign(session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID) -> Game:
    """Concede `game_id`, handing the Result to the Opponent.

    Nothing is appended to the log: a Resignation is not a Move, and the
    Position it was conceded in is already the latest `fen`.

    Gated on the Clock first, like a Move — and on the Clock of whoever holds
    the Turn, which may be the Opponent. A Resignation sent after the Opponent
    ran out concedes a Game that was already over: the Clock emptied at an
    instant that had passed before this frame was sent, and the server simply
    had not looked yet. Honouring the Resignation instead would let a Player
    give away a Game they had already won, on the strength of how long the
    server took to notice.
    """
    now = time_source.now()
    await _refuse_unless_in_time(session, user_id, game_id, now)

    async with transaction(session):
        game, _ = await _playing_in(session, game_id, user_id)
        _finish(game, game.won_by(game.opponent_of(user_id)), Termination.RESIGNATION)
    return game


async def time_out(
    session: AsyncSession, game_id: uuid.UUID, now: datetime | None = None
) -> Game | None:
    """End `game_id` on time if its Clock has run out — the Game, or `None`.

    The scheduler's one way in, and idempotent on purpose: a timer and the
    check ahead of the next Move race for the same ending, and whichever
    arrives second must find there is nothing left to do rather than fail.

    `None` is therefore "I ended nothing", which covers a Game that is absent,
    one already Finished — by a Timeout somebody else wrote as much as by a
    checkmate — and one whose side to move still has time. Only a caller
    holding the Game back from this call gets to announce it, so an ending is
    announced exactly once however many timers were watching.

    No `user_id`: a timer acts for nobody, so there is no authorisation to do
    here. Callers that *do* act for a Player check that first.
    """
    now = now or time_source.now()
    async with transaction(session):
        game = await session.get(Game, game_id)
        if game is None or game.status is not GameStatus.IN_PROGRESS:
            return None
        if not await _out_of_time(session, game, now):
            return None
        _time_out_now(game)
    return game


async def deadline_of(session: AsyncSession, game_id: uuid.UUID) -> datetime | None:
    """When the side to move runs out, or `None` for a Game with no deadline.

    `None` covers a Game that is absent or Finished — in neither case is there
    anything left for a timer to wait for.
    """
    game = await session.get(Game, game_id)
    if game is None or game.status is not GameStatus.IN_PROGRESS:
        return None
    _, since = await _clock_anchor(session, game)
    return clocks.deadline(_cached(game), _to_move(game), since)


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
    now = time_source.now()
    ply, since = await _clock_anchor(session, game)
    return PlayerView(
        game=game,
        colour=colour,
        opponent=opponent,
        ply=ply,
        # Spent up to this instant, not as the row last had it: a Player
        # reconnecting mid-Turn is owed the Clock as it stands, and the row is
        # only written when a Move lands.
        clock=_live(game, since, now),
        clock_at=now,
    )


async def current_fen(session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID) -> str | None:
    """The Position the server holds for this Game, for a client that must resync.

    `None` when the Game is not this User's to see, which is the one refusal
    that has no FEN to offer. Read after the refusing transaction has rolled
    back, deliberately: a `stale_ply` means somebody else's Move landed, and
    the FEN worth sending is the one that includes it.
    """
    return await session.scalar(select(Game.fen).where(Game.id == game_id, _is_player(user_id)))


async def finished_game(
    session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID
) -> Game | None:
    """This User's Game, if it has Finished — for announcing an ending late.

    A Timeout refuses the frame that discovered it and ends the Game in the
    same breath (ADR-0009), and the two are reported by separate frames. By the
    time the second one is assembled the refusal has rolled its transaction
    back, so the Game has to be read again. `None` for a Game still In
    Progress, which is every refusal that was not a Timeout.
    """
    game = await session.scalar(select(Game).where(Game.id == game_id, _is_player(user_id)))
    if game is None or game.status is not GameStatus.FINISHED:
        return None
    return game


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


async def _refuse_unless_in_time(
    session: AsyncSession, user_id: uuid.UUID, game_id: uuid.UUID, now: datetime
) -> None:
    """Gate a Player's `game:*` request on the Clock, ending the Game if it is up.

    Its own transaction, ahead of the caller's, because the two outcomes pull in
    opposite directions: the Timeout has to be *committed* and the request has
    to be *refused*, and a refusal raised inside the transaction that wrote the
    ending would roll it straight back. So the row is written here, the block
    commits, and only then is the exception raised.

    The ordering of the three refusals is deliberate. A Game this User is not
    playing is not theirs to know about at all; a Game that was already over is
    over for whatever reason it was over for, and must not be relabelled a
    Timeout; everything else waits behind the Clock — ADR-0009.
    """
    async with transaction(session):
        game, _ = await _playing_in(session, game_id, user_id)
        finished = game.status is not GameStatus.IN_PROGRESS
        timed_out = not finished and await _out_of_time(session, game, now)
        if timed_out:
            _time_out_now(game)

    if finished:
        raise GameFinished("that Game has finished", game_id)
    if timed_out:
        raise OutOfTime("that Game ended on time", game_id)


async def _out_of_time(session: AsyncSession, game: Game, now: datetime) -> bool:
    """Whether the side to move has nothing left on their Clock at `now`."""
    _, since = await _clock_anchor(session, game)
    return not clocks.has_time(_cached(game), _to_move(game), since, now)


def _time_out_now(game: Game) -> None:
    """End a Game whose side to move has run out, Opponent winning.

    The emptied Clock is written as well as the Result, and it reads zero —
    not however far past the deadline the server got round to noticing, which
    is an accident of scheduling and nobody's business.

    Who won is asked of the Game in the same words `resign` asks it, rather
    than worked out from the Colour again: one Player loses, and which Player a
    Colour is remains the model's question to answer.
    """
    loser = game.player_of(_to_move(game))
    _cache(game, _cached(game).emptied(_to_move(game)))
    _finish(game, game.won_by(game.opponent_of(loser)), Termination.TIMEOUT)


def _to_move(game: Game) -> Colour:
    """Whose Turn it is, read off the Position as every other rule reads it."""
    return chess_rules.position(game.fen).turn


def _cached(game: Game) -> clocks.Clocks:
    """The Clocks as the row has them, which is as of the last Move."""
    return clocks.Clocks(white_ms=game.white_ms_remaining, black_ms=game.black_ms_remaining)


def _cache(game: Game, spent: clocks.Clocks) -> None:
    """Write both Clocks back onto the Game."""
    game.white_ms_remaining = spent.white_ms
    game.black_ms_remaining = spent.black_ms


def _live(game: Game, since: datetime, now: datetime) -> clocks.Clocks:
    """The Clocks as of `now`, charging the side to move for the open gap."""
    return clocks.spend(_cached(game), _to_move(game), since, now)


async def _clock_anchor(session: AsyncSession, game: Game) -> tuple[int, datetime]:
    """The highest Ply in this Game's log, and the instant the Turn began.

    One query for two facts because they come off the same rows and every
    caller needs both: the next Ply to be written, and the stamp the side to
    move has been spending since. Before the first Move that stamp is the
    Game's own — White's Clock starts when the Game does (ADR-0008).
    """
    latest = (
        await session.execute(
            select(func.max(Move.ply), func.max(Move.created_at)).where(Move.game_id == game.id)
        )
    ).one()
    ply, last_played = latest
    return ply or 0, last_played or game.created_at


def _finish(game: Game, result: GameResult, termination: Termination) -> None:
    """End a Game. Status, Result and Termination are written together.

    Together because a `finished` Game with no Result is a Game the UI cannot
    describe, and `spec.md#schema` has `result` set only when `finished`.
    """
    game.status = GameStatus.FINISHED
    game.result = result
    game.termination = termination
    game.ended_at = time_source.now()
