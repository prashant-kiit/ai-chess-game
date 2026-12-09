"""The envelope and the message types the socket carries.

Every frame in either direction is `{type, data, ref}` — see
`.scratch/foundational-chess-app/spec.md#websocket-protocol`. `ref` is minted by
the client and echoed on the matching ack or `error`, so a reply can be tied to
its request.

Inbound frames are read twice on purpose. `Envelope` parses loosely to recover
the `ref` of even a frame whose `data` is wrong, because an `error` without the
client's `ref` cannot be matched to anything; `ClientMessage` then parses the
same frame strictly, as a union discriminated on `type`. Later issues add their
`game:*` members to that union.

A mutating client frame is acked by a server frame of its own rather than by a
bare `ref`, because `ref` cannot carry a server-assigned id: `invite:send` is
acked by `invite:sent`, and without the Invite's id the Inviter would have
nothing to cancel.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from app.models import InviteStatus

# Close codes, in the 4000-4999 range reserved for the application.
WS_UNAUTHENTICATED = 4401
WS_DISPLACED = 4409

# `error` codes. The client branches on these, so they are part of the protocol.
MALFORMED_FRAME = "malformed_frame"
UNKNOWN_TYPE = "unknown_type"
INVALID_DATA = "invalid_data"
INTERNAL_ERROR = "internal_error"

# Why an `invite:*` frame was refused. Each is a rule from ADR-0006, named so
# the client can say which one without parsing the message.
SELF_INVITE = "self_invite"
INVITEE_OFFLINE = "invitee_offline"
DUPLICATE_INVITE = "duplicate_invite"
GAME_IN_PROGRESS = "game_in_progress"
INVITE_NOT_FOUND = "invite_not_found"
INVITE_NOT_PENDING = "invite_not_pending"


class Envelope(BaseModel):
    """Any frame, parsed only far enough to find its `type` and `ref`.

    `data` is `Any` and not a `dict` deliberately. A frame carrying
    `"data": null` or `"data": "a-token"` is exactly the frame whose `ref`
    matters most, and a `dict` annotation would reject it here — answering with
    an `error` the client cannot match to anything it sent.
    """

    type: str
    data: Any = None
    ref: str | None = None


class NoData(BaseModel):
    """The `data` of a frame that carries none."""


class AuthData(BaseModel):
    token: str


class AuthMessage(BaseModel):
    """The first frame on every (re)connect. Never a query parameter — ADR-0004."""

    type: Literal["auth"]
    data: AuthData
    ref: str | None = None


class PingMessage(BaseModel):
    """Liveness only: the server answers `pong` and touches nothing."""

    type: Literal["ping"]
    data: NoData = NoData()
    ref: str | None = None


class InviteSendData(BaseModel):
    """Who to Invite. The Invitee is picked from the lobby, so it is an id."""

    invitee_id: uuid.UUID


class InviteSendMessage(BaseModel):
    type: Literal["invite:send"]
    data: InviteSendData
    ref: str | None = None


class InviteIdData(BaseModel):
    invite_id: uuid.UUID


class InviteAcceptMessage(BaseModel):
    """Invitee only. Brings the Game into being — ADR-0006."""

    type: Literal["invite:accept"]
    data: InviteIdData
    ref: str | None = None


class InviteRejectMessage(BaseModel):
    """Invitee only. Leaves nothing behind."""

    type: Literal["invite:reject"]
    data: InviteIdData
    ref: str | None = None


class InviteCancelMessage(BaseModel):
    """Inviter only. Cancels an Invite the Invitee has not answered."""

    type: Literal["invite:cancel"]
    data: InviteIdData
    ref: str | None = None


ClientMessage = Annotated[
    AuthMessage
    | PingMessage
    | InviteSendMessage
    | InviteAcceptMessage
    | InviteRejectMessage
    | InviteCancelMessage,
    Field(discriminator="type"),
]

client_message = TypeAdapter[ClientMessage](ClientMessage)


class User(BaseModel):
    """A User as anyone else on the socket may see them.

    Narrower than `app.models.User` on purpose: this is the whole of what one
    User learns about another over the socket.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    username: str


class PresenceListData(BaseModel):
    users: list[User]


class PendingInvite(BaseModel):
    """An Invite that has been sent and not yet answered.

    Both parties are named so one shape serves the Inviter's ack, the Invitee's
    notification and `GET /api/invites/pending` — the bell is fed from the
    socket and from that endpoint and must not have to tell them apart.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    inviter: User
    invitee: User
    created_at: datetime


class ResolvedInvite(BaseModel):
    """An Invite that has ended, and what it left behind.

    `game_id` is set only on `accepted`, which is the whole of ADR-0006: there
    is no Game until an Invite is Accepted.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    inviter: User
    invitee: User
    status: InviteStatus
    game_id: uuid.UUID | None = None


class ErrorData(BaseModel):
    code: str
    message: str


class Outbound(BaseModel):
    """A frame on its way to a client. Each subclass pins its own `type`."""

    model_config = ConfigDict(frozen=True)

    ref: str | None = None


class AuthOk(Outbound):
    """`data` is the User the server decided you are."""

    type: Literal["auth:ok"] = "auth:ok"
    data: User


class PresenceList(Outbound):
    """Who else is Online, sent once per connection, right after `auth:ok`."""

    type: Literal["presence:list"] = "presence:list"
    data: PresenceListData


class PresenceJoined(Outbound):
    type: Literal["presence:joined"] = "presence:joined"
    data: User


class PresenceLeft(Outbound):
    type: Literal["presence:left"] = "presence:left"
    data: User


class InviteSent(Outbound):
    """The Inviter's ack. Carries the id they will cancel the Invite by."""

    type: Literal["invite:sent"] = "invite:sent"
    data: PendingInvite


class InviteReceived(Outbound):
    """A new Invite for the Invitee's bell."""

    type: Literal["invite:received"] = "invite:received"
    data: PendingInvite


class InviteResolved(Outbound):
    """The Invitee answered: `accepted` or `rejected`."""

    type: Literal["invite:resolved"] = "invite:resolved"
    data: ResolvedInvite


class InviteCancelled(Outbound):
    """The Invite went away without being answered — cancelled by its Inviter,
    superseded, or left behind by an Inviter who went offline."""

    type: Literal["invite:cancelled"] = "invite:cancelled"
    data: ResolvedInvite


class Pong(Outbound):
    type: Literal["pong"] = "pong"
    data: NoData = NoData()


class Error(Outbound):
    """One bad frame. The socket stays open and the client keeps playing."""

    type: Literal["error"] = "error"
    data: ErrorData


ServerMessage = (
    AuthOk
    | PresenceList
    | PresenceJoined
    | PresenceLeft
    | InviteSent
    | InviteReceived
    | InviteResolved
    | InviteCancelled
    | Pong
    | Error
)


def error(code: str, message: str, ref: str | None = None) -> Error:
    """An `error` frame carrying the `ref` of the frame that caused it."""
    return Error(data=ErrorData(code=code, message=message), ref=ref)
