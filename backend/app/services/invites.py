"""The Invite state machine: `pending → accepted | rejected | cancelled`.

Read `docs/adr/0006-a-game-exists-only-once-an-invite-is-accepted.md` — it is
the rationale for all of this. Three consequences shape the code:

- Only `pending` is a legal starting state. A repeated transition is a conflict,
  never a retry, so every transition is a compare-and-set on `status` and not a
  read followed by a write.
- One Game per User is a service-layer rule; no database constraint enforces it.
  It is checked when an Invite is sent and *again* inside the accepting
  transaction, which is the only check that counts.
- Nothing here touches a socket. Each function returns the rows it changed, and
  `app/ws/invites.py` turns those into frames.
"""

import random
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.models import INITIAL_FEN, Game, GameStatus, Invite, InviteStatus, User
from app.services import clocks, time_source
from app.services.transaction import transaction

# Whether a User is Online. Passed in rather than imported, because presence
# lives in the socket registry and this module is only about rows.
IsOnline = Callable[[uuid.UUID], bool]


class InviteRefused(Exception):
    """An `invite:*` request the server will not serve.

    One subclass per rule, so `app/ws/invites.py` can map each to the `error`
    code the client branches on without this module knowing the protocol.
    """


class SelfInvite(InviteRefused):
    """A User invited themselves. A Game has two Players."""


class InviteeOffline(InviteRefused):
    """The Invitee has no live connection, so the Invite could not reach them."""


class DuplicateInvite(InviteRefused):
    """This Inviter already has a Pending Invite out to this Invitee."""


class GameInProgress(InviteRefused):
    """One of the two Users is already playing. At most one Game per User."""


class InviteNotFound(InviteRefused):
    """No such Invite, or not one this User is entitled to act on."""


class InviteNotPending(InviteRefused):
    """The Invite has already been answered, cancelled or superseded."""


@dataclass(frozen=True)
class Acceptance:
    """What accepting one Invite brought about."""

    invite: Invite
    game: Game
    # Every other Pending Invite involving either of the two Users, now
    # Cancelled. Their parties are loaded, because each has to be told.
    superseded: list[Invite]


async def send(
    session: AsyncSession, inviter_id: uuid.UUID, invitee_id: uuid.UUID, is_online: IsOnline
) -> Invite:
    """Offer `inviter_id`'s Game to `invitee_id`, and return the Pending Invite."""
    async with transaction(session):
        if invitee_id == inviter_id:
            raise SelfInvite("you cannot invite yourself")

        invitee = await session.get(User, invitee_id)
        # A User who does not exist is, in particular, not Online — and the
        # lobby offers Online Users only, so one refusal covers both and
        # neither answer says whether a guessed id belongs to anybody.
        if invitee is None or not is_online(invitee_id):
            raise InviteeOffline("that User is not online")

        inviter = await _require_user(session, inviter_id)
        await _refuse_if_playing(session, inviter, invitee)

        duplicate = DuplicateInvite(f"you already have a pending Invite to {invitee.username}")
        if await _pending_between(session, inviter_id, invitee_id):
            raise duplicate

        invite = Invite(inviter=inviter, invitee=invitee, status=InviteStatus.PENDING)
        session.add(invite)
        try:
            await session.flush()
        except IntegrityError as exc:
            # The look-up above is advisory; `uq_invites_pending_pair` is the
            # authority, and it is what two simultaneous sends collide on.
            raise duplicate from exc
    return invite


async def accept(session: AsyncSession, invitee_id: uuid.UUID, invite_id: uuid.UUID) -> Acceptance:
    """Accept an Invite, bringing its Game into being. One transaction.

    One transaction because there is no database constraint behind the
    one-Game-per-User rule: two Users accepting each other's Invites at the
    same instant would otherwise each see the other as free and each create a
    Game. The two User rows are the lock that serialises them.
    """
    async with transaction(session):
        invite = await _addressed_to(session, invite_id, invitee_id)

        # In id order, so two accepts over the same two Users queue up rather
        # than deadlock against each other.
        await _lock_users(session, invite.inviter_id, invite.invitee_id)

        # The Invite's own state machine first, and ahead of the Game check:
        # whoever waited on that lock lost, and lost because this Invite was
        # answered or superseded — which is a more useful thing to be told than
        # that a Game they are not in has started.
        await _refuse_unless_pending(session, invite_id)

        # Re-checked under the lock. This is the check that counts; the one at
        # send time only spares the Inviter a pointless Invite.
        await _refuse_if_playing(session, invite.inviter, invite.invitee)

        now = _now()
        game = _new_game(invite, now)
        session.add(game)
        await session.flush()

        await _resolve(session, invite, InviteStatus.ACCEPTED, now, game_id=game.id)
        superseded = await _supersede(session, invite, now)
    return Acceptance(invite=invite, game=game, superseded=superseded)


