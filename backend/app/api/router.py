from fastapi import APIRouter

from app.api.routes import auth, games, health, invites
from app.ws import endpoint as ws

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(invites.router)
api_router.include_router(games.router)
api_router.include_router(ws.router)
