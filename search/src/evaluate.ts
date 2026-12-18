/** What a **Position** is worth: material and piece-square tables, and nothing
 *  else.
 *
 * **Deliberately the whole of it.** Mobility, king safety and pawn structure
 * are each worth a few tens of centipawns and each cost nodes, and four extra
 * plies are worth more than all of them together
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)). They
 * come one at a time, each with a number beside it from the **Assessment**
 * harness, after the first gate (`.scratch/search-decider/issues/05-the-first-gate.md`).
 *
 * The tables are the "simplified evaluation function" every engine starts from
 * (https://www.chessprogramming.org/Simplified_Evaluation_Function), written
 * here as eight rows of eight read from rank 8 down to rank 1 — the way a board
 * is drawn — and flipped for Black at read time.
 */

import type { Board } from "./board.ts";
import { BLACK, EMPTY, KING, PAWN, WHITE, colourOf, typeOf } from "./pieces.ts";

/** What a piece is worth, by type. The King's is not a value — it is never
 *  captured — so it is zero and the tables carry all of its evaluation. */
export const VALUES = [0, 100, 320, 330, 500, 900, 0] as const;

/** A table as it is written: rank 8 first, file a first. */
type Table = readonly number[];

const PAWN_TABLE: Table = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
   5,  5, 10, 25, 25, 10,  5,  5,
   0,  0,  0, 20, 20,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-20,-20, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
];

const KNIGHT_TABLE: Table = [
  -50,-40,-30,-30,-30,-30,-40,-50,
  -40,-20,  0,  0,  0,  0,-20,-40,
  -30,  0, 10, 15, 15, 10,  0,-30,
  -30,  5, 15, 20, 20, 15,  5,-30,
  -30,  0, 15, 20, 20, 15,  0,-30,
  -30,  5, 10, 15, 15, 10,  5,-30,
  -40,-20,  0,  5,  5,  0,-20,-40,
  -50,-40,-30,-30,-30,-30,-40,-50,
];

const BISHOP_TABLE: Table = [
  -20,-10,-10,-10,-10,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5, 10, 10,  5,  0,-10,
  -10,  5,  5, 10, 10,  5,  5,-10,
  -10,  0, 10, 10, 10, 10,  0,-10,
  -10, 10, 10, 10, 10, 10, 10,-10,
  -10,  5,  0,  0,  0,  0,  5,-10,
  -20,-10,-10,-10,-10,-10,-10,-20,
];

const ROOK_TABLE: Table = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0,
];

const QUEEN_TABLE: Table = [
  -20,-10,-10, -5, -5,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5,  5,  5,  5,  0,-10,
   -5,  0,  5,  5,  5,  5,  0, -5,
    0,  0,  5,  5,  5,  5,  0, -5,
  -10,  5,  5,  5,  5,  5,  0,-10,
  -10,  0,  5,  0,  0,  0,  0,-10,
  -20,-10,-10, -5, -5,-10,-10,-20,
];

/** The King in a middlegame: behind its pawns, off the centre. */
const KING_TABLE: Table = [
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -20,-30,-30,-40,-40,-30,-30,-20,
  -10,-20,-20,-20,-20,-20,-20,-10,
   20, 20,  0,  0,  0,  0, 20, 20,
   20, 30, 10,  0,  0, 10, 30, 20,
];

const TABLES: readonly Table[] = [
  [],
  PAWN_TABLE,
  KNIGHT_TABLE,
  BISHOP_TABLE,
  ROOK_TABLE,
  QUEEN_TABLE,
  KING_TABLE,
];

/** One table, flattened to the 0x88 indexing the board uses, for one Colour.
 *
 * The table is written rank 8 first, the way a board is drawn, so White reads
 * it upside down and Black the right way up.
 */
function flipped(table: Table, colour: number): Int16Array {
  const values = new Int16Array(128);
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const row = colour === WHITE ? 7 - rank : rank;
      values[rank * 16 + file] = table[row * 8 + file] ?? 0;
    }
  }
  return values;
}

/** Every table, for both Colours, once at load. Index `[piece][square]` — one
 *  array read in the hot path and no arithmetic on a square. */
const SQUARE_VALUE = (() => {
  const byPiece: Int16Array[] = [];
  for (let p = 0; p < 16; p++) byPiece.push(new Int16Array(128));
  for (let type = PAWN; type <= KING; type++) {
    byPiece[type | (WHITE << 3)] = flipped(TABLES[type] ?? [], WHITE);
    byPiece[type | (BLACK << 3)] = flipped(TABLES[type] ?? [], BLACK);
  }
  return byPiece;
})();

/** What the Position is worth **to the side to move**, in centipawns.
 *
 * From the side to move and never from White, because that is what negamax
 * needs and because a sign that depends on the Colour is the one bug that
 * cannot be found by looking at a single number.
 */
export function evaluate(board: Board): number {
  let score = 0;

  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const sq = rank * 16 + file;
      const p = board.squares[sq] ?? EMPTY;
      if (p === EMPTY) continue;

      const value = (VALUES[typeOf(p)] ?? 0) + (SQUARE_VALUE[p]?.[sq] ?? 0);
      score += colourOf(p) === WHITE ? value : -value;
    }
  }

  return board.turn === WHITE ? score : -score;
}