async def reject(session: AsyncSession, invitee_id: uuid.UUID, invite_id: uuid.UUID) -> Invite:
    """Decline an Invite. No Game is created and nothing is left behind."""
    async with transaction(session):
        invite = await _addressed_to(session, invite_id, invitee_id)
        await _resolve(session, invite, InviteStatus.REJECTED, _now())
    return invite


async def cancel(session: AsyncSession, inviter_id: uuid.UUID, invite_id: uuid.UUID) -> Invite:
    """Cancel an Invite the Invitee has not answered."""
    async with transaction(session):
        invite = await _sent_by(session, invite_id, inviter_id)
        await _resolve(session, invite, InviteStatus.CANCELLED, _now())
    return invite


async def pending_for(session: AsyncSession, invitee_id: uuid.UUID) -> list[Invite]:
    """The Pending Invites addressed to this User, newest first.

    What repopulates the bell after a refresh — the badge is durable, the
    toasts are not. Newest first because that is the order a notification list
    is read in.
    """
    waiting = await session.scalars(
        _with_parties()
        .where(Invite.invitee_id == invitee_id, Invite.status == InviteStatus.PENDING)
        .order_by(Invite.created_at.desc())
    )
    return list(waiting)


async def cancel_outbound(session: AsyncSession, inviter_id: uuid.UUID) -> list[Invite]:
    """Cancel every Pending Invite this User sent, and return them.

    For when they go offline: an Invite from someone who has gone offline
    cannot be accepted, because accepting it would start a Game with a Player
    who is not there (ADR-0006). Their *inbound* Invites are left alone — a
    refresh drops the socket for a moment, and the bell is durable.
    """
    async with transaction(session):
        claimed = await session.scalars(
            update(Invite)
            .where(Invite.inviter_id == inviter_id, Invite.status == InviteStatus.PENDING)
            .values(status=InviteStatus.CANCELLED, resolved_at=_now())
            .returning(Invite.id)
        )
        # `RETURNING` the ids, then loading them: only the rows this statement
        # actually claimed are announced, so an Invite that was accepted or
        # rejected a moment ago is not cancelled on top of that.
        cancelled = await _load_all(session, list(claimed))
    return cancelled


async def _addressed_to(
    session: AsyncSession, invite_id: uuid.UUID, invitee_id: uuid.UUID
) -> Invite:
    """The Invite `invitee_id` was sent, whatever state it is in.

    An Invite addressed to somebody else is reported as missing rather than
    forbidden: it is not an Invite this User has any business knowing exists.
    """
    invite = await _load(session, invite_id)
    if invite is None or invite.invitee_id != invitee_id:
        raise InviteNotFound("no such Invite")
    return invite


async def _sent_by(session: AsyncSession, invite_id: uuid.UUID, inviter_id: uuid.UUID) -> Invite:
    """The Invite `inviter_id` sent, whatever state it is in.

    Missing rather than forbidden, for the same reason as `_addressed_to`.
    """
    invite = await _load(session, invite_id)
    if invite is None or invite.inviter_id != inviter_id:
        raise InviteNotFound("no such Invite")
    return invite


async def _refuse_unless_pending(session: AsyncSession, invite_id: uuid.UUID) -> None:
    """Raise unless the Invite is Pending as the database has it right now.

    A fresh column read rather than `invite.status`: the Invite was loaded
    before the row lock was taken, so under READ COMMITTED that attribute
    still says whatever was true before the wait began.
    """
    status = await session.scalar(select(Invite.status).where(Invite.id == invite_id))
    if status is not InviteStatus.PENDING:
        raise InviteNotPending("that Invite is no longer pending")


async def _require_user(session: AsyncSession, user_id: uuid.UUID) -> User:
    """The `users` row for an id that must have one.

    Nothing in the application deletes a User and every foreign key to `users`
    is `RESTRICT`, so a missing row is a broken invariant rather than something
    a client did — hence `LookupError` and not an `InviteRefused`, which would
    dress it up as a refusal the client could act on.
    """
    user = await session.get(User, user_id)
    if user is None:
        raise LookupError(f"no users row for {user_id}")
    return user


async def _load(session: AsyncSession, invite_id: uuid.UUID) -> Invite | None:
    """One Invite with both its Users, since every Invite frame names them."""
    return await session.scalar(_with_parties().where(Invite.id == invite_id))


async def _load_all(session: AsyncSession, invite_ids: Sequence[uuid.UUID]) -> list[Invite]:
    """Those Invites, with both their Users, in one query."""
    if not invite_ids:
        return []
    return list(await session.scalars(_with_parties().where(Invite.id.in_(invite_ids))))


def _with_parties() -> Select[tuple[Invite]]:
    """A select over Invites that loads the two Users every frame names.

    `Invite.inviter` and `Invite.invitee` are `lazy="raise_on_sql"`, so this is
    not an optimisation — a query without it fails when the frame is built.
    """
    return select(Invite).options(joinedload(Invite.inviter), joinedload(Invite.invitee))


