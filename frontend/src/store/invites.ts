/** The Pending Invites addressed to me, and the Invites I have out.
 *
 * This is the durable half of `spec.md#notifications`. The bell's list lives
 * here and never in a component: an Invite that arrives while the User is
 * mid-refresh was pushed to a socket that no longer exists, so the list is
 * hydrated from `GET /api/invites/pending` on every handshake and only then
 * maintained by `invite:received`, `invite:resolved` and `invite:cancelled`.
 *
 * There is no Notification entity — see `GLOSSARY.md`. The bell renders
 * Invites, and the only thing counted is a **Pending** one addressed to me.
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

// Aliased: `get` is also zustand's reader for this store's own state.
import { get as httpGet } from "../api/http";
import { INVITEE_OFFLINE, ws, type PendingInvite, type Unsubscribe, type User } from "../api/ws";
import { useToastStore } from "./toasts";

/** One `invite:*` request still waiting for its ack or its `error`.
 *
 * Outside the store: these belong to requests in flight, not to anything that
 * renders. An `error` frame carries a code and a message and no payload, so
 * the request it answers is the only thing that still knows what was asked —
 * which Invitee a refusal is about, or which row to re-enable.
 */
type InFlight =
  | { kind: "send"; invitee: User }
  | { kind: "answer"; inviteId: string };

const inFlight = new Map<string, InFlight>();

/** Hydrations started, so a slow one cannot land on top of a newer one. */
let hydrations = 0;

/** What to tell a User whose request never left the building. */
const OFFLINE_MESSAGE = "You are not connected, so that could not be sent.";

type InvitesState = {
  /** The Pending Invites addressed to me, by id — the whole of the bell.
   *
   * Keyed rather than listed: an Invite goes away by id, from a frame that
   * names no position, and a hydration has to be able to merge by identity.
   */
  byId: Record<string, PendingInvite>;
  /** What the socket has said about an Invite since the current hydration
   *  began — the Invite itself if it arrived, `null` if it went away.
   *
   * `GET /api/invites/pending` is answered from a snapshot taken before this
   * news, so it does not get to overrule it. Without this, an Invite that
   * arrives while the request is in flight is dropped by the answer, and one
   * that is cancelled is resurrected by it.
   */
  decided: Record<string, PendingInvite | null>;
  /** Invites with an answer in flight. Both their buttons are disabled.
   *
   * In the store and not the row, because the row is rebuilt on every frame
   * and a double-clicked Accept would otherwise send two `invite:accept`.
   */
  answering: Record<string, true>;
  /** Users I have an Invite out to, by their id — in flight or still Pending.
   *
   * Inviting them again would only earn a `duplicate_invite`, so the lobby
   * says so instead of offering it.
   */
  outbound: Record<string, true>;

  /** Replace the bell from `GET /api/invites/pending`. Call on every handshake. */
  hydrate: () => Promise<void>;
  /** `invite:received`. */
  received: (invite: PendingInvite) => void;
  /** An Invite has stopped being Pending — Accepted, Rejected or Cancelled —
   *  so it leaves the bell, whatever moved it. */
  dropped: (inviteId: string) => void;
  /** Answer an Invite addressed to me. Ignored while one is already in flight.
   *
   * Reports whether the frame went out, because Accept navigates on the
   * strength of it: a socket that is down leaves the Invite unanswered and
   * still worth showing.
   */
  answer: (inviteId: string, action: "accept" | "reject") => boolean;
  /** The answer was refused, so the row may be pressed again. */
  answerRefused: (inviteId: string) => void;
  /** Offer a Game to one Online User. Ignored while I already have one out. */
  send: (invitee: User) => void;
  /** My Invite to this User is no longer Pending. */
  outboundEnded: (inviteeId: string) => void;
  /** Forget every Invite I have out, because I cannot know their fate. */
  forgetOutbound: () => void;
  /** Forget everything, for the next User to log in to this tab. */
  clear: () => void;
};

