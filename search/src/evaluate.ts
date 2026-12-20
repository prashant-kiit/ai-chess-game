/** What a **Position** is worth: material, piece-square tables, mobility, king
 *  safety and pawn structure.
 *
 * **Four terms, and the three after the tables arrived together on purpose.**
 * Each was built and measured on its own against `main-800`
 * (`.scratch/stronger-search/issues/07-the-evaluation.md`) — mobility −2.8 cp,
 * pawn structure −1.9, king safety −1.1 — and *every one of them individually
 * failed its paired comparison*, because an 800-**Position** Suite resolves a
 * difference to about ±3.5 cp and none of the three is that large alone.
 * Together they are **−4.9 cp, 95% interval −8.8 – −1.0**: a real difference,
 * and the only one this repo has measured from a change to the Search.
 *
 * So the ordering rule they were built under — one term, one `acpl`, kept or
 * reverted — is the thing that would have thrown all three away. It is kept for
 * *attribution*, which it does give: the three point estimates above are why
 * mobility is first in `evaluate` and why king safety is the one to drop if the
 * nps ever has to come back. What it cannot do is decide a term's fate at this
 * Suite size, and a term that is reverted for being individually unresolvable
 * is a term discarded for the instrument's reasons rather than the chess's.
 *
 * **They are not free.** Together they halve the nodes per second — kiwipete
 * 995k to 472k — and the budget is nodes rather than time
 * ([ADR-0019](../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)),
 * so that is wall-clock a **Turn** and not strength: the depth held at every
 * bench position and `middlegame` gained a ply. A **Move** now takes about
 * three seconds instead of one and a half.
 *
 * The tables are the "simplified evaluation function" every engine starts from
 * (https://www.chessprogramming.org/Simplified_Evaluation_Function), written
 * here as eight rows of eight read from rank 8 down to rank 1 — the way a board
 * is drawn — and flipped for Black at read time.
 */

import type { Board } from "./board.ts";
import {
  BISHOP,
  BISHOP_SLIDES,
  BLACK,
  EMPTY,
  KING,
  KING_STEPS,
  KNIGHT,
  KNIGHT_STEPS,
  OFFBOARD,
  PAWN,
  QUEEN_SLIDES,
  ROOK,
  ROOK_SLIDES,
  WHITE,
  colourOf,
  fileOf,
  onBoard,
  piece,
  rankOf,
  square,
  typeOf,
} from "./pieces.ts";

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
      values[square(file, rank)] = table[row * 8 + file] ?? 0;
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


/** What one square of freedom is worth, by the piece that has it.
 *
 * A Knight's squares are scarce and a Queen's are many, so they are not worth
 * the same: the weights are the usual ones, chosen so that no piece's whole
 * mobility term can rival a pawn. A Rook's two is deliberately low — most of
 * what an open file buys a Rook is a pawn-structure fact, and `07`'s third
 * term is where that belongs rather than here, counted twice.
 */
const MOBILITY = [0, 0, 4, 5, 2, 1, 0] as const;

/** How free the pieces are, **from White**, in centipawns.
 *
 * Pseudo-legal destination squares — every square a piece could move to that
 * does not hold one of its own — counted for Knights, Bishops, Rooks and
 * Queens of both Colours and weighted by `MOBILITY`.
 *
 * **Pawns and Kings are left out.** A pawn's freedom is its structure, which
 * is a term of its own, and a King with many squares is a King that has walked
 * into the middle of the board — the `KING_TABLE` says the opposite and is
 * right. Including either would be counting what the tables already encode,
 * which is `07`'s named trap.
 *
 * **Pseudo-legal and not legal**, which means a pinned piece is counted as
 * free. Asking the real question costs a `make`/`unmake` per square, and this
 * is called at every leaf of the search.
 */
export function mobility(board: Board): number {
  let score = 0;

  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const from = square(file, rank);
      const p = board.squares[from] ?? EMPTY;
      if (p === EMPTY) continue;

      const type = typeOf(p);
      const weight = MOBILITY[type] ?? 0;
      if (weight === 0) continue;

      const us = colourOf(p);
      let squares = 0;

      if (type === KNIGHT) {
        for (const step of KNIGHT_STEPS) {
          const to = from + step;
          if (!onBoard(to)) continue;
          const target = board.squares[to] ?? EMPTY;
          if (target === EMPTY || colourOf(target) !== us) squares++;
        }
      } else {
        const slides = type === BISHOP ? BISHOP_SLIDES : type === ROOK ? ROOK_SLIDES : QUEEN_SLIDES;
        for (const step of slides) {
          for (let to = from + step; onBoard(to); to += step) {
            const target = board.squares[to] ?? EMPTY;
            if (target === EMPTY) {
              squares++;
              continue;
            }
            if (colourOf(target) !== us) squares++;
            break;
          }
        }
      }

      score += us === WHITE ? weight * squares : -weight * squares;
    }
  }

  return score;
}


