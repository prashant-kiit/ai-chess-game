from sqlalchemy import Index, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, CreatedAt, UuidPrimaryKey

# Issue 03 enforces 3–20 characters; the column agrees rather than hiding a
# wider limit behind it.
USERNAME_MAX_LENGTH = 20


class User(UuidPrimaryKey, CreatedAt, Base):
    """A person with an account, identified by a unique username."""

    __tablename__ = "users"

    username: Mapped[str] = mapped_column(String(USERNAME_MAX_LENGTH), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)


# Usernames are unique case-insensitively, so the uniqueness lives on
# lower(username) rather than on the column itself.
Index("uq_users_username_lower", func.lower(User.username), unique=True)
