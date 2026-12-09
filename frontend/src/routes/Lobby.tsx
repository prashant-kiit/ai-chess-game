/** The Online Users you can Invite.
 *
 * You pick an Invitee from this list — addressing one by typing a username is
 * out of scope — so an empty list is a dead end, and says so plainly rather
 * than looking like something that failed to load.
 */

import type { Connectivity, User } from "../api/ws";
import { useConnectivity } from "../store/connection";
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

type LobbyProps = {
  /** Offer a Game to one Online User.
   *
   * Absent until issue 07 ships the server's `invite:send` and issue 08 wires
   * this up. Without it each button is disabled: the alternative is a button
   * that pushes a frame no handler answers and reports nothing back, which
   * looks like it worked. Issue 08 also disables these while you have a Game
   * in progress — that rule is its own, not this one's.
   */
  onInvite?: (invitee: User) => void;
};

export function Lobby({ onInvite }: LobbyProps) {
  const users = useOnlineUsers();
  const connectivity = useConnectivity();

  return (
    <section className="lobby">
      <h1>Lobby</h1>

      {users.length === 0 ? (
        <p className="lobby-empty">{EMPTY_STATE[connectivity]}</p>
      ) : (
        <ul className="lobby-list">
          {users.map((user) => (
            <li key={user.id} className="lobby-row">
              <span className="lobby-username">{user.username}</span>
              <button
                type="button"
                className="button-primary"
                disabled={onInvite === undefined}
                title={onInvite === undefined ? "Inviting is not wired up yet" : undefined}
                onClick={() => onInvite?.(user)}
              >
                Invite
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