/** What a missing pawn in front of the King costs, and what a pawn that has
 *  left its starting square but is still on the file costs. A shield of three
 *  fully intact is worth nothing extra: the scale is a penalty from zero, so
 *  that a King with its pawns at home is the reference and not a bonus. */
const SHIELD_PUSHED_CP = 12;
const SHIELD_MISSING_CP = 28;

/** What one enemy attack on a square beside the King costs. Flat per attack
 *  rather than the usual rising table: a table of weights by attacker count is
 *  tuned against games this evaluation has never played, and a flat count is
 *  the honest version of the same idea. */
const ATTACKER_CP = 10;

/** Below this much enemy material, in centipawns of non-pawn material, king
 *  safety is off entirely.
 *
 * With the Queens off and little else left, a King without a shield is a King
 * walking to the centre, which is the correct endgame plan — and the
 * `KING_TABLE` already pulls it the other way, so a safety term here would be
 * punishing good play twice. One Queen, or two Rooks and a minor, clears it.
 */
const ATTACKING_MATERIAL_CP = 900;

/** The three squares in front of a King, from its own side's point of view. */
const SHIELD_FILES = [-1, 0, 1] as const;

/** How exposed each King is, **from White**, in centipawns.
 *
 * Two things, both of them about the squares immediately around the King: the
 * pawns that should be standing in front of it, and the enemy pieces bearing
 * on the squares beside it.
 *
 * **It switches itself off in an endgame.** See `ATTACKING_MATERIAL_CP` — the
 * King's own table already wants it central once the Queens are gone, and a
 * safety term that stayed on would be the one place in this evaluation where
 * two terms pull against each other on purpose.
 */
export function kingSafety(board: Board): number {
  let score = 0;

  for (const us of [WHITE, BLACK] as const) {
    const king = board.kings[us] ?? OFFBOARD;
    if (king === OFFBOARD) continue;
    const them = us ^ 1;
    if (attackingMaterial(board, them) < ATTACKING_MATERIAL_CP) continue;

    let penalty = 0;

    // The shield: for each of the three files, the nearest own pawn ahead of
    // the King. One rank ahead is home, further is pushed, none at all is a
    // hole.
    const ahead = us === WHITE ? 16 : -16;
    const pawn = piece(PAWN, us);
    for (const file of SHIELD_FILES) {
      const front = king + ahead + file;
      // **A King on the far rank is charged no shield at all**, because there is
      // no square ahead of it to hold one. Deliberate rather than overlooked: a
      // King that has walked to the enemy back rank has no shield to have lost,
      // and `KING_TABLE` is already punishing it for being there. The storm
      // below still counts, so the term does not go silent.
      if (!onBoard(front)) continue;
      if ((board.squares[front] ?? EMPTY) === pawn) continue;

      // Not at home. Walk the rest of the file: a pawn further up is pushed,
      // and no pawn at all on the file is a hole.
      let pushed = false;
      for (let at = front + ahead; onBoard(at); at += ahead) {
        if ((board.squares[at] ?? EMPTY) === pawn) {
          pushed = true;
          break;
        }
      }
      penalty += pushed ? SHIELD_PUSHED_CP : SHIELD_MISSING_CP;
    }

    // The storm: every square a King could step to, asked whether the enemy
    // holds it. `attacked` is the board's own question, so this counts exactly
    // what check detection counts.
    for (const step of KING_STEPS) {
      const to = king + step;
      if (!onBoard(to)) continue;
      if (board.attacked(to, them)) penalty += ATTACKER_CP;
    }

    score += us === WHITE ? -penalty : penalty;
  }

  return score;
}

/** What a Colour has left to attack with, in centipawns, Pawns and King
 *  excluded. Pawns are excluded because a pawn storm is not what this
 *  threshold is about: it is about whether there are pieces left to mate with.
 */
function attackingMaterial(board: Board, us: number): number {
  let total = 0;
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const p = board.squares[square(file, rank)] ?? EMPTY;
      if (p === EMPTY || colourOf(p) !== us) continue;
      const type = typeOf(p);
      if (type === PAWN || type === KING) continue;
      total += VALUES[type] ?? 0;
    }
  }
  return total;
}


/** What a pawn with one of its own already on the file costs, and what a pawn
 *  with no friendly pawn on either neighbouring file costs. Both are the usual
 *  magnitudes: a structural fault is worth a fraction of a pawn, never one. */
