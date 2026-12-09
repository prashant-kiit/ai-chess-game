import enum
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, CreatedAt, UuidPrimaryKey, pg_enum
from app.models.user import User


class InviteStatus(enum.StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    CANCELLED = "cancelled"


class Invite(UuidPrimaryKey, CreatedAt, Base):
    """One User's standing offer to play a Game against another User."""

    __tablename__ = "invites"
    __table_args__ = (
        # One live Invite per ordered pair. Resolved Invites are exempt, so the
        # same pair can invite each other again.
        Index(
            "uq_invites_pending_pair",
            "inviter_id",
            "invitee_id",
            unique=True,
            postgresql_where="status = 'pending'",
        ),
    )

    inviter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    invitee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    status: Mapped[InviteStatus] = mapped_column(
        pg_enum(InviteStatus, "invite_status"), nullable=False, default=InviteStatus.PENDING
    )
    # Set when the Invite is accepted; a Game exists only from that moment on.
    # See docs/adr/0006-a-game-exists-only-once-an-invite-is-accepted.md.
    game_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("games.id", ondelete="RESTRICT"), nullable=True
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Both Users, because every Invite frame names them: the bell renders the
    # Inviter's username and a cancellation toast names the Invitee.
    # `raise_on_sql` so a query that forgot to load them fails here rather than
    # issuing one extra SELECT per Invite from inside a fan-out loop.
    inviter: Mapped[User] = relationship(foreign_keys=[inviter_id], lazy="raise_on_sql")
    invitee: Mapped[User] = relationship(foreign_keys=[invitee_id], lazy="raise_on_sql")

    def other_party(self, user_id: uuid.UUID) -> uuid.UUID:
        """Whichever of the two Users is not `user_id`.

        Every transition is made by one of the two and has to reach the other,
        and which of them is which depends on the transition.
        """
        return self.invitee_id if self.inviter_id == user_id else self.inviter_id
