"""Registration, login, and the current User.

`password_hash` appears on no schema here, so it cannot leak into a response.
"""

import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, ConfigDict

from app.api.deps import CurrentUser, SessionDep
from app.models import User
from app.security import create_access_token
from app.services import auth

router = APIRouter(tags=["auth"])


class Credentials(BaseModel):
    username: str
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    username: str
    created_at: datetime


def _token_for(user: User) -> Token:
    return Token(access_token=create_access_token(user.id))


@router.post("/auth/register", response_model=Token, status_code=status.HTTP_201_CREATED)
async def register(credentials: Credentials, session: SessionDep) -> Token:
    try:
        user = await auth.register(session, credentials.username, credentials.password)
    except auth.InvalidRegistration as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    except auth.UsernameTaken as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Username already taken"
        ) from exc
    return _token_for(user)


@router.post("/auth/login", response_model=Token)
async def login(credentials: Credentials, session: SessionDep) -> Token:
    try:
        user = await auth.authenticate(session, credentials.username, credentials.password)
    except auth.InvalidCredentials as exc:
        # One message for both an unknown username and a wrong password.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    return _token_for(user)


@router.get("/me", response_model=UserOut)
async def me(user: CurrentUser) -> User:
    return user
