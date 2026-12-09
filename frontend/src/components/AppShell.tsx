/** The header every Authenticated screen sits under, and the socket's lifetime.
 *
 * The connection is opened here rather than at boot because this component
 * renders only behind `RequireAuth`, so a token is held whenever it is mounted
 * and logging out unmounts it. Being Authenticated is what lets us *try* to
 * connect; it is never what makes us Online — see `GLOSSARY.md`. The socket
 * alone decides that, and it may be down while the token is perfectly good.
 */

import { useEffect } from "react";
import { Link, Outlet, useNavigate } from "react-router-dom";

import { ws } from "../api/ws";
import { useAuthStore } from "../store/auth";
import { subscribeConnection, useDisplaced } from "../store/connection";
import { subscribeGame } from "../store/game";
import { subscribeInvites } from "../store/invites";
import { subscribePresence } from "../store/presence";
import { NotificationBell } from "./NotificationBell";
import { Toasts } from "./Toasts";

export function AppShell() {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const disown = useAuthStore((state) => state.disown);
  const displaced = useDisplaced();
  const navigate = useNavigate();

  useEffect(() => {
    const unsubscribers = [
      subscribeConnection(),
      subscribePresence(),
      subscribeInvites(),
      subscribeGame(),
    ];
    const unsubscribeRefusal = ws.onConnectivity((_connectivity, closed) => {
      // The handshake was turned away and the client has stopped retrying, so
      // every screen behind this header is inert from here on. The token is no
      // better over HTTP than it was over the socket, so give it up and let
      // the guard send us to `/login`, which explains itself.
      //
      // Only this one. A `displaced` close leaves the token untouched: the
      // User is still Authenticated, they simply are not Online in this tab.
      if (closed === "unauthenticated") disown();
    });
    ws.connect();

    return () => {
      // Closed before unsubscribing, so the subscriptions are still listening
      // when connectivity goes down and can empty the lists on the way out.
      // Unsubscribing first would leave the last Online Users behind.
      ws.disconnect();
      for (const unsubscribe of unsubscribers) unsubscribe();
      unsubscribeRefusal();
    };
  }, [disown]);

  useEffect(() => {
    // Both Users land in the Game the instant the Invite is Accepted: the
    // Invitee who pressed Accept, and the Inviter, who pressed nothing and
    // would otherwise be left in the lobby staring at an Invite that has gone.
    //
    // Driven by the frame rather than by `store/game.ts` holding the same id,
    // because this has to be a one-off: a Player who walks back to the lobby
    // mid-Game must stay there, and state they are still in a Game would send
    // them straight back.
    return ws.on("invite:resolved", (invite) => {
      if (invite.status !== "accepted" || invite.game_id === null) return;
      void navigate(`/game/${invite.game_id}`);
    });
  }, [navigate]);

  return (
    <div className="shell">
      <header className="shell-header">
        <Link to="/lobby" className="shell-brand">
          Chess
        </Link>
        <div className="shell-actions">
          <NotificationBell />
          {user !== null && <span className="shell-username">{user.username}</span>}
          <button type="button" className="button-quiet" onClick={logout}>
            Log out
          </button>
        </div>
      </header>

      {displaced && (
        <div className="shell-banner" role="status">
          <span>
            Another tab is using your connection, so this one has stopped updating.
          </span>
          {/* Reclaiming is deliberate, never automatic: a tab that reconnected
              by itself would evict the other, which would evict it back, and
              the two would trade the connection forever. */}
          <button
            type="button"
            className="button-quiet"
            onClick={() => {
              ws.connect();
            }}
          >
            Use this tab
          </button>
        </div>
      )}

      <main className="shell-main">
        <Outlet />
      </main>

      {/* Outside `main`, and last, because a toast floats over every screen
          and belongs to none of them. */}
      <Toasts />
    </div>
  );
}
