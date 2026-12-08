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

UNAUTHENTICATED = HTTPException(
    status_code=status.HTTP_401_UNAUTHORIZED,
    detail="Not authenticated",
    headers={"WWW-Authenticate": "Bearer"},
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]


async def user_from_token(session: AsyncSession, token: str) -> User:
    """The User a bearer token names. Raises `InvalidToken` on any failure.

    Separate from `current_user` because the WebSocket handshake (issue 05)
    receives its token in a frame, not a header, and answers failure with a
    close code rather than a response.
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
        raise UNAUTHENTICATED
    try:
        return await user_from_token(session, credentials.credentials)
    except InvalidToken as exc:
        raise UNAUTHENTICATED from exc


CurrentUser = Annotated[User, Depends(current_user)]
