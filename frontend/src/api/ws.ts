/** The single socket every mutation travels over — ADR-0004.
 *
 * One connection for the whole app, so this module exports an instance and not
 * a class. Components subscribe by message `type` and unsubscribe on unmount;
 * nobody holds the `WebSocket` itself.
 *
 * The token goes in the first frame, never in the query string: a browser
 * cannot set an `Authorization` header when opening a WebSocket, and a
 * `?token=` lands in access and proxy logs. The server closes a connection that
 * has not authenticated within five seconds, so `auth` is sent on open before
 * anything else.
 */

import { getToken } from "./token";

/** A User as the lobby sees them: who they are, and nothing else.
 *
 * Narrower than the `User` in `store/auth`, which is the whole of `GET /api/me`
 * for the User holding the token. Import this one aliased where both are in
 * scope.
 */
export type User = {
  id: string;
  username: string;
};

/** An Invite that has been sent and not yet answered.
 *
 * One shape for three sources — `invite:sent`, `invite:received` and
 * `GET /api/invites/pending` — so the bell never has to tell them apart.
 */
export type PendingInvite = {
  id: string;
  inviter: User;
  invitee: User;
  created_at: string;
};

/** How an Invite ended. Pending is absent on purpose: these are the Statuses
 *  an Invite can be in once it has stopped being Pending. */
export type SettledStatus = "accepted" | "rejected" | "cancelled";

/** An Invite that has ended, and what it left behind.
 *
 * `game_id` is set only when the Status is `accepted` — there is no Game until
 * an Invite is Accepted (ADR-0006).
 */
export type ResolvedInvite = {
  id: string;
  inviter: User;
  invitee: User;
  status: SettledStatus;
  game_id: string | null;
};

/** Which side of a Game a Player takes. */
export type Colour = "white" | "black";

/** The phase a Game is in. A Finished Game's board is frozen. */
export type GameStatus = "in_progress" | "finished";

/** How a Game ended for its Players. Set only once the Game is Finished. */
export type GameResult = "white_won" | "black_won" | "draw";

/** What produced a Game's Result. */
export type Termination =
  | "checkmate"
  | "stalemate"
  | "resignation"
  | "timeout"
  | "insufficient_material"
  | "fifty_move";

/** A whole Game as one of its two Players sees it.
 *
 * `colour` and `opponent` are relative to whoever is being told, which is what
 * lets one shape serve a reconnecting Player and `GET /api/games/active` alike.
 * Adopted wholesale and never merged — see `store/game.ts`.
 */
export type GameStateData = {
  game_id: string;
  /** The Position the server holds — the only one that counts (ADR-0002). */
  fen: string;
  /** How many Moves are in the log. The next Move is this plus one. */
  ply: number;
  /** Which side *you* are, so the board knows which way round to sit. */
  colour: Colour;
  status: GameStatus;
  result: GameResult | null;
  termination: Termination | null;
  opponent: User;
  /** Whether the Opponent has a live connection right now. The Game waits for
   *  a Player who has gone (ADR-0007) — but their Clock does not, so this
   *  drives a banner and nothing else. */
  opponent_online: boolean;
  /** White's Clock in milliseconds, as of `now`. */
  white_ms: number;
  /** Black's Clock in milliseconds, as of `now`. */
  black_ms: number;
  /** The server's own stamp for the two Clocks above, ISO 8601.
   *
   * The client counts down from these between frames and is corrected by every
   * frame that carries them. The server remains the only timekeeper
   * (ADR-0008): a countdown that reaches zero here declares nothing and waits
   * for `game:ended`.
   */
  now: string;
};

/** One Ply, as it landed. Both Players are sent the same payload. */
export type GameMoveData = {
  game_id: string;
  ply: number;
  uci: string;
  san: string;
  /** The Position after the Move, so a client can resync without replaying. */
  fen: string;
  /** White's Clock in milliseconds, as this Move left it. */
  white_ms: number;
  /** Black's Clock in milliseconds, as this Move left it. */
  black_ms: number;
  /** When the Move was played, ISO 8601 — which is also the instant the
   *  Opponent's Clock started running. */
  now: string;
};

