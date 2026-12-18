/** Everything the Bot asks of `chess.js`, and the only module that imports it.
 *
 * Deliberately the third of three: `backend/app/services/chess_rules.py`
 * decides, `frontend/src/position.ts` powers the interface, and this one
 * proposes what a **Decider** may choose from. One module per copy so nothing
 * else can start treating the library as an authority — none of the three is.
 * The server rules on every **Move** (ADR-0002) and overrules this with no
 * merge logic; a **Move** it refuses is simply excluded and the Decider asked
 * again (ADR-0013).
 *
 * Pure, and the tested half of the Decider: everything in `llm.ts` is a POST
 * and a header.
 */

import { Chess } from "chess.js";

import type { Colour } from "../reading.ts";

/** Every legal **Move** in this Position, as UCI.
 *
 * Five characters when the Move is a promotion — `e7e8q` — and a promoting
 * pawn therefore appears four times, once per piece it may become. That is
 * what lets a Decider choose the piece in the same answer as the square, and
 * it is why nothing here has to know what rank a pawn promotes on.
 */
export function legalMoves(fen: string): string[] {
  return new Chess(fen).moves({ verbose: true }).map(uciOf);
}

/** Every **Move** the **Opponent** could play from here, or `null` when that
 *  cannot be asked.
 *
 * Asked by handing `chess.js` this Position with the **Opponent** to move,
 * which is a *different* Position and not always a legal one: while the side
 * to move is in check, the other side could capture a king, and `chess.js`
 * rejects it. So this answers `null` rather than an empty list, and the prompt
 * says "unknown" — an empty list would claim the Opponent has no replies,
 * which in check is the opposite of the truth.
 *
 * The en passant square is cleared along with the side to move. It names a
 * capture available to the side to move and nobody else, so carrying it across
 * the flip would offer the Opponent a capture that is not theirs to make.
 */
export function opponentMoves(fen: string): string[] | null {
  if (inCheck(fen)) return null;

  const fields = fen.split(" ");
  fields[1] = fields[1] === "w" ? "b" : "w";
  fields[3] = "-";

  try {
    return new Chess(fields.join(" ")).moves({ verbose: true }).map(uciOf);
  } catch {
    // A Position this library will not load. Unknown, not empty.
    return null;
  }
}

/** The Position one **Move** later, in FEN.
 *
 * Here and not in `eval/` because this is the only module that imports
 * `chess.js`, and pushing a Move is the same library doing the same job as
 * generating them. Nothing in a **Game** uses it: the server is what advances a
 * Position there, and the Bot reads the result off the page. A **Judge** has no
 * server, so it plays the **Move** itself to value it
 * (`.scratch/eval-harness/spec.md#two-plain-searches-no-multipv`).
 *
 * Throws on a Move this library will not play, which is a caller that did not
 * take the Move from `legalMoves`.
 */
export function afterMove(fen: string, uci: string): string {
  const chess = new Chess(fen);
  // `{ strict: false }` would let `chess.js` guess at near-misses; the Move came
  // from `legalMoves` above, so a miss here is a bug and not a typo.
  chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    ...(uci.length > 4 ? { promotion: uci.slice(4) } : {}),
  });
  return chess.fen();
}

/** The Position a whole line leads to, in FEN, or `null` for a line this
 *  library would not replay.
 *
 * For the `guided` prompt, which shows each **Shortlisted** Move's principal
 * variation and then where the pieces stood at the end of it — an LLM reading
 * `describePieces` of the final Position does not have to replay six plies in
 * its head to see what the line was for.
 *
 * The line comes in **SAN**, because that is what a **Shortlist** carries
 * (`search/src/san.ts`), which makes this the one place where two chess
 * libraries have to agree on a notation. `null` rather than a throw when they do
 * not: a line that cannot be replayed costs the prompt one paragraph, and
 * costing it the whole Turn would be the tail wagging the dog.
 */
export function afterLine(fen: string, line: readonly string[]): string | null {
  const chess = new Chess(fen);
  for (const san of line) {
    try {
      chess.move(san);
    } catch {
      return null;
    }
  }
  return chess.fen();
}

/** Whether the side to move is in check.
 *
 * Read from the Position rather than `.game-check`, which the app renders for
 * a person: two readings of one fact can disagree for a frame, and the FEN is
 * the one the Moves above were generated from.
 */
export function inCheck(fen: string): boolean {
  return new Chess(fen).isCheck();
}

/** Whose **Turn** this Position says it is. */
export function sideToMove(fen: string): Colour {
  return new Chess(fen).turn() === "w" ? "white" : "black";
}

/** Where both sides' pieces stand, written out.
 *
 * The FEN says the same thing in a quarter of the characters, and is sent
 * alongside this. Both, because a model handed a board field alone routinely
 * miscounts an `8` or drops a file, and both are generated from the same parse
 * so they cannot drift.
 *
 *     White: K e1, Q d1, R a1 h1, B c1 f1, N b1 g1, P a2 b2 c2 d2 e4 f2 g2 h2
 */
export function describePieces(fen: string): string {
  const board = new Chess(fen).board();
  const squares = board.flat().filter((square) => square !== null);

  return (["w", "b"] as const)
    .map((colour) => {
      const named = ORDER.map((type) => {
        const on = squares
          .filter((square) => square.color === colour && square.type === type)
          .map((square) => square.square);
        return on.length === 0 ? null : `${type.toUpperCase()} ${on.join(" ")}`;
      }).filter((entry) => entry !== null);

      const side = colour === "w" ? "White" : "Black";
      return `${side}: ${named.length === 0 ? "nothing" : named.join(", ")}`;
    })
    .join("\n");
}

/** Pieces named heaviest first, the order a chess text lists them in. */
const ORDER = ["k", "q", "r", "b", "n", "p"] as const;

/** One `chess.js` Move as UCI — `e2e4`, or `e7e8q` for a promotion. */
function uciOf(move: { from: string; to: string; promotion?: string }): string {
  return `${move.from}${move.to}${move.promotion ?? ""}`;
}
