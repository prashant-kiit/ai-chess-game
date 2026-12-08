"""Password hashing and bearer tokens.

bcrypt and PyJWT are used directly. Tokens are opaque to the client: 24 hours,
HS256, `sub` carrying the User id, and no refresh token — a 24 hour session is
long enough for one Game.
"""

import uuid
from datetime import UTC, datetime, timedelta

import bcrypt
import jwt

from app.config import settings

BCRYPT_COST = 12

# bcrypt reads at most 72 bytes of a password. Longer ones are refused rather
# than hashed, so nobody holds a password whose tail was silently ignored.
MAX_PASSWORD_BYTES = 72

JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_TTL = timedelta(hours=24)


class InvalidToken(Exception):
    """A token was absent, malformed, expired or signed by someone else.

    Deliberately not an `HTTPException`: issue 05 decodes tokens during the
    WebSocket handshake, where the failure is a close code and not a response.
    """


# A token is only as good as the claims it is required to carry. Without this,
# a token minted without `exp` would never expire, and the 24 hours above would
# be a property of how tokens are written rather than of how they are accepted.
REQUIRED_CLAIMS = ["exp", "sub"]


def hash_password(password: str) -> str:
    """Hash a password for storage. Raises `ValueError` past 72 bytes."""
    secret = _password_bytes(password)
    return bcrypt.hashpw(secret, bcrypt.gensalt(BCRYPT_COST)).decode()


def verify_password(password: str, password_hash: str) -> bool:
    """Whether `password` is the one behind `password_hash`."""
    try:
        secret = _password_bytes(password)
    except ValueError:
        # Over-long passwords cannot have been stored, so they cannot match.
        return False
    return bcrypt.checkpw(secret, password_hash.encode())


def create_access_token(user_id: uuid.UUID) -> str:
    """A bearer token identifying `user_id`, valid for `ACCESS_TOKEN_TTL`."""
    issued_at = datetime.now(UTC)
    return jwt.encode(
        {"sub": str(user_id), "iat": issued_at, "exp": issued_at + ACCESS_TOKEN_TTL},
        settings.jwt_secret,
        algorithm=JWT_ALGORITHM,
    )


def decode_access_token(token: str) -> uuid.UUID:
    """The User id a token carries. Raises `InvalidToken` on any failure."""
    try:
        claims = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[JWT_ALGORITHM],
            options={"require": REQUIRED_CLAIMS},
        )
        return uuid.UUID(claims["sub"])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError) as exc:
        raise InvalidToken(str(exc)) from exc


def _password_bytes(password: str) -> bytes:
    """The guard of last resort.

    `services.auth` checks the same length first, to answer the user with a 422
    rather than a 500. This one stays so that a future caller which forgets to
    cannot quietly store a password whose tail bcrypt ignored.
    """
    secret = password.encode()
    if len(secret) > MAX_PASSWORD_BYTES:
        raise ValueError(f"password cannot be longer than {MAX_PASSWORD_BYTES} bytes")
    return secret
