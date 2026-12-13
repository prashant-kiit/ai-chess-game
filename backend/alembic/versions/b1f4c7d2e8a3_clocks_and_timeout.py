"""clocks and the timeout termination

Revision ID: b1f4c7d2e8a3
Revises: c09a87ad969a
Create Date: 2026-12-13 00:00:00.000000

Every Game is played on a Clock — ADR-0008. Two cached columns per Game and one
more Termination.

The columns are added with a server default so that every Game already In
Progress is backfilled with a full Clock each, rather than having its Clocks
back-computed from a Move log that was played without one. The default is then
dropped: `APP_GAME_MINUTES` is the setting that decides what a new Game's
Clocks start at, and a number frozen into a migration would go on contradicting
it.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b1f4c7d2e8a3"
down_revision: str | Sequence[str] | None = "c09a87ad969a"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The default at the time of writing: thirty minutes. Only ever used to
# backfill rows that predate clocks.
BACKFILL_MS = 30 * 60 * 1000

TERMINATIONS = ("checkmate", "stalemate", "resignation", "insufficient_material", "fifty_move")


def upgrade() -> None:
    """Upgrade schema."""
    for column in ("white_ms_remaining", "black_ms_remaining"):
        op.add_column(
            "games",
            sa.Column(
                column,
                sa.Integer(),
                nullable=False,
                server_default=sa.text(str(BACKFILL_MS)),
            ),
        )
        op.alter_column("games", column, server_default=None)

    # Postgres 12 and later allow this inside a transaction, so long as the new
    # value is not also *used* in it. Nothing here writes a Termination.
    op.execute("ALTER TYPE game_termination ADD VALUE IF NOT EXISTS 'timeout'")


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("games", "black_ms_remaining")
    op.drop_column("games", "white_ms_remaining")

    # An enum value cannot be dropped, so the type is rebuilt without it. Any
    # Game that ended on time is rewritten as a Resignation, which is the
    # nearest thing the old vocabulary has to "this Player lost without being
    # mated" — the alternative is a column the new type cannot hold.
    op.execute("UPDATE games SET termination = 'resignation' WHERE termination = 'timeout'")
    op.execute("ALTER TYPE game_termination RENAME TO game_termination_old")
    sa.Enum(*TERMINATIONS, name="game_termination").create(op.get_bind())
    op.execute(
        "ALTER TABLE games ALTER COLUMN termination "
        "TYPE game_termination USING termination::text::game_termination"
    )
    op.execute("DROP TYPE game_termination_old")
