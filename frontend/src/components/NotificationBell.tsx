/** The header's bell, and the Pending Invites behind it.
 *
 * Durable, unlike the toasts beside it. The list comes from
 * `store/invites.ts`, which is hydrated from `GET /api/invites/pending` on
 * every handshake, so an Invite that arrived while the User was mid-refresh is
 * still here afterwards. The only thing held in component state is whether the
 * dropdown is open.
 *
 * There is no Notification entity — see `GLOSSARY.md`. These rows are Invites,
 * and the badge counts the Pending ones addressed to me.
 */

import { useEffect, useRef, useState } from "react";

import type { PendingInvite } from "../api/ws";
import { useAnswering, useInvitesStore, usePendingInvites } from "../store/invites";

export function NotificationBell() {
  const invites = usePendingInvites();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    // `pointerdown` and not `click`: a press that starts outside should close
    // the dropdown even if the pointer is released somewhere else, and a
    // `click` listener would also fire for the press that opened it.
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && root.current?.contains(target) === true) return;
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="bell" ref={root}>
      <button
        type="button"
        className="bell-button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={invites.length === 1 ? "1 invite" : `${invites.length} invites`}
        onClick={() => setOpen((was) => !was)}
      >
        <span aria-hidden="true">🔔</span>
        {/* Hidden at zero: a badge reading "0" is a notification about nothing. */}
        {invites.length > 0 && <span className="bell-badge">{invites.length}</span>}
      </button>

      {open && (
        <div className="bell-menu">
          {invites.length === 0 ? (
            // Reachable with the dropdown open: the last Invite in it can be
            // cancelled or superseded while the User is looking at it.
            <p className="bell-empty">No invites.</p>
          ) : (
            <ul className="bell-list">
              {invites.map((invite) => (
                <InviteRow key={invite.id} invite={invite} onAccept={() => setOpen(false)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

type InviteRowProps = {
  invite: PendingInvite;
  /** Accepting navigates into the Game, so the dropdown has nothing left to
   *  do. Rejecting does not: there may be another Invite under it to answer. */
  onAccept: () => void;
};

function InviteRow({ invite, onAccept }: InviteRowProps) {
  const answering = useAnswering(invite.id);
  const answer = useInvitesStore((state) => state.answer);

  return (
    <li className="bell-row">
      <span className="bell-inviter">{invite.inviter.username}</span>
      <div className="bell-row-actions">
        {/* Both buttons go the moment either is pressed. A double-clicked
            Accept would otherwise send two `invite:accept`, and the second
            would come back refused for an Invite that worked perfectly. */}
        <button
          type="button"
          className="button-primary button-small"
          disabled={answering}
          onClick={() => {
            if (answer(invite.id, "accept")) onAccept();
          }}
        >
          Accept
        </button>
        <button
          type="button"
          className="button-quiet"
          disabled={answering}
          onClick={() => answer(invite.id, "reject")}
        >
          Reject
        </button>
      </div>
    </li>
  );
}
