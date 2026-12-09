/** Which Game of mine is In Progress.
 *
 * Only its id, for now. Issue 10 grows this store into the board's state — the
 * confirmed Position, the Ply, my Colour, the Result — and this is the seed of
 * it. Issue 08 needs just the id, for the two things the lobby owes a User who
 * is already playing: no Invite buttons, since at most one Game per User is In
 * Progress and neither side could accept (ADR-0006), and a way back in.
 *
 * Fed by `invite:resolved`, because an Accepted Invite is the only thing that
 * brings a Game into being. That makes it good for this session only: the
 * Game outlives a refresh but this does not, and `GET /api/games/active` —
 * which is what restores it — arrives with issue 09.
 */

import { create } from "zustand";

import { ws, type Unsubscribe } from "../api/ws";

type GameState = {
  /** The id of my Game In Progress, or null when I am not in one. */
  inProgressId: string | null;
  /** An Accepted Invite brought a Game into being. */
  started: (gameId: string) => void;
  clear: () => void;
};

export const useGameStore = create<GameState>(() => ({
  inProgressId: null,

  started: (gameId) => useGameStore.setState({ inProgressId: gameId }),

  clear: () => useGameStore.setState({ inProgressId: null }),
}));

/** The id of my Game In Progress, or null. */
export function useGameInProgress(): string | null {
  return useGameStore((state) => state.inProgressId);
}

/** Keep the store in step with the socket, for as long as the connection lives.
 *
 * Nothing here reacts to connectivity. A Player going offline does not change
 * a Game that is In Progress — see `GLOSSARY.md` and ADR-0007 — so a drop must
 * not take the way back into it away.
 */
export function subscribeGame(): Unsubscribe {
  const { started, clear } = useGameStore.getState();

  const unsubscribe = ws.on("invite:resolved", (invite) => {
    // `game_id` is set on an Accepted Invite and on no other (ADR-0006).
    if (invite.status === "accepted" && invite.game_id !== null) started(invite.game_id);
  });

  return () => {
    unsubscribe();
    // The next User to log in to this tab is not playing this Game.
    clear();
  };
}