/** How a Game finished. The board freezes — see `GLOSSARY.md`, *Finished*.
 *
 * Carries the final Position because a Resignation appends no Move, so this can
 * be the only frame that announces it.
 */
export type GameEndedData = {
  game_id: string;
  result: GameResult;
  termination: Termination;
  fen: string;
};

/** One refused frame, named by a code the client may branch on.
 *
 * `fen` is the server's authoritative Position, on a refusal that has one. The
 * client paints a Move before sending it (ADR-0002), so a refusal has to say
 * what to revert to. Null for every refusal that is not about a Game.
 */
export type ErrorData = {
  code: string;
  message: string;
  fen: string | null;
};

/** Server → client frames, keyed by `type`. */
export type ServerMessages = {
  "auth:ok": User;
  "presence:list": { users: User[] };
  "presence:joined": User;
  "presence:left": User;
  "invite:sent": PendingInvite;
  "invite:received": PendingInvite;
  "invite:resolved": ResolvedInvite;
  "invite:cancelled": ResolvedInvite;
  "game:state": GameStateData;
  "game:move": GameMoveData;
  "game:ended": GameEndedData;
  "opponent:online": User;
  "opponent:offline": User;
  pong: Record<string, never>;
  error: ErrorData;
};

/** Client → server frames, keyed by `type`. */
export type ClientMessages = {
  auth: { token: string };
  ping: Record<string, never>;
  "invite:send": { invitee_id: string };
  "invite:accept": { invite_id: string };
  "invite:reject": { invite_id: string };
  "invite:cancel": { invite_id: string };
  /** No FEN, deliberately and permanently: the server derives the Position
   *  from its own log and the client's view of it is never an input (ADR-0002).
   *  `ply` is the optimistic concurrency token from ADR-0003. */
  "game:move": { game_id: string; ply: number; uci: string };
  "game:resign": { game_id: string };
};

/** The Invitee has no live connection, so the Invite could not reach them.
 *
 * The one refusal code the client words itself. The server's message cannot
 * name the Invitee — it will not say whether a guessed id belongs to anybody —
 * and the sender knows which row they pressed.
 */
export const INVITEE_OFFLINE = "invitee_offline";

export type ServerType = keyof ServerMessages;
export type ClientType = keyof ClientMessages;

/** Receives one frame's `data`, plus the `ref` it echoes if it answers a request. */
export type Handler<T extends ServerType> = (data: ServerMessages[T], ref: string | null) => void;

/** Whether the socket is up.
 *
 * Not named `Status`: `GLOSSARY.md` gives **Status** to the phase of a Game or
 * an Invite, and `GameStatus` above is that one.
 */
export type Connectivity = "closed" | "connecting" | "open";

/** Why the socket will not be coming back, on the close that gave up for good.
 *
 * `unauthenticated` — the server would not take our token. No retry changes
 * that, so the app has to stop claiming to be Authenticated and say why.
 * `displaced` — another socket for this User took the connection over.
 *
 * Named reasons rather than the raw close code: the numbers belong to this
 * module, and a caller comparing against `4401` would be reimplementing the
 * decision this module has already made.
 */
export type CloseReason = "unauthenticated" | "displaced";

/** Told the new connectivity, and why, when a close was the end of the line.
 *
 * The reason is how a terminal close becomes visible to the app: without it
 * the client would simply stop trying in silence, leaving a screen that looks
 * merely quiet.
 */
export type ConnectivityHandler = (
  connectivity: Connectivity,
  closed: CloseReason | null,
) => void;

/** Unsubscribes the handler it came from. Safe to call twice. */
export type Unsubscribe = () => void;

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";
const WS_URL = `${API_URL.replace(/^http/, "ws")}/api/ws`;

const RECONNECT_BASE_MS = 500;
const RECONNECT_CAP_MS = 30_000;