async def _lock_users(session: AsyncSession, *user_ids: uuid.UUID) -> None:
    """Take a row lock on each of these Users, in id order.

    Postgres applies `FOR UPDATE` above the sort, so the output order is the
    order the locks are taken in — which is what makes the ordering effective.
    """
    await session.execute(
        select(User.id).where(User.id.in_(set(user_ids))).order_by(User.id).with_for_update()
    )


async def _resolve(
    session: AsyncSession,
    invite: Invite,
    status: InviteStatus,
    now: datetime,
    game_id: uuid.UUID | None = None,
) -> None:
    """Move `invite` out of Pending, or raise because it has already left.

    A compare-and-set and not an attribute assignment. `pending` is the only
    legal starting state, and under READ COMMITTED the `UPDATE` re-reads the
    row once whoever holds it commits — so an Invite that was cancelled or
    answered a moment ago matches nothing here instead of being overwritten.
    """
    resolved = await session.execute(
        update(Invite)
        .where(Invite.id == invite.id, Invite.status == InviteStatus.PENDING)
        .values(status=status, game_id=game_id, resolved_at=now)
    )
    if not resolved.rowcount:
        raise InviteNotPending("that Invite is no longer pending")


async def _supersede(session: AsyncSession, accepted: Invite, now: datetime) -> list[Invite]:
    """Cancel every other Pending Invite involving either of the two Users.

    All four combinations — either User as Inviter, either as Invitee. Neither
    may hold a second Game, so an Invite neither could act on must not be left
    sitting in anybody's bell (ADR-0006).

    One compare-and-set statement rather than a select and then an update.
    `_lock_users` covers the two Users accepting and nobody else, so a third
    party's Invite can be answered between a select and an update — and an
    `UPDATE` keyed on the ids that select returned would overwrite the answer
    instead of losing to it.
    """
    parties = (accepted.inviter_id, accepted.invitee_id)
    superseded = await session.scalars(
        update(Invite)
        .where(
            Invite.status == InviteStatus.PENDING,
            # Belt and braces: `_resolve` has already moved the accepted Invite
            # out of `pending`, so it cannot match the clause above either.
            Invite.id != accepted.id,
            or_(Invite.inviter_id.in_(parties), Invite.invitee_id.in_(parties)),
        )
        .values(status=InviteStatus.CANCELLED, resolved_at=now)
        .returning(Invite.id)
    )
    return await _load_all(session, list(superseded))


def _new_game(invite: Invite, now: datetime) -> Game:
    """A Game at the standard starting Position, Colour decided by a coin flip.

    Neither User chooses — see GLOSSARY.md, *Colour*, and ADR-0006.

    Both Clocks start full and White's starts *running*, because White's Clock
    starts when the Game does and not when they first Move (ADR-0008). That is
    why `created_at` is written explicitly rather than left to the column's
    `server_default`: it is the instant White's Clock is measured from, so it
    has to come from the same source as every Move stamp it will be compared
    against — `app/services/time_source.py`. Nothing else here knows that a
    Clock exists, and nothing else here should.
    """
    inviter_is_white = random.choice((True, False))
    white, black = (
        (invite.inviter_id, invite.invitee_id)
        if inviter_is_white
        else (invite.invitee_id, invite.inviter_id)
    )
    starting = clocks.full()
    return Game(
        white_player_id=white,
        black_player_id=black,
        fen=INITIAL_FEN,
        status=GameStatus.IN_PROGRESS,
        white_ms_remaining=starting.white_ms,
        black_ms_remaining=starting.black_ms,
        created_at=now,
    )


def _now() -> datetime:
    """One resolution stamp per transition, shared by every row it resolves.

    From `time_source` and not from `datetime.now`, because the same stamp also
    starts White's Clock — see `_new_game`.
    """
    return time_source.now()


async def _refuse_if_playing(session: AsyncSession, *users: User) -> None:
    """Raise unless every one of `users` is free to start a Game."""
    playing = await _users_in_game(session, [user.id for user in users])
    if playing:
        names = ", ".join(user.username for user in users if user.id in playing)
        raise GameInProgress(f"{names} already has a Game in progress")


async def _users_in_game(session: AsyncSession, user_ids: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Which of `user_ids` are Players in a Game that is In Progress."""
    players = await session.execute(
        select(Game.white_player_id, Game.black_player_id).where(
            Game.status == GameStatus.IN_PROGRESS,
            or_(Game.white_player_id.in_(user_ids), Game.black_player_id.in_(user_ids)),
        )
    )
    return {player for row in players for player in row} & set(user_ids)


async def _pending_between(
    session: AsyncSession, inviter_id: uuid.UUID, invitee_id: uuid.UUID
) -> bool:
    """Whether that ordered pair already has a live Invite.

    Ordered: the reverse Invite is a different offer, and accepting either one
    supersedes the other.
    """
    return (
        await session.scalar(
            select(Invite.id).where(
                Invite.inviter_id == inviter_id,
                Invite.invitee_id == invitee_id,
                Invite.status == InviteStatus.PENDING,
            )
        )
    ) is not None