export const useInvitesStore = create<InvitesState>((set, get) => ({
  byId: {},
  decided: {},
  answering: {},
  outbound: {},

  hydrate: async () => {
    const generation = (hydrations += 1);
    // Cleared at the *start* of the hydration, not the end. `decided` exists
    // to outrank the snapshot this request is about to be answered from, and
    // news older than the request is already in that snapshot.
    set({ decided: {} });

    let fetched: PendingInvite[];
    try {
      fetched = await httpGet<PendingInvite[]>("/api/invites/pending");
    } catch {
      // Leave the bell as it was and let the next handshake try again. A badge
      // that is briefly stale beats one that empties itself because a request
      // failed — the Invites are still there, and still answerable.
      return;
    }
    if (generation !== hydrations) return;

    set((state) => {
      const byId: Record<string, PendingInvite> = {};
      for (const invite of fetched) byId[invite.id] = invite;
      for (const [id, invite] of Object.entries(state.decided)) {
        if (invite === null) delete byId[id];
        else byId[id] = invite;
      }
      // An answer in flight for an Invite this hydration says is gone will
      // never be acked, so its flag would keep a row disabled for good.
      const answering: Record<string, true> = {};
      for (const id of Object.keys(state.answering)) if (id in byId) answering[id] = true;
      return { byId, decided: {}, answering };
    });
  },

  received: (invite) =>
    set((state) => ({
      byId: { ...state.byId, [invite.id]: invite },
      decided: { ...state.decided, [invite.id]: invite },
    })),

  dropped: (inviteId) =>
    set((state) => {
      const byId = { ...state.byId };
      delete byId[inviteId];
      const answering = { ...state.answering };
      delete answering[inviteId];
      return { byId, answering, decided: { ...state.decided, [inviteId]: null } };
    }),

  answer: (inviteId, action) => {
    if (get().answering[inviteId] === true) return false;

    const type = action === "accept" ? "invite:accept" : "invite:reject";
    let ref: string;
    try {
      ref = ws.send(type, { invite_id: inviteId });
    } catch {
      useToastStore.getState().push(OFFLINE_MESSAGE);
      return false;
    }
    inFlight.set(ref, { kind: "answer", inviteId });
    set((state) => ({ answering: { ...state.answering, [inviteId]: true } }));
    return true;
  },

  answerRefused: (inviteId) =>
    set((state) => {
      const answering = { ...state.answering };
      delete answering[inviteId];
      return { answering };
    }),

  send: (invitee) => {
    if (get().outbound[invitee.id] === true) return;

    let ref: string;
    try {
      ref = ws.send("invite:send", { invitee_id: invitee.id });
    } catch {
      useToastStore.getState().push(OFFLINE_MESSAGE);
      return;
    }
    inFlight.set(ref, { kind: "send", invitee });
    // Before the ack, so a second press in the same instant finds it here.
    set((state) => ({ outbound: { ...state.outbound, [invitee.id]: true } }));
  },

  outboundEnded: (inviteeId) =>
    set((state) => {
      const outbound = { ...state.outbound };
      delete outbound[inviteeId];
      return { outbound };
    }),

  forgetOutbound: () => set({ outbound: {} }),

  clear: () => set({ byId: {}, decided: {}, answering: {}, outbound: {} }),
}));

/** The Pending Invites addressed to me, newest first.
 *
 * `useShallow` because the array is built afresh on every call: without it the
 * new identity reads as a change and the bell re-renders without end.
 */
export function usePendingInvites(): PendingInvite[] {
  return useInvitesStore(useShallow((state) => Object.values(state.byId).sort(newestFirst)));
}

/** Whether this Invite has an answer in flight, so neither button may fire. */
export function useAnswering(inviteId: string): boolean {
  return useInvitesStore((state) => state.answering[inviteId] === true);
}

/** Whether I already have an Invite out to this User. */
export function useInvited(userId: string): boolean {
  return useInvitesStore((state) => state.outbound[userId] === true);
}

/** Fill the bell, and keep it in step with the socket for as long as it lives.
 *
 * Subscribe before `ws.connect()`: the second hydration hangs off `auth:ok`, so
 * a subscription that starts after one has been delivered would miss it.
 */
