"""Create or re-password both Bots' Users. Run as `python -m scripts.seed_bot`.

A human command, deliberately not an Alembic revision: a migration cannot read
a password at upgrade time without making schema history depend on one
developer's environment, and it would plant a dev-only User in every database
for ever. See `.scratch/playwright-bot/spec.md#credentials`.

Both Parts in one command, because two seed commands is a setup step you forget
once and then debug as a login failure
(`.scratch/bot-vs-bot/spec.md#two-of-everything-that-was-one`).
"""

import asyncio
import os
from collections.abc import Mapping

from sqlalchemy.ext.asyncio import AsyncSession

from app.db import engine, session_factory
from app.models import User
from app.security import hash_password
from app.services.auth import (
    InvalidRegistration,
    check_password,
    check_username,
    find_by_username,
)


async def seed_bot(session: AsyncSession, username: str, password: str) -> str:
    """Upsert the Bot's User, matched case-insensitively. Returns the line to print.

    Raises `InvalidRegistration` if either credential breaks a registration rule.
    """
    # Registration's own checks, not a restatement of them: a seeded User whose
    # username the signup form would have rejected is a User the app would
    # never have allowed, and the two must not drift apart.
    check_username(username)
    check_password(password)

    password_hash = hash_password(password)

    # `find_by_username` rather than a lookup of our own: it is the one that
    # matches `uq_users_username_lower`, so the existence check and the index
    # cannot disagree and a second run cannot collide.
    user = await find_by_username(session, username)
    if user is None:
        session.add(User(username=username, password_hash=password_hash))
        message = f"seeded bot user '{username}'"
    else:
        user.password_hash = password_hash
        message = f"updated password for '{user.username}'"

    await session.commit()
    return message


PARTS = ("CANDIDATE", "BASELINE")

#: The keys that were the Bot's and are now the Candidate's, of the ones this
#: script reads. An un-migrated `.env` fails here the way it fails in `bot/`,
#: with the rename named rather than the new key reported absent — the two
#: messages read the same. The `BOT_DECIDER*` keys were renamed with these and
#: are absent from this list because seeding never reads them: `bot/` names
#: those, and naming them here would be a second place to keep in step.
RENAMED = ("BOT_USERNAME", "BOT_PASSWORD")


def bot_credentials(env: Mapping[str, str]) -> list[tuple[str, str]]:
    """Both Parts' credentials, Candidate first. Raises `SystemExit` with one line.

    Neither value is stripped. The same block configures the Bots' logins
    (`spec.md#config`), so a `BASELINE_BOT_USERNAME=bot ` that seeded `bot`
    would seed one name and log in with another; `check_username` refuses the
    stray whitespace loudly instead.
    """
    # An empty value counts as absent, both sides, the way `value` does in
    # bot/src/config.ts. docker-compose.yml passes every one of these through as
    # `${BOT_USERNAME:-}`, so inside the backend container they are always
    # present and usually empty: keying on presence alone would report a rename
    # on every run of a fully migrated .env.
    for old in RENAMED:
        new = f"CANDIDATE_{old}"
        if env.get(old) and not env.get(new):
            raise SystemExit(f"{old} was renamed to {new} — see .env.example")

    credentials: list[tuple[str, str]] = []
    for part in PARTS:
        username = env.get(f"{part}_BOT_USERNAME", "")
        password = env.get(f"{part}_BOT_PASSWORD", "")
        if not username or not password:
            raise SystemExit(
                f"{part}_BOT_USERNAME and {part}_BOT_PASSWORD must both be set "
                "— see .env.example"
            )
        credentials.append((username, password))

    # Before touching the database. Both would upsert the one User, both Bots
    # would log in as it, and the second socket would displace the first — the
    # failure the per-Part lock exists to prevent, arriving by a route the lock
    # cannot see. Case-insensitively, because `uq_users_username_lower` is.
    names = [username.lower() for username, _ in credentials]
    if len(set(names)) < len(names):
        raise SystemExit(
            "CANDIDATE_BOT_USERNAME and BASELINE_BOT_USERNAME must not be the same User "
            "— see .env.example"
        )

    return credentials


async def main() -> None:
    """Read both Parts' credentials from the environment and seed, or exit non-zero."""
    # The app's engine echoes SQL under APP_DEBUG, which is right for a server
    # and wrong here: this command prints one line per User and those lines are
    # the output. The flag, not the logger: `echo` drives its own per-engine
    # logger that ignores the level set on `sqlalchemy.engine.Engine`.
    engine.echo = False

    credentials = bot_credentials(os.environ)

    try:
        # Both Users checked before either is written. `seed_bot` checks again
        # — that is its own guarantee and the reason it is callable alone — but
        # it commits per User, so a `BASELINE_BOT_PASSWORD` refused in there
        # would leave the Candidate seeded and the setup half working.
        for username, password in credentials:
            check_username(username)
            check_password(password)

        # One session and one dispose for both Users.
        async with session_factory() as session:
            for username, password in credentials:
                print(await seed_bot(session, username, password))
    except InvalidRegistration as exc:
        raise SystemExit(f"refusing to seed: {exc}") from exc
    finally:
        # A script, not a server: nothing else is going to close the pool.
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
