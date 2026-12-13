/** The Game on screen: the Position the server holds, and the one we painted
 *  ahead of it.
 *
 * Two Positions, never one. `authority` is the server's, and the server is the
 * only authority on the rules (ADR-0002); `painted` is the Move we drew the
 * instant it was made, so the board does not wait for a round trip. Keeping
 * them in separate fields is what makes a rejection a discard rather than a
 * reconstruction — there is no merge logic anywhere in this file, and every
 * disagreement resolves to `authority`.
 *
 * It lives here and not in `routes/Game.tsx` because a Game's news reaches a
 * Player wherever they are standing: an Opponent can resign while you are in
 * the lobby. `subscribeGame` runs for as long as the connection does, and the
 * board route only reads.
 *
 * The server's own `GameStateData` is stored as it arrives, rather than
 * restated in a shape of this module's own — as `store/presence.ts` holds
 * `User` and `store/invites.ts` holds `PendingInvite`. One shape, one name.
 */

import { create } from "zustand";

// Aliased: `get` is also zustand's reader for this store's own state.
import { get as httpGet } from "../api/http";
import type {
  ClientMessages,
  ClientType,
  GameEndedData,
  GameMoveData,
  GameStateData,
  Unsubscribe,
} from "../api/ws";
import { ws } from "../api/ws";
import { applyMove } from "../position";
import { OFFLINE_MESSAGE, useToastStore } from "./toasts";

/** The Move we have painted and not yet heard back about. */
type Painted = {
  /** The `ref` of the `game:move` we sent, so its `error` can be recognised. */
  ref: string;
  /** The Position the painted Move produced. Discarded whole on a rejection. */
  fen: string;
  ply: number;
};

/** Our own `game:*` frames still waiting for an ack or an `error`.
 *
 * Outside the store: these belong to requests in flight, not to anything that
 * renders. A `ref` is all an `error` carries to say which request it answers,
 * and the socket is shared with Invites, so a refusal has to be recognised as
 * ours before it is acted on.
 */
const ourRefs = new Set<string>();

/** Hydrations started, so a slow one cannot land on top of a newer one. */
let hydrations = 0;

/** Frames from the server that changed the Game we hold, so an answer computed
 *  before one of them cannot overrule it.
 *
 * `GET /api/games/active` and the socket describe the same server moments
 * apart, and the later word has to win: without this, a `game:move` that lands
 * while the request is in flight is undone by the answer.
 *
 * Counted only when a frame actually applied. A frame about a Game we are not
 * holding tells us nothing, and letting it discard a hydration would leave the
 * board with no Position at all — which the route reads as "not your Game".
 */
let adoptions = 0;

type GameState = {
  /** The id of my Game In Progress, or null when I am not in one.
   *
   * The lobby's, not the board's: it is what disables the Invite buttons and
   * offers the way back in. Separate from `authority` because an Accepted
   * Invite names the Game before any snapshot of it has arrived.
   */
  inProgressId: string | null;
  /** The Game as the server last described it, or null for none. */
  authority: GameStateData | null;
  /** Whether a hydration is in flight. The board route must not decide a Game
   *  is not yours while a request that could say otherwise is still out. */
  hydrating: boolean;
  /** The Move we painted, if one is in flight. Its presence blocks input. */
  painted: Painted | null;

  /** Ask `GET /api/games/active` for my Game and adopt the answer.
   *
   * The HTTP half of `game:state`, in the same shape. Needed because the
   * server pushes `game:state` on a handshake and nothing else: a client that
   * has just loaded, or has just walked into a Game an Accepted Invite
   * created, has to ask.
   *
   * Reports whether the server answered at all — not whether it named a Game.
   * "You are in no Game" and "I could not find out" are different answers, and
   * only the first of them should send a Player back to the lobby.
   */
  hydrate: () => Promise<boolean>;
  /** An Accepted Invite brought a Game into being. */
  started: (gameId: string) => void;
  /** Take a snapshot as the whole truth — `game:state` or the endpoint. */
  adopt: (game: GameStateData | null) => void;
  /** `game:move`: one Ply landed, whichever Player made it. */
  played: (move: GameMoveData) => void;
  /** `game:ended`: the Game is over and the board freezes. */
  ended: (ending: GameEndedData) => void;
  /** An `error` answering one of our frames. Reports whether it was ours. */
  refused: (ref: string, fen: string | null) => boolean;
  /** `opponent:online` / `opponent:offline`. */
  opponentPresence: (online: boolean) => void;
  /** Drop every request in flight, because nothing will answer them. */
  forgetRequests: () => void;
  /** Paint `uci` and send it. Reports whether it was painted. */
  move: (uci: string) => boolean;
  /** Concede the Game. The only way a Player leaves one early — ADR-0007. */
  resign: () => void;
  /** Forget everything, for the next User to log in to this tab. */
  clear: () => void;
};

