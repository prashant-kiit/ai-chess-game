/** A **Move**, packed into one `number`.
 *
 * Twenty-one bits: from, to, the piece a pawn promotes to, and the flags that
 * say what else `make` has to do. A plain integer and not an object, because a
 * search generates millions of these and an object per Move is the cost
 * [ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md) exists to
 * avoid. UCI and SAN are rendered only on the way out (`san.ts`).
 */

import { LETTERS, nameOf, squareFrom } from "./pieces.ts";

/** A Move the generator could never produce, for "no Move here" in a table. */
export const NO_MOVE = 0;

export const FLAG_CAPTURE = 1 << 17;
/** A pawn's two-square opening push: it sets an en passant square. */
export const FLAG_DOUBLE = 1 << 18;
/** An en passant capture — a capture whose captured pawn is not on `to`. */
export const FLAG_EN_PASSANT = 1 << 19;
/** Castling, both sides: the rook moves too. */
export const FLAG_CASTLE = 1 << 20;

export function makeMove(from: number, to: number, promotion = 0, flags = 0): number {
  return from | (to << 7) | (promotion << 14) | flags;
}

export function fromOf(move: number): number {
  return move & 0x7f;
}

export function toOf(move: number): number {
  return (move >> 7) & 0x7f;
}

/** The piece type a pawn becomes, or `0` for every other Move. */
export function promotionOf(move: number): number {
  return (move >> 14) & 7;
}

export function isCapture(move: number): boolean {
  return (move & (FLAG_CAPTURE | FLAG_EN_PASSANT)) !== 0;
}

export function isQuiet(move: number): boolean {
  return (move & (FLAG_CAPTURE | FLAG_EN_PASSANT)) === 0 && promotionOf(move) === 0;
}

/** `e2e4`, or `e7e8q`. The only rendering the Bot needs to play a Move. */
export function uciOf(move: number): string {
  const promotion = promotionOf(move);
  const suffix = promotion === 0 ? "" : (LETTERS[promotion] ?? "").toLowerCase();
  return `${nameOf(fromOf(move))}${nameOf(toOf(move))}${suffix}`;
}

/** Whether a packed Move is the one a UCI string names. Compared rather than
 *  parsed into a Move, because only the generator knows a Move's flags. */
export function isUci(move: number, uci: string): boolean {
  return uciOf(move) === uci.trim().toLowerCase();
}

/** The from/to a UCI string names, for a caller matching against generated
 *  Moves. `null` for anything that is not four or five characters of square
 *  names. */
export function partsOfUci(uci: string): { from: number; to: number; promotion: string } | null {
  const text = uci.trim().toLowerCase();
  if (text.length !== 4 && text.length !== 5) return null;
  const from = squareFrom(text.slice(0, 2));
  const to = squareFrom(text.slice(2, 4));
  if (from < 0 || to < 0) return null;
  return { from, to, promotion: text.slice(4) };
}