const CLOSE_NORMAL = 1000;
/** The server refused our token. */
const CLOSE_UNAUTHENTICATED = 4401;
/** Another socket for this User took the connection over. */
const CLOSE_DISPLACED = 4409;

/** Close codes that mean "do not come back", and what to call each one.
 *
 * Retrying a `4401` spins until the User logs in again. Retrying a `4409`
 * starts a displacement war between two tabs that neither ever wins — each
 * reconnect evicts the other, forever.
 */
const FINAL_CLOSE_REASONS = new Map<number, CloseReason>([
  [CLOSE_UNAUTHENTICATED, "unauthenticated"],
  [CLOSE_DISPLACED, "displaced"],
]);

/** How long a connection gets to open *and* be acknowledged before we retry.
 *
 * Without this the reconnect loop can stall indefinitely. A `WebSocket` whose
 * TCP connect is accepted but whose upgrade never completes — a proxy, a
 * published container port with nothing behind it, a half-dead server — fires
 * neither `onopen` nor `onclose`, so the backoff never gets its turn. The
 * deadline runs until `auth:ok` rather than until open, because a server that
 * accepts the socket and then says nothing is just as dead.
 */
const CONNECT_TIMEOUT_MS = 10_000;

type AnyHandler = (data: never, ref: string | null) => void;

class ChessSocket {
  #socket: WebSocket | null = null;
  #connectivity: Connectivity = "closed";
  /** Whether the app wants a connection. Cleared by `disconnect`, not by a drop. */
  #wanted = false;
  /** Failed connections since the last successful handshake; drives the backoff. */
  #attempts = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;
  /** The `CONNECT_TIMEOUT_MS` deadline on the attempt in flight. */
  #deadline: ReturnType<typeof setTimeout> | null = null;
  #handlers = new Map<ServerType, Set<AnyHandler>>();
  #connectivityHandlers = new Set<ConnectivityHandler>();

  get connectivity(): Connectivity {
    return this.#connectivity;
  }

  /** Open the socket, and keep it open across drops. Idempotent. */
  connect(): void {
    this.#wanted = true;
    if (this.#socket !== null || this.#retry !== null) return;
    this.#open();
  }

  /** Close the socket and stay closed. Call on logout. */
  disconnect(): void {
    this.#wanted = false;
    this.#attempts = 0;
    this.#clearDeadline();
    if (this.#retry !== null) {
      clearTimeout(this.#retry);
      this.#retry = null;
    }

    const socket = this.#socket;
    this.#socket = null;
    if (socket !== null) this.#detach(socket, CLOSE_NORMAL);
    this.#setConnectivity("closed", null);
  }

  /** Send one frame and return the `ref` its ack or `error` will carry.
   *
   * Throws when the socket is not open. Frames are deliberately not held for
   * a later flush: a Move or a Resignation queued during an outage would
   * replay minutes later against a Game that has moved on, and the caller is
   * the only one who knows whether its request is still worth making. Check
   * `connectivity` first, or catch.
   */
  send<T extends ClientType>(type: T, data: ClientMessages[T]): string {
    if (this.#socket === null || this.#socket.readyState !== WebSocket.OPEN) {
      throw new Error(`cannot send ${type}: the socket is ${this.#connectivity}`);
    }
    const ref = newRef();
    this.#socket.send(JSON.stringify({ type, data, ref }));
    return ref;
  }

  /** Subscribe to one message `type`. */
  on<T extends ServerType>(type: T, handler: Handler<T>): Unsubscribe {
    let handlers = this.#handlers.get(type);
    if (handlers === undefined) {
      handlers = new Set();
      this.#handlers.set(type, handlers);
    }
    // The map holds handlers for every `type` at once, so it cannot be typed
    // per entry. `on` is the only way in, and it pins `data` to the `type`.
    const erased = handler as AnyHandler;
    handlers.add(erased);
    return () => {
      handlers.delete(erased);
    };
  }

  /** Subscribe to connectivity. Fires immediately with the current value. */
  onConnectivity(handler: ConnectivityHandler): Unsubscribe {
    this.#connectivityHandlers.add(handler);
    handler(this.#connectivity, null);
    return () => {
      this.#connectivityHandlers.delete(handler);
    };
  }

  #open(): void {
    const token = getToken();
    // Nothing to authenticate with, and the server would close us in five
    // seconds. `connect` again once a token is held.
    if (token === null) return;

    this.#setConnectivity("connecting", null);
    const socket = new WebSocket(WS_URL);
    this.#socket = socket;

    socket.onopen = () => {
      // `auth` first, before anything else, on every (re)connect.
      socket.send(JSON.stringify({ type: "auth", data: { token }, ref: newRef() }));
      this.#setConnectivity("open", null);
    };
    socket.onmessage = (event: MessageEvent<unknown>) => {
      this.#receive(event.data);
    };
    socket.onclose = (event: CloseEvent) => {
      this.#closed(event.code);
    };
    // A socket error is always followed by a close, which is where the
    // reconnect lives. Bound only so the event is not reported as unhandled.
    socket.onerror = () => {};

    this.#deadline = setTimeout(() => {
      this.#deadline = null;
      // Guarded: a later attempt may already have replaced this one.
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#detach(socket, CLOSE_NORMAL);
      // No close code — nobody closed us, we gave up — so this retries.
      this.#closed(null);
    }, CONNECT_TIMEOUT_MS);
  }

