"""Guards the fixture contract every later ticket builds on.

Both runs insert the *same* username and commit. The second can only succeed
if the first was rolled back on teardown, because `lower(username)` is unique —
so a leak fails here rather than as a confusing failure in a later ticket.
"""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import GameStatus
from tests.conftest import GameFactory, UserFactory

SHARED_USERNAME = "rollback-canary"


@pytest.mark.parametrize("run", [1, 2])
async def test_each_test_starts_from_an_empty_database(
    run: int,
    db_session: AsyncSession,
    user_factory: UserFactory,
    game_factory: GameFactory,
) -> None:
    white = await user_factory(username=SHARED_USERNAME)
    game = await game_factory(white=white)
    # Commit, so the savepoint join mode is exercised and not just the flush.
    await db_session.commit()

    assert game.status is GameStatus.IN_PROGRESS
    assert game.white_player_id == white.id
    assert game.black_player_id != white.id