export const useGameStore = create<GameState>((set, get) => ({
  inProgressId: null,
  authority: null,
  hydrating: false,
  painted: null,

  hydrate: async () => {
    const generation = (hydrations += 1);
    const seen = adoptions;
    set({ hydrating: true });
    try {
      const game = await httpGet<GameStateData | null>("/api/games/active");
      // Overtaken, either by a newer request or by news off the socket. Both
      // know more than this answer does, so this one is dropped — but the
      // question was still answered, which is what the caller asked.
      if (generation === hydrations && adoptions === seen) get().adopt(game);
      return true;
    } catch {
      // Leave the board as it was and let the next handshake try again. A
      // Position that is briefly stale beats one wiped by a failed request,
      // and `false` keeps the route from reading a failure as "no Game".
      return false;
    } finally {
      // Only the newest hydration gets to say that nobody is looking any more.
      if (generation === hydrations) set({ hydrating: false });
    }
  },

  started: (gameId) => set({ inProgressId: gameId }),

  adopt: (game) => {
    adoptions += 1;
    ourRefs.clear();
    set((state) => ({
      // Wholesale, never merged. A client that has just reconnected has no
      // idea what it missed, so the snapshot replaces everything — including
      // any Move still painted, which this either already contains or refutes.
      //
      // The one thing it does not replace is a Game we watched finish. The
      // server reports only a Game In Progress, so `null` means "you are in no
      // Game In Progress" — not "that Game never happened", which is what
      // wiping it would say. A Finished Game cannot change, so holding it is
      // not a merge; it is declining to delete a Result on a reconnect and
      // bounce a Player off the screen that is telling them they won.
      //
      // A Game that ends *during* an outage is the one case with no happy
      // answer: `game:ended` went to a socket that no longer existed, and
      // nothing can report a Result the server will not name. That Game is
      // still In Progress here, so it is wiped and the Player lands back in
      // the lobby — honest, if abrupt.
      authority: game ?? (state.authority?.status === "finished" ? state.authority : null),
      inProgressId: game?.game_id ?? null,
      painted: null,
    }));
  },

  played: (move) =>
    set((state) => {
      const { authority } = state;
      // Not the Game we are holding. With one Game per User In Progress, not a
      // Move of ours either — and nothing was adopted, so a hydration still in
      // flight knows more about this board than we do.
      if (authority === null || authority.game_id !== move.game_id) return state;
      adoptions += 1;
      return {
        authority: {
          ...authority,
          fen: move.fen,
          ply: move.ply,
          // The Clocks travel with the Move that spent them, so a Player
          // watching their Opponent move sees both readouts corrected by the
          // same frame that moves the piece.
          white_ms: move.white_ms,
          black_ms: move.black_ms,
          now: move.now,
        },
        // Confirmed truth, whoever made it, so the Move we painted has nothing
        // left to say: either this is it, or an `error` for it is on its way.
        painted: null,
      };
    }),

  ended: (ending) =>
    set((state) => {
      // The Game is over wherever its Players are standing — a Player sitting
      // in the lobby is told this too, when their Opponent resigns.
      const inProgressId =
        state.inProgressId === ending.game_id ? null : state.inProgressId;

      const { authority } = state;
      if (authority === null || authority.game_id !== ending.game_id) return { inProgressId };
      adoptions += 1;
      return {
        inProgressId,
        authority: {
          ...authority,
          fen: ending.fen,
          // `ply` is left alone: a checkmate's `game:move` has already
          // advanced it, and a Resignation appends no Move to advance it by.
          status: "finished",
          result: ending.result,
          termination: ending.termination,
        },
        painted: null,
      };
    }),

  refused: (ref, fen) => {
    if (!ourRefs.delete(ref)) return false;

    adoptions += 1;
    set((state) => {
      const { authority, painted } = state;
      // A refused Resignation — the Game had already finished. Nothing was
      // painted for it, so there is nothing to discard.
      if (painted === null || painted.ref !== ref) return state;
      // The discard, which is the whole reason the two Positions are separate
      // fields. No reconstruction and no merge: ADR-0002.
      if (authority === null || fen === null) return { painted: null };
      // The Position the server holds replaces ours outright. Its Ply is not
      // derived from it — `error` carries no Ply, and inventing one here would
      // be a second reckoning of a number the Move log alone owns (ADR-0003).
      // The hydration in `subscribeGame` fetches the server's own instead.
      return { painted: null, authority: { ...authority, fen } };
    });
    return true;
  },

  opponentPresence: (online) =>
    set((state) =>
      state.authority === null
        ? state
        : { authority: { ...state.authority, opponent_online: online } },
    ),

  forgetRequests: () => {
    ourRefs.clear();
    set({ painted: null });
  },

  move: (uci) => {
    const { authority, painted } = get();
    // One optimistic Move at a time. Two in flight cannot be rolled back
    // independently — the second was painted on top of the first — so input
    // stays blocked until this one is confirmed or refused.
    if (authority === null || painted !== null) return false;
    if (authority.status !== "in_progress") return false;

    // `chess.js` for responsiveness only: a Move it rejects is one not worth a
    // round trip, and a Move it accepts is still the server's to judge.
    const after = applyMove(authority.fen, uci);
    if (after === null) return false;

    const ply = authority.ply + 1;
    const ref = send("game:move", { game_id: authority.game_id, ply, uci });
    if (ref === null) return false;
    set({ painted: { ref, fen: after, ply } });
    return true;
  },

  resign: () => {
    const { authority } = get();
    if (authority === null || authority.status !== "in_progress") return;
    send("game:resign", { game_id: authority.game_id });
  },

  clear: () => {
    ourRefs.clear();
    // Invalidates any hydration in flight, which would otherwise answer into
    // an empty store and hand the next User this one's Game.
    hydrations += 1;
    set({ inProgressId: null, authority: null, hydrating: false, painted: null });
  },
}));