export function subscribeInvites(): Unsubscribe {
  const { hydrate, received, dropped, answerRefused, outboundEnded, forgetOutbound, clear } =
    useInvitesStore.getState();
  const { push } = useToastStore.getState();

  // Which side of an Invite we are on decides what we are told about it: only
  // the Inviter hears that it was Rejected, because the Invitee is the one who
  // pressed the button. Learned from the frame the server opens with.
  let selfId: string | null = null;

  /** Forget the request this frame answers, if it answers one of ours. */
  function settle(ref: string | null): void {
    if (ref !== null) inFlight.delete(ref);
  }

  const unsubscribers = [
    ws.on("auth:ok", (user) => {
      selfId = user.id;
      // Again on every handshake, including the first, and not instead of the
      // hydration on load below. An Invite sent between that request being
      // answered and this socket being registered was pushed to a connection
      // that did not exist yet, so nothing but a second look would ever find
      // it — and on a *re*connect, that window is the whole outage.
      void hydrate();
    }),

    // The Inviter's ack. Nothing to record — `send` already noted the Invite
    // as outbound — but the request is no longer in flight.
    ws.on("invite:sent", (_invite, ref) => {
      settle(ref);
    }),

    ws.on("invite:received", (invite) => {
      received(invite);
    }),

    ws.on("invite:resolved", (invite, ref) => {
      settle(ref);
      dropped(invite.id);
      if (invite.inviter.id !== selfId) return;

      outboundEnded(invite.invitee.id);
      // Accepted needs no toast: both Users are about to land in the Game.
      if (invite.status === "rejected") push(`${invite.invitee.username} rejected your invite`);
    }),

    ws.on("invite:cancelled", (invite, ref) => {
      settle(ref);
      dropped(invite.id);
      // Cancelled by its Inviter, superseded by an Accept, or left behind by
      // an Inviter who went offline — one frame for all three, so the toast
      // says only what is true of every one of them.
      if (invite.inviter.id === selfId) {
        outboundEnded(invite.invitee.id);
        push(`your invite to ${invite.invitee.username} was cancelled`);
      } else {
        push(`${invite.inviter.username}'s invite was cancelled`);
      }
    }),

    ws.on("error", (data, ref) => {
      if (ref === null) return;
      const request = inFlight.get(ref);
      if (request === undefined) return;
      inFlight.delete(ref);

      if (request.kind === "answer") {
        // Usually because the Invite was superseded or cancelled a moment ago,
        // in which case the frame that said so has already taken the row away.
        answerRefused(request.inviteId);
        push(data.message);
        return;
      }
      outboundEnded(request.invitee.id);
      push(
        data.code === INVITEE_OFFLINE
          ? `${request.invitee.username} is offline`
          : data.message,
      );
    }),

    ws.onConnectivity((connectivity) => {
      if (connectivity === "open") return;
      // The server cancels a User's outbound Pending Invites the moment they
      // go offline, so none of ours survived this drop, and nothing is ever
      // going to answer a request that was in flight across it.
      //
      // The bell itself is left alone: it is durable, a refresh drops the
      // socket for a moment, and the next handshake re-hydrates it anyway.
      inFlight.clear();
      forgetOutbound();
    }),
  ];

  // On load, over HTTP, before the socket has been anywhere. The bell is the
  // durable layer of `spec.md#notifications` and may not be left depending on
  // the transient one: a User whose socket will not come up still has Invites
  // waiting, and a badge reading zero would be a lie about the Invites rather
  // than the truth about the connection.
  void hydrate();

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    inFlight.clear();
    // The next User to log in to this tab is not the one these belong to.
    clear();
  };
}

/** Newest first, which is the order a notification list is read in.
 *
 * Parsed rather than compared as text: `created_at` is an ISO 8601 instant, and
 * two of them that are written differently — `Z` against `+00:00` — still have
 * to order by when they happened.
 */
function newestFirst(a: PendingInvite, b: PendingInvite): number {
  return Date.parse(b.created_at) - Date.parse(a.created_at);
}