  /** Stop listening to a socket, then close it.
   *
   * Detached first: a frame or an `onclose` that arrives while the close
   * handshake finishes belongs to a connection we have already given up on,
   * and would otherwise be delivered or read as a fresh drop.
   */
  #detach(socket: WebSocket, code: number): void {
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close(code);
  }

  #clearDeadline(): void {
    if (this.#deadline === null) return;
    clearTimeout(this.#deadline);
    this.#deadline = null;
  }

  #receive(raw: unknown): void {
    // The protocol is JSON text frames. Anything else is not ours.
    if (typeof raw !== "string") return;

    let frame: { type?: unknown; data?: unknown; ref?: unknown };
    try {
      frame = JSON.parse(raw) as typeof frame;
    } catch {
      return;
    }
    if (typeof frame.type !== "string") return;

    // A completed handshake is the proof that the connection is good, so the
    // backoff resets here rather than on open — a server that accepts the
    // socket and then closes it must still be backed off from.
    if (frame.type === "auth:ok") {
      this.#attempts = 0;
      this.#clearDeadline();
    }

    const handlers = this.#handlers.get(frame.type as ServerType);
    if (handlers === undefined) return;
    const ref = typeof frame.ref === "string" ? frame.ref : null;
    // Copied: a handler may unsubscribe itself, or a sibling.
    for (const handler of [...handlers]) handler(frame.data as never, ref);
  }

  /** `code` is null when we abandoned the attempt rather than being closed. */
  #closed(code: number | null): void {
    this.#socket = null;
    this.#clearDeadline();

    const reason = code === null ? undefined : FINAL_CLOSE_REASONS.get(code);
    if (!this.#wanted || reason !== undefined) {
      this.#wanted = false;
      this.#setConnectivity("closed", reason ?? null);
      return;
    }

    // No jitter: two Players are not a thundering herd, and a predictable
    // delay is one less thing to explain when a reconnect looks slow.
    const delay = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** this.#attempts);
    this.#attempts += 1;
    // No reason: this close is not the end of the line, a retry is already
    // scheduled, and the app has nothing to decide.
    this.#setConnectivity("closed", null);
    this.#retry = setTimeout(() => {
      this.#retry = null;
      if (this.#wanted) this.#open();
    }, delay);
  }

  #setConnectivity(connectivity: Connectivity, closed: CloseReason | null): void {
    this.#connectivity = connectivity;
    for (const handler of [...this.#connectivityHandlers]) handler(connectivity, closed);
  }
}

/** `ref` ties a reply to the request that caused it. */
function newRef(): string {
  // `crypto.randomUUID` needs a secure context, which a dev server reached by
  // LAN address is not. Uniqueness within one socket is all a `ref` needs.
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const ws = new ChessSocket();
