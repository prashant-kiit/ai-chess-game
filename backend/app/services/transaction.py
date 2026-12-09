"""One transaction per public service call.

Shared by `invites.py` and `games.py`, which hold the same invariant: a service
function that writes is exactly one transaction, committing all of its work or
none of it. Read-only functions do not wrap themselves in this.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy.ext.asyncio import AsyncSession


@asynccontextmanager
async def transaction(session: AsyncSession) -> AsyncIterator[None]:
    """Commit on the way out; roll back on any failure.

    The rollback matters even for a refusal that wrote nothing. A socket's
    session lives as long as the socket, so a refused check would otherwise
    leave it idle in an open transaction for the rest of the connection,
    holding locks and a snapshot — and every row loaded on it would go on
    answering with whatever was true when the frame arrived.
    """
    try:
        yield
        await session.commit()
    except Exception:
        await session.rollback()
        raise
