/** Who else is Online, as the socket reports it.
 *
 * Online is not Authenticated — see `GLOSSARY.md`. This store is derived purely
 * from live sockets, so a User holding a valid token in a closed tab is simply
 * absent from it, and the list is emptied the moment *our* socket drops: a
 * client with no connection has no idea who is still there.
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { ws, type Unsubscribe, type User } from "../api/ws";

type PresenceState = {
  /** The Online Users other than us, by id.
   *
   * Keyed rather than listed: a `presence:joined` for a User already here must
   * replace them and not add a second row, and `presence:left` names a User,
   * never a position.
   */
  byId: Record<string, User>;
  /** Take `presence:list` as the whole truth. Sent once per handshake. */
  reset: (users: User[]) => void;
  /** `presence:joined`. */
  joined: (user: User) => void;
  /** `presence:left`. */
  left: (user: User) => void;
  /** Forget everyone, because Online is no longer knowable from here. */
  clear: () => void;
};

export const usePresenceStore = create<PresenceState>((set) => ({
  byId: {},

  reset: (users) => set({ byId: Object.fromEntries(users.map((user) => [user.id, user])) }),

  joined: (user) => set((state) => ({ byId: { ...state.byId, [user.id]: user } })),

  left: (user) =>
    set((state) => {
      if (!(user.id in state.byId)) return state;
      const byId = { ...state.byId };
      delete byId[user.id];
      return { byId };
    }),

  clear: () => set({ byId: {} }),
}));

/** The Online Users, ordered for display.
 *
 * `useShallow` because the array is built afresh on every call: without it the
 * new identity reads as a change and the lobby re-renders without end.
 */
export function useOnlineUsers(): User[] {
  return usePresenceStore(useShallow((state) => Object.values(state.byId).sort(byUsername)));
}

/** Keep the store in step with the socket, for as long as the connection lives.
 *
 * Subscribe before `ws.connect()` and unsubscribe with `ws.disconnect()`:
 * `presence:list` arrives once per handshake, so a subscription that starts
 * after one has already been delivered would sit on an empty list until the
 * next reconnect.
 */
export function subscribePresence(): Unsubscribe {
  const { reset, joined, left, clear } = usePresenceStore.getState();

  // Our own id, learned from the frame the server opens with. The server
  // already leaves us out of `presence:list` and of the `presence:joined` it
  // fans out, but the lobby is a list of people to Invite and we are not one of
  // them, so the exclusion is enforced on this side too.
  let selfId: string | null = null;

  const unsubscribers = [
    ws.on("auth:ok", (user) => {
      selfId = user.id;
    }),
    ws.on("presence:list", ({ users }) => {
      reset(users.filter((user) => user.id !== selfId));
    }),
    ws.on("presence:joined", (user) => {
      if (user.id !== selfId) joined(user);
    }),
    ws.on("presence:left", (user) => {
      left(user);
    }),
    // A socket that is not open leaves us with a list we cannot trust, and a
    // stale row would offer an Invite to a User who is long gone. The next
    // handshake's `presence:list` repopulates it.
    ws.onConnectivity((connectivity) => {
      if (connectivity !== "open") clear();
    }),
  ];

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}

function byUsername(a: User, b: User): number {
  return a.username.localeCompare(b.username);
}
