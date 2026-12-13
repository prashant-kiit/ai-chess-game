import enum
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import FEN_LENGTH, Base, CreatedAt, UuidPrimaryKey, pg_enum

# The standard starting Position, which is the `fen` every Game begins at.
INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


class GameStatus(enum.StrEnum):
    IN_PROGRESS = "in_progress"
    FINISHED = "finished"


class Colour(enum.StrEnum):
    """Which side of a Game a Player takes — GLOSSARY.md, *Colour*.

    No column holds one: a Player's Colour is which of `white_player_id` and
    `black_player_id` names them, and whose Turn it is lives inside the FEN.
    It is an enum all the same, because `game:state` tells a Player their
    Colour and the server compares it against the side to move on every Move.
    """

    WHITE = "white"
    BLACK = "black"


class GameResult(enum.StrEnum):
    """How a Game ended for its Players. Set only once the Game is finished."""

    WHITE_WON = "white_won"
    BLACK_WON = "black_won"
    DRAW = "draw"


class Termination(enum.StrEnum):
    """What produced a Game's Result.

    TIMEOUT is the one member no Position and no Player produces: a Clock
    reaching zero is the absence of a Move, so it is written by a timer or by
    the check that runs ahead of the next Move — ADR-0008.
    """

    CHECKMATE = "checkmate"
    STALEMATE = "stalemate"
    RESIGNATION = "resignation"
    TIMEOUT = "timeout"
    INSUFFICIENT_MATERIAL = "insufficient_material"
    FIFTY_MOVE = "fifty_move"


class Game(UuidPrimaryKey, CreatedAt, Base):
    """One contest of chess between exactly two Players.

    Nothing deletes a Game or a User, so every foreign key here is RESTRICT:
    an accidental delete should fail loudly rather than take history with it.
    """

    __tablename__ = "games"

    white_player_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    black_player_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Denormalised cache of the latest moves.fen_after. The Move log wins any
    # disagreement — see docs/adr/0003-append-only-move-log.md.
    fen: Mapped[str] = mapped_column(String(FEN_LENGTH), nullable=False)
    # The two Clocks, cached. A cache in exactly the sense `fen` above is one:
    # `app/services/clocks.py` can replay both from the Move log, and the log
    # wins any disagreement (ADR-0003). Written in the same transaction as the
    # Move that spent the time.
    white_ms_remaining: Mapped[int] = mapped_column(Integer, nullable=False)
    black_ms_remaining: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[GameStatus] = mapped_column(
        pg_enum(GameStatus, "game_status"), nullable=False, default=GameStatus.IN_PROGRESS
    )
    result: Mapped[GameResult | None] = mapped_column(
        pg_enum(GameResult, "game_result"), nullable=True
    )
    termination: Mapped[Termination | None] = mapped_column(
        pg_enum(Termination, "game_termination"), nullable=True
    )
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    def colour_of(self, user_id: uuid.UUID) -> Colour | None:
        """Which side this User plays, or `None` if they are not in this Game.

        `None` rather than an exception: "are you a Player here?" and "which
        Colour are you?" are the same question asked of the same two columns,
        and every caller has to answer the first one first.
        """
        if user_id == self.white_player_id:
            return Colour.WHITE
        if user_id == self.black_player_id:
            return Colour.BLACK
        return None

    def player_of(self, colour: Colour) -> uuid.UUID:
        """Which User plays this side — `colour_of` asked the other way round.

        The pair of them are the whole of what a Colour means in this schema:
        a Player's Colour is which of the two columns names them.
        """
        return self.white_player_id if colour is Colour.WHITE else self.black_player_id

    def opponent_of(self, user_id: uuid.UUID) -> uuid.UUID:
        """The other Player — GLOSSARY.md, *Opponent*.

        Every mutation is made by one of the two and has to reach the other.
        Call `colour_of` first: this assumes `user_id` is one of them.
        """
        return self.black_player_id if user_id == self.white_player_id else self.white_player_id

    def won_by(self, user_id: uuid.UUID) -> GameResult:
        """The Result in which this Player is the winner.

        Resignation's half of the rules: the rules decide who a checkmate
        favours, and this decides who a concession does.
        """
        return GameResult.WHITE_WON if user_id == self.white_player_id else GameResult.BLACK_WON