/** Send one `game:*` frame, remembering its `ref`. Null if it did not go.
 *
 * A frame is never queued for a later flush (see `api/ws.ts`), so a socket
 * that is down means the request simply did not happen — and the User has to
 * be told, because they just watched themselves press something.
 */
function send<T extends ClientType>(type: T, data: ClientMessages[T]): string | null {
  let ref: string;
  try {
    ref = ws.send(type, data);
  } catch {
    useToastStore.getState().push(OFFLINE_MESSAGE);
    return null;
  }
  ourRefs.add(ref);
  return ref;
}

/** The id of my Game In Progress, or null. */
export function useGameInProgress(): string | null {
  return useGameStore((state) => state.inProgressId);
}

/** The Game as the server last described it, or null for none.
 *
 * Named for ADR-0002: this is the Position, the Status and the Result that
 * count, and anything the board shows that disagrees with it is a guess.
 */
export function useAuthority(): GameStateData | null {
  return useGameStore((state) => state.authority);
}

/** The Position we painted and have not yet heard back about, if there is one.
 *
 * Its presence is also what blocks further input: two optimistic Moves cannot
 * be rolled back independently, so the second is not allowed to exist.
 */
export function usePaintedFen(): string | null {
  return useGameStore((state) => state.painted?.fen ?? null);
}

/** Keep the store in step with the socket, for as long as the connection lives.
 *
 * Subscribe before `ws.connect()`: `game:state` arrives unprompted on every
 * handshake, so a subscription that starts after one has been delivered would
 * sit on a board the server has already described.
 */
export function subscribeGame(): Unsubscribe {
  const store = useGameStore.getState();
  const { push } = useToastStore.getState();

  /** Forget the request this frame answers, if it answers one of ours. */
  function settle(ref: string | null): void {
    if (ref !== null) ourRefs.delete(ref);
  }

  const unsubscribers = [
    ws.on("auth:ok", () => {
      // Again on every handshake, alongside the pushed `game:state` below and
      // not instead of it. The push is sent only when the server has a Game In
      // Progress to send, so its *absence* says nothing; this asks outright,
      // which is the only way `inProgressId` is ever cleared after an outage
      // in which the Game went away.
      void store.hydrate();
    }),

    ws.on("invite:resolved", (invite) => {
      // `game_id` is set on an Accepted Invite and on no other (ADR-0006). The
      // snapshot follows from the board route's own hydration; this is only so
      // the lobby stops offering Invites the instant the Game exists.
      if (invite.status === "accepted" && invite.game_id !== null) store.started(invite.game_id);
    }),

    ws.on("game:state", (game) => {
      store.adopt(game);
    }),

    ws.on("game:move", (move, ref) => {
      settle(ref);
      store.played(move);
    }),

    ws.on("game:ended", (ending, ref) => {
      settle(ref);
      store.ended(ending);
    }),

    ws.on("opponent:online", () => {
      store.opponentPresence(true);
    }),

    ws.on("opponent:offline", () => {
      store.opponentPresence(false);
    }),

    ws.on("error", (data, ref) => {
      if (ref === null || !store.refused(ref, data.fen)) return;
      // The board has already snapped back to the Position the server named,
      // which on its own looks like the Move failed to register.
      push(data.message);
      // And then the Ply, which the refusal does not carry. Usually it is
      // already right — a `stale_ply` means a Move of our Opponent's landed,
      // and the `game:move` that announced it has been and gone. This is for
      // when it is not, and it asks the one place that knows (ADR-0003).
      void store.hydrate();
    }),

    ws.onConnectivity((connectivity) => {
      if (connectivity === "open") return;
      // Nothing is going to answer a frame that was in flight across a drop,
      // so a Move still painted would stay painted for the whole outage. The
      // Position the reconnect brings is the truth whether the server took
      // that Move or not, so discard it and wait for it.
      //
      // `inProgressId` is left alone on purpose: a Player going offline does
      // not change a Game that is In Progress (ADR-0007), so a drop must not
      // take the way back into it away.
      store.forgetRequests();
    }),
  ];

  // On load, over HTTP, before the socket has been anywhere — the lobby needs
  // to know about a Game that outlived a refresh, and the socket cannot say so
  // until it is up.
  void store.hydrate();

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    // The next User to log in to this tab is not playing this Game.
    store.clear();
  };
}
