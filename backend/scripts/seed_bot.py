"""Create or re-password the Bot's User. Run as `python -m scripts.seed_bot`.

A human command, deliberately not an Alembic revision: a migration cannot read
`BOT_PASSWORD` at upgrade time without making schema history depend on one
developer's environment, and it would plant a dev-only User in every database
for ever. See `.scratch/playwright-bot/spec.md#credentials`.
"""

import asyncio
import os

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


async def main() -> None:
    """Read the credentials from the environment and seed, or exit non-zero."""
    # The app's engine echoes SQL under APP_DEBUG, which is right for a server
    # and wrong here: this command prints one line and that line is the output.
    # The flag, not the logger: `echo` drives its own per-engine logger that
    # ignores the level set on `sqlalchemy.engine.Engine`.
    engine.echo = False

    # Neither value is stripped. The same block configures the Bot's login
    # (spec.md#config), so a `BOT_USERNAME=bot ` that seeded `bot` would seed
    # one name and log in with another; `check_username` refuses the stray
    # whitespace loudly instead, which is what the issue asks for.
    username = os.environ.get("BOT_USERNAME", "")
    password = os.environ.get("BOT_PASSWORD", "")
    if not username or not password:
        raise SystemExit("BOT_USERNAME and BOT_PASSWORD must both be set — see .env.example")

    try:
        async with session_factory() as session:
            print(await seed_bot(session, username, password))
    except InvalidRegistration as exc:
        raise SystemExit(f"refusing to seed: {exc}") from exc
    finally:
        # A script, not a server: nothing else is going to close the pool.
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