const DOUBLED_CP = 12;
const ISOLATED_CP = 15;

/** What a passed pawn is worth, by how far it has come — indexed by rank from
 *  that pawn's own side, so `[1]` is its starting square and `[6]` is one
 *  square from promoting. Steeply rising, because a passer's whole value is
 *  that it is a promotion with a countdown on it. */
const PASSED_CP = [0, 5, 10, 20, 40, 70, 110, 0] as const;

/** What the pawns are worth beyond their material and their table, **from
 *  White**, in centipawns: doubled, isolated and passed.
 *
 * These three and not more. They are the three `07` names, and they are the
 * three a person can check by hand on a board — a backward pawn or a pawn
 * chain needs a definition before it needs a weight, and a definition nobody
 * can check is where an evaluation starts being decoration.
 *
 * **The piece-square table already pays a pawn for advancing**, which is why
 * `PASSED_CP` is a bonus on top of it rather than a replacement for it: this
 * says *no enemy pawn can stop it*, which the table cannot know.
 */
export function pawns(board: Board): number {
  let score = 0;

  // One pass to find them, so the questions below are asked of two small
  // arrays rather than of 128 squares each time.
  const counts = [new Int8Array(8), new Int8Array(8)];
  const squares: number[][] = [[], []];
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const sq = square(file, rank);
      const p = board.squares[sq] ?? EMPTY;
      if (p === EMPTY || typeOf(p) !== PAWN) continue;
      const us = colourOf(p);
      const onFile = counts[us] as Int8Array;
      onFile[file] = (onFile[file] ?? 0) + 1;
      (squares[us] as number[]).push(sq);
    }
  }

  for (const us of [WHITE, BLACK] as const) {
    const ours = counts[us] as Int8Array;
    const theirs = counts[us ^ 1] as Int8Array;
    let value = 0;

    for (const sq of squares[us] as number[]) {
      const file = fileOf(sq);
      const rank = rankOf(sq);
      // From this pawn's own side, so both Colours index `PASSED_CP` alike.
      const advanced = us === WHITE ? rank : 7 - rank;

      // **Charged to every pawn on the file, not once to the file.** A doubled
      // pair therefore costs `2 × DOUBLED_CP` and a tripled stack `3 ×`, which
      // is the usual reading and the one the `main-800` comparison in `07`
      // actually measured. Said here because the issue's prose — "12 a pawn
      // with one of its own already on the file" — reads like 12 a pair.
      if ((ours[file] ?? 0) > 1) value -= DOUBLED_CP;

      const left = file > 0 ? (ours[file - 1] ?? 0) : 0;
      const right = file < 7 ? (ours[file + 1] ?? 0) : 0;
      if (left === 0 && right === 0) value -= ISOLATED_CP;

      if (passed(board, sq, us, theirs)) value += PASSED_CP[advanced] ?? 0;
    }

    score += us === WHITE ? value : -value;
  }

  return score;
}

/** Whether no enemy pawn can stop this one: none on its own file ahead of it,
 *  and none on either neighbouring file ahead of it either.
 *
 * The file counts answer "none at all on the file" in one read, which is the
 * common case; only a file that holds an enemy pawn is walked to find out
 * whether that pawn is actually in front.
 */
function passed(board: Board, sq: number, us: number, theirs: Int8Array): boolean {
  const file = fileOf(sq);
  const ahead = us === WHITE ? 16 : -16;
  const enemy = piece(PAWN, us ^ 1);

  for (let f = file - 1; f <= file + 1; f++) {
    if (f < 0 || f > 7) continue;
    if ((theirs[f] ?? 0) === 0) continue;
    for (let at = sq + ahead + (f - file); onBoard(at); at += ahead) {
      if ((board.squares[at] ?? EMPTY) === enemy) return false;
    }
  }

  return true;
}

/** What the Position is worth **to the side to move**, in centipawns.
 *
 * From the side to move and never from White, because that is what negamax
 * needs and because a sign that depends on the Colour is the one bug that
 * cannot be found by looking at a single number. Every term below is computed
 * from White and the one flip is applied here, once.
 */
export function evaluate(board: Board): number {
  let score = 0;

  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const sq = square(file, rank);
      const p = board.squares[sq] ?? EMPTY;
      if (p === EMPTY) continue;

      const value = (VALUES[typeOf(p)] ?? 0) + (SQUARE_VALUE[p]?.[sq] ?? 0);
      score += colourOf(p) === WHITE ? value : -value;
    }
  }

  score += mobility(board);
  score += kingSafety(board);
  score += pawns(board);

  return board.turn === WHITE ? score : -score;
}
