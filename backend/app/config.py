from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# RFC 7518 §3.2 sets this floor for HS256, and PyJWT warns below it. Enforced
# rather than merely recommended: a short signing key forges every token.
JWT_SECRET_MIN_LENGTH = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="APP_", extra="ignore")

    name: str = "ai-chess-game-backend"
    version: str = "0.1.0"
    debug: bool = False
    host: str = "127.0.0.1"
    port: int = 8000
    cors_origins: list[str] = ["http://localhost:5173"]
    database_url: str = "postgresql+asyncpg://chess:chess@localhost:5432/chess"
    # Each Player's Clock, in minutes — ADR-0008. Minutes because that is what a
    # person sets; `app/services/clocks.py` converts once. A Game in flight
    # keeps the Clocks it started with, so changing this affects Games created
    # afterwards and no other.
    game_minutes: int = Field(default=30, gt=0)
    jwt_secret: str = Field(
        default="dev-only-insecure-secret-replace-me-in-production",
        min_length=JWT_SECRET_MIN_LENGTH,
    )


settings = Settings()
