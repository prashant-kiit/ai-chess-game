"""Auth at the app boundary — see `.scratch/foundational-chess-app/spec.md#seams`.

Every test drives `/api/auth/register`, `/api/auth/login` and `/api/me` over the
client fixture, exactly as the browser does. Nothing here calls
`services/auth.py` or looks at the `users` table.
"""

import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from httpx import AsyncClient, Response

from app.config import settings
from app.security import JWT_ALGORITHM
from tests.conftest import RegisterUser

PASSWORD = "correct-horse-battery"
USERNAME = "alice"


async def register(
    client: AsyncClient, username: str = USERNAME, password: str = PASSWORD
) -> Response:
    return await client.post(
        "/api/auth/register", json={"username": username, "password": password}
    )


async def log_in(
    client: AsyncClient, username: str = USERNAME, password: str = PASSWORD
) -> Response:
    return await client.post("/api/auth/login", json={"username": username, "password": password})


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def forge_token(claims: dict[str, object], secret: str = settings.jwt_secret) -> str:
    """Mint a token the way an attacker would, to prove the server checks it."""
    return jwt.encode(claims, secret, algorithm=JWT_ALGORITHM)


async def test_registering_yields_a_token_that_identifies_the_new_user(
    client: AsyncClient,
) -> None:
    registered = await register(client)
    assert registered.status_code == 201

    me = await client.get("/api/me", headers=bearer(registered.json()["access_token"]))

    assert me.status_code == 200
    assert me.json()["username"] == USERNAME


async def test_a_registered_user_can_authenticate_again(client: AsyncClient) -> None:
    await register(client)

    reply = await log_in(client)
    assert reply.status_code == 200

    me = await client.get("/api/me", headers=bearer(reply.json()["access_token"]))

    assert me.status_code == 200
    assert me.json()["username"] == USERNAME


async def test_an_unknown_username_and_a_wrong_password_fail_identically(
    client: AsyncClient,
) -> None:
    """Telling the two apart would tell an attacker which usernames exist."""
    await register(client)

    unknown = await log_in(client, username="nobody")
    wrong_password = await log_in(client, password="not-the-password")

    assert unknown.status_code == 401
    assert wrong_password.status_code == 401
    assert unknown.json() == wrong_password.json()


async def test_usernames_differing_only_in_case_collide(client: AsyncClient) -> None:
    first = await register(client, username="alice")
    assert first.status_code == 201

    second = await register(client, username="ALICE")

    assert second.status_code == 409


async def test_authenticating_is_case_insensitive_in_the_username(client: AsyncClient) -> None:
    await register(client, username="alice")

    reply = await log_in(client, username="ALICE")

    assert reply.status_code == 200


@pytest.mark.parametrize(
    ("username", "why"),
    [
        ("ab", "under 3 characters"),
        ("a" * 21, "over 20 characters"),
        ("alice bell", "a space"),
        ("alice!", "punctuation outside _ and -"),
        ("", "empty"),
        ("alice\n", "a trailing newline, which `$` would have let through"),
    ],
)
async def test_registration_refuses_a_bad_username(
    client: AsyncClient, username: str, why: str
) -> None:
    response = await register(client, username=username)

    assert response.status_code == 422, why


@pytest.mark.parametrize("username", ["abc", "a" * 20, "Alice_Bell-7"])
async def test_registration_accepts_a_good_username(client: AsyncClient, username: str) -> None:
    response = await register(client, username=username)

    assert response.status_code == 201


async def test_registration_refuses_a_short_password(client: AsyncClient) -> None:
    response = await register(client, password="7 chars")

    assert response.status_code == 422


async def test_registration_refuses_a_password_over_72_bytes(client: AsyncClient) -> None:
    """bcrypt reads only the first 72 bytes, so a longer one must not be accepted."""
    response = await register(client, password="a" * 73)

    assert response.status_code == 422


async def test_registration_refuses_a_password_over_72_bytes_once_encoded(
    client: AsyncClient,
) -> None:
    """36 two-byte characters are 36 characters but 72 bytes; 37 are over."""
    response = await register(client, password="é" * 37)

    assert response.status_code == 422


async def test_authenticating_refuses_an_over_long_password_rather_than_failing(
    client: AsyncClient,
) -> None:
    """No User can have one, so it is a wrong password and not a server error."""
    await register(client)

    response = await log_in(client, password="a" * 200)

    assert response.status_code == 401


async def test_me_needs_a_token(client: AsyncClient) -> None:
    response = await client.get("/api/me")

    assert response.status_code == 401


async def test_me_refuses_an_expired_token(client: AsyncClient) -> None:
    registered = await register(client)
    user_id = jwt.decode(
        registered.json()["access_token"], settings.jwt_secret, algorithms=[JWT_ALGORITHM]
    )["sub"]
    expired = datetime.now(UTC) - timedelta(minutes=1)
    token = forge_token({"sub": user_id, "iat": expired - timedelta(hours=24), "exp": expired})

    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 401


async def test_me_refuses_a_token_that_never_expires(client: AsyncClient) -> None:
    """A token with no `exp` must be refused, or the 24 hour limit is advisory."""
    registered = await register(client)
    user_id = jwt.decode(
        registered.json()["access_token"], settings.jwt_secret, algorithms=[JWT_ALGORITHM]
    )["sub"]
    token = forge_token({"sub": user_id})

    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 401


async def test_me_refuses_a_tampered_token(client: AsyncClient) -> None:
    token = (await register(client)).json()["access_token"]
    head, payload, signature = token.split(".")
    tampered = f"{head}.{payload}.{'x' * len(signature)}"

    response = await client.get("/api/me", headers=bearer(tampered))

    assert response.status_code == 401


@pytest.mark.parametrize(
    ("token", "why"),
    [
        ("not-a-jwt-at-all", "not a JWT"),
        ("", "empty"),
    ],
)
async def test_me_refuses_a_malformed_token(client: AsyncClient, token: str, why: str) -> None:
    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 401, why


async def test_me_refuses_a_token_signed_with_another_secret(client: AsyncClient) -> None:
    token = forge_token(
        {"sub": str(uuid.uuid4()), "exp": datetime.now(UTC) + timedelta(hours=1)},
        secret="not-the-servers-secret-but-long-enough",
    )

    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 401


async def test_me_refuses_a_well_signed_token_for_no_such_user(client: AsyncClient) -> None:
    """A valid signature is not enough — the User has to still exist."""
    token = forge_token({"sub": str(uuid.uuid4()), "exp": datetime.now(UTC) + timedelta(hours=1)})

    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 401


async def test_me_never_returns_the_password_hash(client: AsyncClient) -> None:
    token = (await register(client)).json()["access_token"]

    response = await client.get("/api/me", headers=bearer(token))

    assert response.status_code == 200
    assert "password_hash" not in response.text


async def test_the_register_user_fixture_hands_out_a_working_client(
    register_user: RegisterUser,
) -> None:
    """Every later ticket authenticates through this fixture, so pin it here."""
    user = await register_user()

    me = await user.client.get("/api/me")

    assert me.status_code == 200
    body = me.json()
    assert body["id"] == str(user.id)
    assert body["username"] == user.username
    # The whole of the User a client may see — nothing more.
    assert set(body) == {"id", "username", "created_at"}
