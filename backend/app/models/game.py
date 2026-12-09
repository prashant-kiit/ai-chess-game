import enum
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import FEN_LENGTH, Base, CreatedAt, UuidPrimaryKey, pg_enum

# The standard starting Position, which is the `fen` every Game begins at.
INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


class GameStatus(enum.StrEnum):
    IN_PROGRESS = "in_progress"
    FINISHED = "finished"


class GameResult(enum.StrEnum):
    """How a Game ended for its Players. Set only once the Game is finished."""

    WHITE_WON = "white_won"
    BLACK_WON = "black_won"
    DRAW = "draw"


class Termination(enum.StrEnum):
    """What produced a Game's Result."""

    CHECKMATE = "checkmate"
    STALEMATE = "stalemate"
    RESIGNATION = "resignation"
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
