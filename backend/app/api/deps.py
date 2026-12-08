"""Shared route dependencies."""

from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models import User
from app.security import InvalidToken, decode_access_token

# auto_error=False so a missing header lands in `current_user` and gets the same
# 401 as a bad one, rather than HTTPBearer's 403.
bearer_scheme = HTTPBearer(auto_error=False)

SessionDep = Annotated[AsyncSession, Depends(get_session)]


def _unauthenticated() -> HTTPException:
    """A fresh 401 per failure.

    A module-level instance would be shared between requests, and `raise … from`
    writes `__cause__` and `__traceback__` onto whatever it is given.
    """
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def user_from_token(session: AsyncSession, token: str) -> User:
    """The User a bearer token names. Raises `InvalidToken` on any failure.

    Plain coroutine rather than a dependency, so issue 05 can call it from the
    WebSocket handshake, where the token arrives in a frame and not a header.
    """
    user = await session.get(User, decode_access_token(token))
    if user is None:
        raise InvalidToken("no such user")
    return user


async def current_user(
    session: SessionDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> User:
    """The User behind the `Authorization: Bearer` header, or 401."""
    if credentials is None:
        raise _unauthenticated()
    try:
        return await user_from_token(session, credentials.credentials)
    except InvalidToken as exc:
        raise _unauthenticated() from exc


CurrentUser = Annotated[User, Depends(current_user)]
