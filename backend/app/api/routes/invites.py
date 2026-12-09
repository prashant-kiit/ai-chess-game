"""The one thing about Invites that the socket cannot do.

A client that has just loaded has no history — it was not connected when its
Invites arrived. Everything else about an Invite travels over the socket
(ADR-0004); this endpoint exists only so a refresh does not empty the bell.
"""

from fastapi import APIRouter

from app.api.deps import CurrentUser, SessionDep
from app.models import Invite
from app.services import invites
from app.ws import protocol

router = APIRouter(tags=["invites"])


@router.get("/invites/pending", response_model=list[protocol.PendingInvite])
async def pending(user: CurrentUser, session: SessionDep) -> list[Invite]:
    """The Pending Invites addressed to me, newest first.

    Deliberately the same `PendingInvite` the socket pushes on
    `invite:received`: the bell is fed from both and must not have to tell one
    source from the other.
    """
    return await invites.pending_for(session, user.id)
