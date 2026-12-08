from fastapi import APIRouter
from pydantic import BaseModel

from app.config import settings

router = APIRouter(tags=["health"])


class Health(BaseModel):
    status: str
    name: str
    version: str


@router.get("/health", response_model=Health)
async def health() -> Health:
    return Health(status="ok", name=settings.name, version=settings.version)
