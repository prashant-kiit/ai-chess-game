/** A **Move** written the way a person reads it.
 *
 * Only for the way out: the **Shortlist** carries a `san` and a line in SAN
 * because that is what the `guided` **Decider**'s prompt shows an LLM, and
 * because a log line reading `Nf3` is worth more than one reading `g1f3`.
 * Nothing in the search calls this — it allocates strings, and the hot path
 * allocates nothing.
 */

import type { Board } from "./board.ts";
import { FLAG_CASTLE, fromOf, isCapture, promotionOf, toOf } from "./move.ts";
import { EMPTY, KING, LETTERS, PAWN, fileOf, nameOf, rankOf, typeOf } from "./pieces.ts";

/** One Move in SAN, given the board it is played from. The board is left as it
 *  was found. */
export function sanOf(board: Board, move: number): string {
  const from = fromOf(move);
  const to = toOf(move);
  const moving = board.squares[from] ?? EMPTY;
  const type = typeOf(moving);

  let text: string;
  if ((move & FLAG_CASTLE) !== 0) {
    text = fileOf(to) === 6 ? "O-O" : "O-O-O";
  } else if (type === PAWN) {
    const promotion = promotionOf(move);
    text =
      (isCapture(move) ? `${"abcdefgh"[fileOf(from)]}x` : "") +
      nameOf(to) +
      (promotion === 0 ? "" : `=${LETTERS[promotion] ?? ""}`);
  } else {
    text =
      (LETTERS[type] ?? "") + disambiguation(board, move) + (isCapture(move) ? "x" : "") + nameOf(to);
  }

  return text + suffix(board, move);
}

/** A whole line in SAN, from the board it starts on. Left as it was found. */
export function lineOf(board: Board, moves: readonly number[]): string[] {
  const written: string[] = [];
  let played = 0;
  for (const move of moves) {
    written.push(sanOf(board, move));
    board.make(move);
    played += 1;
  }
  for (let i = 0; i < played; i++) board.unmake();
  return written;
}

/** `+`, `#`, or nothing. */
function suffix(board: Board, move: number): string {
  board.make(move);
  let mark = "";
  if (board.inCheck()) {
    const replies: number[] = [];
    board.moves(replies);
    mark = replies.length === 0 ? "#" : "+";
  }
  board.unmake();
  return mark;
}

/** The file, the rank, or both, when another piece of the same type could also
 *  go to the same square. Nothing when none could — which is most Moves. */
function disambiguation(board: Board, move: number): string {
  const from = fromOf(move);
  const to = toOf(move);
  const type = typeOf(board.squares[from] ?? EMPTY);
  // A King is unique, so nothing can ever need disambiguating from it.
  if (type === KING) return "";

  const legal: number[] = [];
  board.moves(legal);
  const rivals = legal.filter(
    (other) =>
      toOf(other) === to &&
      fromOf(other) !== from &&
      typeOf(board.squares[fromOf(other)] ?? EMPTY) === type,
  );
  if (rivals.length === 0) return "";

  const file = "abcdefgh"[fileOf(from)] ?? "";
  const rank = String(rankOf(from) + 1);
  if (!rivals.some((other) => fileOf(fromOf(other)) === fileOf(from))) return file;
  if (!rivals.some((other) => rankOf(fromOf(other)) === rankOf(from))) return rank;
  return file + rank;
}
