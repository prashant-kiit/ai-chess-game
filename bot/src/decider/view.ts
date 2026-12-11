/** The 64 squares the page gives us, as a FEN board field.
 *
 * Pure, and it knows no selectors: it is handed what `page/board.ts` read and
 * says what it means, which is the same reason `reading.ts` sits outside
 * `page/`.
 *
 * Only the board field — never a whole FEN. The four fields that follow it in
 * a real FEN are rights and counters the page does not render, and inventing
 * them (`w - - 0 1`) would be stating as fact that nobody may castle and no
 * pawn may be taken en passant. The prompt says they are unknown instead.
 */

import type { Occupant } from "../page/board.ts";
import type { Colour } from "../reading.ts";
import type { BoardView } from "./types.ts";

/** Files left to right, and ranks as FEN writes them: eight first. */
const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"] as const;

/** What the Bot may be shown about the board. */
export function boardView(squares: Occupant[], own: Colour, inCheck: boolean): BoardView {
  return { placement: placementOf(squares), own, inCheck };
}

/** The FEN board field: `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR`.
 *
 * Always written from rank eight down, whichever Colour the Bot is playing.
 * `react-chessboard` flips the board for black and `data-square` does not care,
 * so the reading is orientation-proof and the notation stays the one every
 * chess text uses — a board written upside down for black would be a dialect
 * of FEN that only this Bot speaks.
 */
function placementOf(squares: Occupant[]): string {
  const pieces = new Map(squares.map(({ square, piece }) => [square, piece]));

  return RANKS.map((rank) => {
    let field = "";
    let empty = 0;

    for (const file of FILES) {
      const piece = pieces.get(`${file}${rank}`) ?? null;
      if (piece === null) {
        empty += 1;
        continue;
      }
      if (empty > 0) {
        field += String(empty);
        empty = 0;
      }
      field += fenChar(piece);
    }

    return empty > 0 ? field + String(empty) : field;
  }).join("/");
}

/** `wP` → `P`, `bN` → `n`: the letter in FEN's case for its Colour.
 *
 * `react-chessboard` writes `data-piece` as the Colour's letter then the
 * piece's, which is the same letter FEN uses — so this is a case change and
 * not a translation table.
 */
function fenChar(piece: string): string {
  const letter = piece.slice(1, 2);
  return piece.startsWith("w") ? letter.toUpperCase() : letter.toLowerCase();
}
