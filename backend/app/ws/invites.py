"""The `invite:*` frames: one handler per transition, plus the fan-out.

`app/services/invites.py` owns the state machine and returns the rows it
changed; everything here is translation — rows to frames, and refusals to
`error` codes.

No handler catches `invites.InviteRefused`. Turning an exception into an
`error` frame carrying the client's `ref` is what `endpoint._dispatch` does for
every other failure, and `refusal` below is how it does it for these.
"""

import logging
import uuid

from app.models import Invite
from app.services import invites
from app.ws import protocol, refusals
from app.ws.clocks import scheduler
from app.ws.connection import Connection, Handler
from app.ws.registry import registry

logger = logging.getLogger(__name__)

# Each refusal is a rule from ADR-0006, and the client branches on the code.
# Kept here rather than on the exceptions so the service stays unaware of the
# protocol.
REFUSAL_CODES: dict[type[invites.InviteRefused], str] = {
    invites.SelfInvite: protocol.SELF_INVITE,
    invites.InviteeOffline: protocol.INVITEE_OFFLINE,
    invites.DuplicateInvite: protocol.DUPLICATE_INVITE,
    invites.GameInProgress: protocol.GAME_IN_PROGRESS,
    invites.InviteNotFound: protocol.INVITE_NOT_FOUND,
    invites.InviteNotPending: protocol.INVITE_NOT_PENDING,
}


def refusal(exc: invites.InviteRefused, ref: str | None) -> protocol.Error:
    """The `error` frame that names why an `invite:*` frame was refused.

    No FEN: an Invite is not a Game, so there is no Position to resync to.
    """
    return protocol.error(refusals.code_for(REFUSAL_CODES, exc), str(exc), ref)


def _is_online(user_id: uuid.UUID) -> bool:
    """Presence, in the shape `invites.send` asks for it."""
    return user_id in registry


async def _tell_both(
    connection: Connection,
    frame: type[protocol.InviteResolved] | type[protocol.InviteCancelled],
    invite: Invite,
    ref: str | None,
) -> None:
    """Ack the User who acted, and push the same news to the other party.

    Only the actor's copy carries their `ref`: it is the reply to the frame
    they sent, while the other party's is unsolicited and has nothing to tie
    it to.
    """
    data = protocol.ResolvedInvite.model_validate(invite)
    await connection.send(frame(data=data, ref=ref))
    await registry.send_to(invite.other_party(connection.user.id), frame(data=data))


async def handle_send(connection: Connection, message: protocol.InviteSendMessage) -> None:
    invite = await invites.send(
        connection.session, connection.user.id, message.data.invitee_id, _is_online
    )
    pending = protocol.PendingInvite.model_validate(invite)
    await connection.send(protocol.InviteSent(data=pending, ref=message.ref))
    await registry.send_to(invite.invitee_id, protocol.InviteReceived(data=pending))


async def handle_accept(connection: Connection, message: protocol.InviteAcceptMessage) -> None:
    acceptance = await invites.accept(
        connection.session, connection.user.id, message.data.invite_id
    )
    # White's Clock starts with the Game (ADR-0008), so the Game needs watching
    # from the moment it exists — before either Player has done anything. Armed
    # here and not in `app/services/invites.py`, which knows nothing about
    # Clocks and is to go on knowing nothing about them.
    await scheduler.arm_for(connection.session, acceptance.game.id)
    await _tell_both(connection, protocol.InviteResolved, acceptance.invite, message.ref)

    for superseded in acceptance.superseded:
        cancelled = protocol.InviteCancelled(
            data=protocol.ResolvedInvite.model_validate(superseded)
        )
        # Both parties, not only the far side. When these two Users had Invites
        # out to each other, the far side of one of them is a User who is
        # holding it in their own bell and has to see it go.
        await registry.send_to(superseded.inviter_id, cancelled)
        await registry.send_to(superseded.invitee_id, cancelled)


async def handle_reject(connection: Connection, message: protocol.InviteRejectMessage) -> None:
    invite = await invites.reject(connection.session, connection.user.id, message.data.invite_id)
    await _tell_both(connection, protocol.InviteResolved, invite, message.ref)


async def handle_cancel(connection: Connection, message: protocol.InviteCancelMessage) -> None:
    invite = await invites.cancel(connection.session, connection.user.id, message.data.invite_id)
    await _tell_both(connection, protocol.InviteCancelled, invite, message.ref)


async def cancel_outbound_on_disconnect(connection: Connection) -> None:
    """Cancel this User's outbound Pending Invites, now that they have left.

    An Invite from a User who has gone offline cannot be accepted — accepting
    it would start a Game with a Player who is not there (ADR-0006). Their
    inbound Invites stay: a refresh drops the socket for a moment, and the bell
    is durable.

    Failures are logged rather than raised. This runs while a connection is
    being torn down, and the `presence:left` that follows it matters more than
    a tidy `invites` table — a lobby left showing a User who has gone is worse
    than an Invite nobody can accept.
    """
    try:
        cancelled = await invites.cancel_outbound(connection.session, connection.user.id)
    except Exception:
        logger.exception("could not cancel %s's outbound Invites", connection.user.id)
        return

    for invite in cancelled:
        await registry.send_to(
            invite.invitee_id,
            protocol.InviteCancelled(data=protocol.ResolvedInvite.model_validate(invite)),
        )


HANDLERS: dict[str, Handler] = {
    "invite:send": handle_send,
    "invite:accept": handle_accept,
    "invite:reject": handle_reject,
    "invite:cancel": handle_cancel,
}
