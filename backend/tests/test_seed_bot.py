"""Seeding the Bots' Users — `scripts/seed_bot.py`.

Three seams:

- `seed_bot()`, the script's one public function, for what it does to the row
  and what it refuses;
- `bot_credentials()`, which turns the `BOT_*` block into the two Parts'
  credentials, for the rename and the refusals it makes before any write;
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
from scripts.seed_bot import bot_credentials, seed_bot

USERNAME = "bot"
PASSWORD = "bot-password-change-me"

MIGRATED = {
    "CANDIDATE_BOT_USERNAME": "candidate-bot",
    "CANDIDATE_BOT_PASSWORD": "candidate-password",
    "BASELINE_BOT_USERNAME": "baseline-bot",
    "BASELINE_BOT_PASSWORD": "baseline-password",
}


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


async def test_seeds_both_parts_users_in_one_run(db_session: AsyncSession) -> None:
    """One `make seed-bot`, two Users: a second command is a setup step you
    forget once and then debug as a login failure."""
    for username, password in bot_credentials(MIGRATED):
        await seed_bot(db_session, username, password)

    assert await count_named(db_session, "candidate-bot") == 1
    assert await count_named(db_session, "baseline-bot") == 1


async def test_a_second_run_repasswords_both_and_creates_neither(
    db_session: AsyncSession,
) -> None:
    credentials = bot_credentials(MIGRATED)
    for username, password in credentials:
        await seed_bot(db_session, username, password)

    messages = [
        await seed_bot(db_session, username, password) for username, password in credentials
    ]

    assert messages == [
        "updated password for 'candidate-bot'",
        "updated password for 'baseline-bot'",
    ]
    assert await count_named(db_session, "candidate-bot") == 1
    assert await count_named(db_session, "baseline-bot") == 1


def test_the_candidate_is_seeded_first() -> None:
    assert bot_credentials(MIGRATED) == [
        ("candidate-bot", "candidate-password"),
        ("baseline-bot", "baseline-password"),
    ]


def test_neither_value_is_stripped() -> None:
    """The same block configures the Bot's login, so a trailing space that
    seeded one name and logged in with another is worse than a refusal.

    `check_username` refuses the whitespace loudly instead — see
    `test_refuses_a_username_registration_would_refuse`.
    """
    env = {**MIGRATED, "BASELINE_BOT_USERNAME": "baseline-bot "}

    assert bot_credentials(env)[1][0] == "baseline-bot "


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("BOT_USERNAME", "CANDIDATE_BOT_USERNAME"),
        ("BOT_PASSWORD", "CANDIDATE_BOT_PASSWORD"),
    ],
)
def test_an_unmigrated_env_names_the_rename_not_the_absence(old: str, new: str) -> None:
    """The most likely state of an existing `.env` after this lands. The
    message reads the same as the Bot's own, which is the point."""
    env = {key: value for key, value in MIGRATED.items() if key != new}
    env[old] = "bot"

    with pytest.raises(SystemExit, match=f"{old} was renamed to {new} — see .env.example"):
        bot_credentials(env)


@pytest.mark.parametrize("old", ["BOT_USERNAME", "BOT_PASSWORD"])
def test_an_empty_pre_rename_key_is_not_a_rename(old: str) -> None:
    """docker-compose.yml passes the pre-rename keys through as `${BOT_USERNAME:-}`,
    so inside the backend container they are always present and usually empty. A
    migrated `.env` must seed anyway, or `make seed-bot` can never succeed."""
    env = {**MIGRATED, old: ""}

    assert bot_credentials(env) == [
        (MIGRATED["CANDIDATE_BOT_USERNAME"], MIGRATED["CANDIDATE_BOT_PASSWORD"]),
        (MIGRATED["BASELINE_BOT_USERNAME"], MIGRATED["BASELINE_BOT_PASSWORD"]),
    ]


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("BOT_USERNAME", "CANDIDATE_BOT_USERNAME"),
        ("BOT_PASSWORD", "CANDIDATE_BOT_PASSWORD"),
    ],
)
def test_an_empty_new_key_beside_a_set_old_one_is_still_a_rename(old: str, new: str) -> None:
    """Half-migrated: the line was added and left blank. Absent and empty read
    the same, so this is the rename message, not a missing-pair one."""
    env = {**MIGRATED, old: "bot", new: ""}

    with pytest.raises(SystemExit, match=f"{old} was renamed to {new} — see .env.example"):
        bot_credentials(env)


def test_a_missing_pair_names_itself_and_the_part() -> None:
    env = {key: value for key, value in MIGRATED.items() if not key.startswith("BASELINE_")}

    with pytest.raises(SystemExit, match="BASELINE_BOT_USERNAME and BASELINE_BOT_PASSWORD"):
        bot_credentials(env)


def test_refuses_two_parts_with_the_same_username() -> None:
    """Both would upsert the one User, both Bots would log in as it, and the
    second socket would displace the first — the failure the per-Part lock
    prevents, arriving by a route the lock cannot see."""
    env = {**MIGRATED, "BASELINE_BOT_USERNAME": "Candidate-Bot"}

    with pytest.raises(SystemExit, match="must not be the same User"):
        bot_credentials(env)
