/** The header every Authenticated screen sits under, and the socket's lifetime.
 *
 * The connection is opened here rather than at boot because this component
 * renders only behind `RequireAuth`, so a token is held whenever it is mounted
 * and logging out unmounts it. Being Authenticated is what lets us *try* to
 * connect; it is never what makes us Online — see `GLOSSARY.md`. The socket
 * alone decides that, and it may be down while the token is perfectly good.
 */

import { useEffect } from "react";
import { Link, Outlet } from "react-router-dom";

import { ws } from "../api/ws";
import { useAuthStore } from "../store/auth";
import { subscribeConnection, useDisplaced } from "../store/connection";
import { subscribePresence } from "../store/presence";

export function AppShell() {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const disown = useAuthStore((state) => state.disown);
  const displaced = useDisplaced();

  useEffect(() => {
    const unsubscribers = [subscribeConnection(), subscribePresence()];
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

  return (
    <div className="shell">
      <header className="shell-header">
        <Link to="/lobby" className="shell-brand">
          Chess
        </Link>
        <div className="shell-actions">
          {/* Issue 08 puts the notification bell here. */}
          <div className="shell-bell-slot" />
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
    </div>
  );
}
