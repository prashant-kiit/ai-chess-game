/** Everything the board asks of `chess.js`, and the only module that imports it.
 *
 * Deliberately the mirror of `backend/app/services/chess_rules.py`: one module
 * owns the chess library so nothing else can start treating it as an authority.
 * It is not one. The server decides every Move against its own Position
 * (ADR-0002) and this exists purely to make the interface responsive — to
 * highlight where a piece may go without a round trip, and to paint a Move
 * before the server has confirmed it. Every answer here is provisional, and
 * the Position the server holds overrules it with no merge logic.
 */

import { Chess, SQUARES, type Square } from "chess.js";

import type { Colour } from "./api/ws";

export type { Square };

/** Where the piece on a square may legally go, and what arriving there means.
 *
 * One entry per destination square, not per legal Move: a promoting pawn has
 * four Moves to the same square and the board highlights squares.
 */
export type Destination = {
  square: Square;
  /** Whether a piece is taken, so the highlight can say so. */
  captures: boolean;
  /** Whether arriving here promotes, in which case the Move cannot be sent
   *  until the User has said which piece the pawn becomes. */
  promotes: boolean;
};

/** The square named by this string, or `null` if it does not name one.
 *
 * `react-chessboard` hands its handlers a plain `string`, and `null` for a
 * piece dropped off the board, so every square coming back from it passes
 * through here before `chess.js` is asked about it.
 */
export function asSquare(value: string | null | undefined): Square | null {
  if (value === null || value === undefined) return null;
  return (SQUARES as string[]).includes(value) ? (value as Square) : null;
}

/** Where the piece on `square` may go in this Position.
 *
 * Empty for an empty square, for a piece of the Colour that is not to move,
 * and for a Position with no Moves left — `chess.js` answers only for the side
 * to move, which is what keeps this from ever offering an Opponent's piece.
 */
export function destinationsFrom(fen: string, square: Square): Destination[] {
  const moves = new Chess(fen).moves({ square, verbose: true });

  const bySquare = new Map<Square, Destination>();
  for (const move of moves) {
    bySquare.set(move.to, {
      square: move.to,
      captures: move.isCapture(),
      promotes: move.isPromotion(),
    });
  }
  return [...bySquare.values()];
}

/** The Position `uci` produces, or `null` if it is not legal in this one.
 *
 * Local validation and the optimistic paint are the same question — "what
 * would this look like?" — so they are one call. A `null` answer is not a
 * verdict on the Move, only this client's reason not to spend a round trip on
 * it; a Position that comes back is still the server's to accept or refuse.
 */
export function applyMove(fen: string, uci: string): string | null {
  const board = new Chess(fen);
  try {
    board.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      // Five characters when the Move is a promotion: `e7e8q`.
      promotion: uci.slice(4) || undefined,
    });
  } catch {
    // `chess.js` throws on an illegal Move rather than returning null.
    return null;
  }
  return board.fen();
}

/** Whose Turn this Position says it is. */
export function sideToMove(fen: string): Colour {
  return new Chess(fen).turn() === "w" ? "white" : "black";
}

/** Whether the side to move is in check — the header's indicator. */
export function inCheck(fen: string): boolean {
  return new Chess(fen).isCheck();
}
