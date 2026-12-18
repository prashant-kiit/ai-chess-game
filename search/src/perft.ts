/** Perft: how many **Moves** deep there are, counted exactly.
 *
 * The only evidence that `board.ts` implements the rules of chess
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)). A
 * count that is one off at depth 5 is a castling-through-check or an en
 * passant discovered check, and no **Game** would ever show it.
 *
 * `divide` is the debugging half: the count per first Move, which turns a wrong
 * total into one Move to look at.
 */

import { type Board, boardFrom } from "./board.ts";
import { uciOf } from "./move.ts";

/** Legal Moves at `depth` plies from this Position.
 *
 * Counts leaves, not nodes, and `depth` 0 is one leaf. The last ply is counted
 * by generating and not by making, which is the standard shape and roughly
 * twice as fast.
 */
export function perft(board: Board, depth: number): number {
  if (depth === 0) return 1;

  const moves: number[] = [];
  board.moves(moves);
  if (depth === 1) return moves.length;

  let nodes = 0;
  for (const move of moves) {
    board.make(move);
    nodes += perft(board, depth - 1);
    board.unmake();
  }
  return nodes;
}

/** Perft per first Move, as UCI, in the generator's own order. */
export function divide(board: Board, depth: number): Map<string, number> {
  const counts = new Map<string, number>();
  const moves: number[] = [];
  board.moves(moves);

  for (const move of moves) {
    board.make(move);
    counts.set(uciOf(move), perft(board, depth - 1));
    board.unmake();
  }
  return counts;
}

/** The divide, printed. What a mismatch prints, because a wrong count at depth
 *  5 without it is a day of bisecting by hand. */
export function divideText(fen: string, depth: number): string {
  const counts = divide(boardFrom(fen), depth);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const lines = [...counts].map(([uci, count]) => `${uci} ${count}`);
  return `${lines.join("\n")}\n\ntotal ${total}`;
}
