/** Whether the socket is up, and why it gave up when it did.
 *
 * Its own store because two screens need it for different reasons: the shell
 * announces a connection another tab took, and the lobby has to stop claiming
 * nobody is Online when the truth is that it cannot tell. Being Authenticated
 * is not in here at all — see `GLOSSARY.md`; a token can be perfectly good
 * while this says `closed`.
 */

import { create } from "zustand";

import { ws, type CloseReason, type Connectivity, type Unsubscribe } from "../api/ws";

type ConnectionState = {
  connectivity: Connectivity;
  /** Why the socket stopped for good, or null while it is still trying. */
  closed: CloseReason | null;
};

export const useConnectionStore = create<ConnectionState>(() => ({
  connectivity: "closed",
  closed: null,
}));

/** Whether the socket is up, still trying, or down. */
export function useConnectivity(): Connectivity {
  return useConnectionStore((state) => state.connectivity);
}

/** Whether another socket for this User has taken the connection over. */
export function useDisplaced(): boolean {
  return useConnectionStore((state) => state.closed === "displaced");
}

/** Mirror the socket's connectivity into the store while the connection lives. */
export function subscribeConnection(): Unsubscribe {
  return ws.onConnectivity((connectivity, closed) => {
    useConnectionStore.setState({ connectivity, closed });
  });
}
