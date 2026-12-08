/** Route guards. Both wait for `restore()` before deciding.
 *
 * Without the wait, a refresh would bounce an Authenticated User to `/login`
 * in the moment before `GET /api/me` answers.
 *
 * These gate on Authenticated, never Online: Online needs a live socket, and
 * there is none until issue 05.
 */

import { Navigate, Outlet } from "react-router-dom";

import { useAuthStore } from "../store/auth";

type Gate = "checking" | "authenticated" | "anonymous";

function useGate(): Gate {
  const token = useAuthStore((state) => state.token);
  const ready = useAuthStore((state) => state.ready);

  if (!ready) return "checking";
  return token === null ? "anonymous" : "authenticated";
}

/** Let an Authenticated User through, send everyone else to `/login`. */
export function RequireAuth() {
  const gate = useGate();

  if (gate === "checking") return <Checking />;
  if (gate === "anonymous") return <Navigate to="/login" replace />;
  return <Outlet />;
}

/** Keep an Authenticated User off the auth screens. */
export function RedirectIfAuthed() {
  const gate = useGate();

  if (gate === "checking") return <Checking />;
  if (gate === "authenticated") return <Navigate to="/lobby" replace />;
  return <Outlet />;
}

function Checking() {
  return (
    <div className="checking" role="status">
      Loading…
    </div>
  );
}
