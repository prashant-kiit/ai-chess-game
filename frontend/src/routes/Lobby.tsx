/** The Online Users you can Invite.
 *
 * You pick an Invitee from this list — addressing one by typing a username is
 * out of scope — so an empty list is a dead end, and says so plainly rather
 * than looking like something that failed to load.
 */

import { Link } from "react-router-dom";

import type { Connectivity, User } from "../api/ws";
import { useConnectivity } from "../store/connection";
import { useGameInProgress } from "../store/game";
import { useInvited, useInvitesStore } from "../store/invites";
import { useOnlineUsers } from "../store/presence";

/** What an empty list means, which turns on whether we could have heard.
 *
 * "Nobody is Online" is a claim only a live socket earns. Keyed by every
 * `Connectivity` so a new one cannot be left without words.
 */
const EMPTY_STATE: Record<Connectivity, string> = {
  open: "Nobody else is online.",
  connecting: "Connecting…",
  closed: "Not connected.",
};

export function Lobby() {
  const users = useOnlineUsers();
  const connectivity = useConnectivity();
  const gameId = useGameInProgress();

  return (
    <section className="lobby">
      <h1>Lobby</h1>

      {/* At most one Game per User is In Progress, so every Invite below would
          be refused while this one is. The way back in is the point: a User who
          wandered out of their Game has no other route to it. */}
      {gameId !== null && (
        <p className="lobby-notice" role="status">
          You have a game in progress. <Link to={`/game/${gameId}`}>Back to your game</Link>
        </p>
      )}

      {users.length === 0 ? (
        <p className="lobby-empty">{EMPTY_STATE[connectivity]}</p>
      ) : (
        <ul className="lobby-list">
          {users.map((user) => (
            <li key={user.id} className="lobby-row">
              <span className="lobby-username">{user.username}</span>
              <InviteButton invitee={user} playing={gameId !== null} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type InviteButtonProps = {
  invitee: User;
  /** Whether I have a Game In Progress, which is the whole list's answer and
   *  not this row's: it has nothing to do with who the Invitee is. */
  playing: boolean;
};

function InviteButton({ invitee, playing }: InviteButtonProps) {
  const invited = useInvited(invitee.id);
  const send = useInvitesStore((state) => state.send);

  return (
    <button
      type="button"
      className="button-primary"
      // Already invited, so pressing again earns only a `duplicate_invite`.
      // Saying so is better than offering it and then refusing.
      disabled={playing || invited}
      title={playing ? "Finish your game first" : undefined}
      onClick={() => send(invitee)}
    >
      {invited ? "Invited" : "Invite"}
    </button>
  );
}
