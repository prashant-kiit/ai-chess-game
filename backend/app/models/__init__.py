"""SQLAlchemy models, one module per table.

Importing this package registers every table on `Base.metadata`, which is what
Alembic autogenerate compares against the database.
"""

from app.models.base import Base
from app.models.game import INITIAL_FEN, Colour, Game, GameResult, GameStatus, Termination
from app.models.invite import Invite, InviteStatus
from app.models.move import Move
from app.models.user import User

__all__ = [
    "INITIAL_FEN",
    "Base",
    "Colour",
    "Game",
    "GameResult",
    "GameStatus",
    "Invite",
    "InviteStatus",
    "Move",
    "Termination",
    "User",
]
