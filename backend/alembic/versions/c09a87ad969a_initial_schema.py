"""initial schema

Revision ID: c09a87ad969a
Revises:
Create Date: 2026-12-08 22:48:54.730962

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c09a87ad969a"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Native Postgres enums. CREATE TABLE creates them implicitly, but DROP TABLE
# does not drop them, so downgrade has to.
INVITE_STATUS = sa.Enum("pending", "accepted", "rejected", "cancelled", name="invite_status")
GAME_STATUS = sa.Enum("in_progress", "finished", name="game_status")
GAME_RESULT = sa.Enum("white_won", "black_won", "draw", name="game_result")
GAME_TERMINATION = sa.Enum(
    "checkmate",
    "stalemate",
    "resignation",
    "insufficient_material",
    "fifty_move",
    name="game_termination",
)


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "users",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("username", sa.String(length=20), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
    )
    # Usernames are unique case-insensitively.
    op.create_index(
        "uq_users_username_lower",
        "users",
        [sa.literal_column("lower(username)")],
        unique=True,
    )

    op.create_table(
        "games",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("white_player_id", sa.UUID(), nullable=False),
        sa.Column("black_player_id", sa.UUID(), nullable=False),
        sa.Column("fen", sa.String(length=100), nullable=False),
        sa.Column("status", GAME_STATUS, nullable=False),
        sa.Column("result", GAME_RESULT, nullable=True),
        sa.Column("termination", GAME_TERMINATION, nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["black_player_id"],
            ["users.id"],
            name=op.f("fk_games_black_player_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["white_player_id"],
            ["users.id"],
            name=op.f("fk_games_white_player_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_games")),
    )
    op.create_index(op.f("ix_games_black_player_id"), "games", ["black_player_id"], unique=False)
    op.create_index(op.f("ix_games_white_player_id"), "games", ["white_player_id"], unique=False)

    op.create_table(
        "invites",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("inviter_id", sa.UUID(), nullable=False),
        sa.Column("invitee_id", sa.UUID(), nullable=False),
        sa.Column("status", INVITE_STATUS, nullable=False),
        sa.Column("game_id", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["game_id"], ["games.id"], name=op.f("fk_invites_game_id_games"), ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["invitee_id"],
            ["users.id"],
            name=op.f("fk_invites_invitee_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["inviter_id"],
            ["users.id"],
            name=op.f("fk_invites_inviter_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invites")),
    )
    op.create_index(op.f("ix_invites_invitee_id"), "invites", ["invitee_id"], unique=False)
    op.create_index(op.f("ix_invites_inviter_id"), "invites", ["inviter_id"], unique=False)
    # No duplicate live Invites for the same ordered pair.
    op.create_index(
        "uq_invites_pending_pair",
        "invites",
        ["inviter_id", "invitee_id"],
        unique=True,
        postgresql_where="status = 'pending'",
    )

    op.create_table(
        "moves",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("game_id", sa.UUID(), nullable=False),
        sa.Column("ply", sa.Integer(), nullable=False),
        sa.Column("uci", sa.String(length=10), nullable=False),
        sa.Column("san", sa.String(length=16), nullable=False),
        sa.Column("fen_after", sa.String(length=100), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["game_id"], ["games.id"], name=op.f("fk_moves_game_id_games"), ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_moves")),
        # The optimistic concurrency guard, not a hygiene index.
        # See docs/adr/0003-append-only-move-log.md.
        sa.UniqueConstraint("game_id", "ply", name="uq_moves_game_id_ply"),
    )
    op.create_index(op.f("ix_moves_game_id"), "moves", ["game_id"], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f("ix_moves_game_id"), table_name="moves")
    op.drop_table("moves")
    op.drop_index(
        "uq_invites_pending_pair", table_name="invites", postgresql_where="status = 'pending'"
    )
    op.drop_index(op.f("ix_invites_inviter_id"), table_name="invites")
    op.drop_index(op.f("ix_invites_invitee_id"), table_name="invites")
    op.drop_table("invites")
    op.drop_index(op.f("ix_games_white_player_id"), table_name="games")
    op.drop_index(op.f("ix_games_black_player_id"), table_name="games")
    op.drop_table("games")
    op.drop_index("uq_users_username_lower", table_name="users")
    op.drop_table("users")

    bind = op.get_bind()
    for pg_enum in (INVITE_STATUS, GAME_TERMINATION, GAME_RESULT, GAME_STATUS):
        pg_enum.drop(bind)
