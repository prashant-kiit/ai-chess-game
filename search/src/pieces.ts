/** What a piece, a Colour and a square are, as numbers.
 *
 * Everything in this package is an integer. A piece is a small number, a square
 * is an index into a 128-entry array, and a **Move** is a packed `number`
 * (`move.ts`) — because the whole reason this package exists rather than using
 * `chess.js` is that the hot path allocates nothing
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)).
 */

/** Colours, as array indices: `WHITE ^ 1` is `BLACK`, which is how the search
 *  flips sides without a branch. */
export const WHITE = 0;
export const BLACK = 1;

/** Piece types. The order is the order the value tables are written in, and
 *  `PAWN` is 1 rather than 0 so that `EMPTY` can be 0. */
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

/** An empty square. */
export const EMPTY = 0;

/** A square off the board: the whole point of 0x88. Any index whose `0x88`
 *  bits are set is in the unused half of the array, so one mask replaces four
 *  bounds checks per slide. */
export const OFFBOARD = -1;

/** A piece is `type | colour << 3`, so White's pieces are 1-6 and Black's 9-14.
 *  Both halves come back out with a mask and a shift, and neither needs a
 *  table. */
export function piece(type: number, colour: number): number {
  return type | (colour << 3);
}

export function typeOf(p: number): number {
  return p & 7;
}

export function colourOf(p: number): number {
  return p >> 3;
}

/** 0x88 square from file (0 = a) and rank (0 = rank 1). */
export function square(file: number, rank: number): number {
  return rank * 16 + file;
}

export function fileOf(sq: number): number {
  return sq & 7;
}

export function rankOf(sq: number): number {
  return sq >> 4;
}

/** Whether a 0x88 index names a real square. */
export function onBoard(sq: number): boolean {
  return (sq & 0x88) === 0;
}

/** `e2`, for UCI and SAN. */
export function nameOf(sq: number): string {
  return `${"abcdefgh"[fileOf(sq)]}${rankOf(sq) + 1}`;
}

/** The 0x88 index a square name means, or `OFFBOARD` for anything that is not
 *  one — a FEN's `-` en passant field included. */
export function squareFrom(name: string): number {
  const file = "abcdefgh".indexOf(name[0] ?? "");
  const rank = "12345678".indexOf(name[1] ?? "");
  if (file < 0 || rank < 0) return OFFBOARD;
  return square(file, rank);
}

/** The letter FEN and SAN write a piece type with, upper case. */
export const LETTERS = [".", "P", "N", "B", "R", "Q", "K"] as const;

/** The piece a FEN character means, or `EMPTY`. */
export function pieceFrom(letter: string): number {
  const type = LETTERS.indexOf(letter.toUpperCase() as (typeof LETTERS)[number]);
  if (type <= 0) return EMPTY;
  return piece(type, letter === letter.toUpperCase() ? WHITE : BLACK);
}

/** Where each piece may step or slide, as 0x88 offsets.
 *
 * Here rather than in `board.ts` because `ordering.ts` walks the same rays for
 * static exchange: the geometry of the board belongs to the board's vocabulary,
 * and two copies of it are two chances to fix one and not the other.
 */
export const KNIGHT_STEPS = [33, 31, 18, 14, -33, -31, -18, -14] as const;
export const BISHOP_SLIDES = [17, 15, -15, -17] as const;
export const ROOK_SLIDES = [16, 1, -1, -16] as const;
export const KING_STEPS = [17, 16, 15, 1, -1, -15, -16, -17] as const;
/** The Queen's, which is also "every direction" — what a King steps and what a
 *  Queen slides are the same eight. */
export const QUEEN_SLIDES = [17, 15, -15, -17, 16, 1, -1, -16] as const;

/** Castling rights, one bit each, in the order FEN writes them (`KQkq`). */
export const WHITE_KING_SIDE = 1;
export const WHITE_QUEEN_SIDE = 2;
export const BLACK_KING_SIDE = 4;
export const BLACK_QUEEN_SIDE = 8;
