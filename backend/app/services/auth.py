"""Registering a User and checking their credentials."""

import re

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User
from app.models.user import USERNAME_MAX_LENGTH
from app.security import MAX_PASSWORD_BYTES, hash_password, verify_password

USERNAME_MIN_LENGTH = 3
# Matched with `fullmatch`, never `match`: `$` also matches before a trailing
# newline, which would let "alice\n" past as a second, identical-looking User.
USERNAME_PATTERN = re.compile(rf"[a-zA-Z0-9_-]{{{USERNAME_MIN_LENGTH},{USERNAME_MAX_LENGTH}}}")

PASSWORD_MIN_LENGTH = 8

# An unknown username is checked against this hash of an unguessable string, so
# a failed login costs the same whether or not the username exists. Without it,
# the response time tells an attacker which usernames are real.
UNKNOWN_USER_HASH = "$2b$12$LInKe/Vvq8w3/u/k62EPTOMPJrv.7tqiKXIWBR7C5hosXbRTJcr1K"


class UsernameTaken(Exception):
    """Some User already holds that username, case aside."""


class InvalidCredentials(Exception):
    """The username is unknown or the password is wrong — never which."""


class InvalidRegistration(Exception):
    """The username or password breaks a rule. The message is shown to the user."""


async def register(session: AsyncSession, username: str, password: str) -> User:
    """Create a User.

    Raises `InvalidRegistration` if either field breaks a rule, or
    `UsernameTaken` if the username is in use.
    """
    check_username(username)
    check_password(password)

    if await find_by_username(session, username) is not None:
        raise UsernameTaken(username)

    user = User(username=username, password_hash=hash_password(password))
    session.add(user)
    try:
        await session.commit()
    except IntegrityError as exc:
        # The look-up above is advisory; `uq_users_username_lower` is the
        # authority, and it is what two simultaneous registrations collide on.
        await session.rollback()
        raise UsernameTaken(username) from exc
    return user


async def authenticate(session: AsyncSession, username: str, password: str) -> User:
    """The User those credentials belong to. Raises `InvalidCredentials` otherwise."""
    user = await find_by_username(session, username)
    matches = verify_password(password, user.password_hash if user else UNKNOWN_USER_HASH)
    if user is None or not matches:
        raise InvalidCredentials(username)
    return user


def check_username(username: str) -> None:
    """Whether a username is one registration allows. Raises `InvalidRegistration`.

    Public because `scripts/seed_bot.py` seeds a User outside the signup form
    and has to hold it to the same rule, rather than restating it.
    """
    if not USERNAME_PATTERN.fullmatch(username):
        raise InvalidRegistration(
            f"Username must be {USERNAME_MIN_LENGTH}–{USERNAME_MAX_LENGTH} characters "
            "of letters, digits, underscores or hyphens"
        )


def check_password(password: str) -> None:
    """Whether a password is one registration allows. Raises `InvalidRegistration`."""
    if len(password) < PASSWORD_MIN_LENGTH:
        raise InvalidRegistration(f"Password must be at least {PASSWORD_MIN_LENGTH} characters")
    # Measured in bytes, not characters: bcrypt refuses anything past 72 bytes,
    # and non-ASCII characters cost more than one byte each.
    if len(password.encode()) > MAX_PASSWORD_BYTES:
        raise InvalidRegistration(f"Password must be at most {MAX_PASSWORD_BYTES} bytes")


async def find_by_username(session: AsyncSession, username: str) -> User | None:
    """Look a User up case-insensitively, matching the unique index."""
    return await session.scalar(select(User).where(func.lower(User.username) == username.lower()))
