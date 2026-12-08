/** The header every Authenticated screen sits under. */

import { Link, Outlet } from "react-router-dom";

import { useAuthStore } from "../store/auth";

export function AppShell() {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);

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
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
