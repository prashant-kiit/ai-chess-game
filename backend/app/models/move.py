import uuid

from sqlalchemy import ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import FEN_LENGTH, Base, CreatedAt, UuidPrimaryKey


class Move(UuidPrimaryKey, CreatedAt, Base):
    """One Player's legal action, one row per Ply.

    Append only: nothing in this codebase UPDATEs or DELETEs a Move. The log is
    the source of truth for a Game — see
    docs/adr/0003-append-only-move-log.md — so `game_id` is RESTRICT, not
    CASCADE: deleting a Game must not quietly erase how it was played.
    """

    __tablename__ = "moves"
    __table_args__ = (
        # NOT a hygiene index. This is the optimistic concurrency guard: a
        # client sends the Ply it believes it is writing and the database
        # rejects double submissions, stale clients and out-of-Turn Moves with
        # one constraint. Do not drop it.
        UniqueConstraint("game_id", "ply", name="uq_moves_game_id_ply"),
    )

    game_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("games.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Ordinal position of the Move within its Game, counting from one.
    ply: Mapped[int] = mapped_column(Integer, nullable=False)
    uci: Mapped[str] = mapped_column(String(10), nullable=False)
    san: Mapped[str] = mapped_column(String(16), nullable=False)
    fen_after: Mapped[str] = mapped_column(String(FEN_LENGTH), nullable=False)
