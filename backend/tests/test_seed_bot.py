"""Seeding the Bot's User — `scripts/seed_bot.py`.

Two seams, per issue 01:

- `seed_bot()`, the script's one public function, for what it does to the row
  and what it refuses;
- `POST /api/auth/login`, to prove the hash it stores is one the login path
  accepts. That is the drift the issue warns about: a parallel bcrypt call
  would leave a User who cannot log in and a script that said it worked.

`conftest` reserves `db_session` for building fixture data rather than for
tests to assert against, and `count_named` below is a deliberate exception:
"running it twice must not create a second row" is a claim about the table, and
no public interface exposes the row count. Nothing else here reads the session.
"""

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User
from app.services.auth import InvalidRegistration
from scripts.seed_bot import seed_bot

USERNAME = "bot"
PASSWORD = "bot-password-change-me"


async def count_named(session: AsyncSession, username: str) -> int:
    return await session.scalar(
        select(func.count()).select_from(User).where(func.lower(User.username) == username.lower())
    )


async def test_seeds_the_user_on_a_fresh_database(db_session: AsyncSession) -> None:
    message = await seed_bot(db_session, USERNAME, PASSWORD)

    assert message == f"seeded bot user '{USERNAME}'"
    assert await count_named(db_session, USERNAME) == 1


async def test_a_second_run_updates_the_password_and_leaves_one_row(
    db_session: AsyncSession,
) -> None:
    await seed_bot(db_session, USERNAME, PASSWORD)

    message = await seed_bot(db_session, USERNAME, "a-rotated-password")

    assert message == f"updated password for '{USERNAME}'"
    assert await count_named(db_session, USERNAME) == 1


async def test_a_different_case_is_the_same_user(db_session: AsyncSession) -> None:
    """The unique index is on `lower(username)`, so the existence check must be too."""
    await seed_bot(db_session, "bot", PASSWORD)

    message = await seed_bot(db_session, "BOT", PASSWORD)

    # Named as it is stored, not as it was typed: there is only the one row.
    assert message == "updated password for 'bot'"
    assert await count_named(db_session, "bot") == 1


async def test_the_seeded_user_can_log_in(db_session: AsyncSession, client: AsyncClient) -> None:
    """The point of hashing with `app.security.hash_password` and nothing else."""
    await seed_bot(db_session, USERNAME, PASSWORD)

    response = await client.post(
        "/api/auth/login", json={"username": USERNAME, "password": PASSWORD}
    )

    assert response.status_code == 200
    assert response.json()["access_token"]


async def test_a_rotated_password_replaces_the_old_one(
    db_session: AsyncSession, client: AsyncClient
) -> None:
    await seed_bot(db_session, USERNAME, PASSWORD)
    await seed_bot(db_session, USERNAME, "a-rotated-password")

    async def log_in(password: str) -> int:
        response = await client.post(
            "/api/auth/login", json={"username": USERNAME, "password": password}
        )
        return response.status_code

    assert await log_in("a-rotated-password") == 200
    assert await log_in(PASSWORD) == 401


@pytest.mark.parametrize(
    "username",
    ["ab", "a" * 21, "has a space", "hás-accents", "bot\n"],
)
async def test_refuses_a_username_registration_would_refuse(
    db_session: AsyncSession, username: str
) -> None:
    """A seeded User the app would never have allowed is not worth having.

    `"bot\n"` is in the list because `USERNAME_PATTERN` is matched with
    `fullmatch` for exactly this reason, and because `main()` hands the
    environment's value over unstripped — so this is the whole entry point's
    guarantee, not just this function's.
    """
    with pytest.raises(InvalidRegistration):
        await seed_bot(db_session, username, PASSWORD)

    assert await count_named(db_session, username) == 0


async def test_refuses_a_password_registration_would_refuse(db_session: AsyncSession) -> None:
    with pytest.raises(InvalidRegistration):
        await seed_bot(db_session, USERNAME, "short")

    assert await count_named(db_session, USERNAME) == 0
