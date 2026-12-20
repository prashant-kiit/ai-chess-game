/** Move ordering: the winnability heuristics, where they earn their keep.
 *
 * **They order; the search score decides.** Nothing in this file may change what
 * a **Move** is worth — a heuristic that could overrule the score would make
 * the search decoration
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * What they do is make alpha-beta cut sooner, which at a fixed budget is more
 * depth, and `ordering.test.ts` asserts that the **Shortlist** at a fixed
 * *depth* is identical with them on and off.
 *
 * In order of what they are worth:
 *
 * 1. the previous iteration's principal variation
 * 2. captures, winning ones first — **static exchange evaluation**, not MVV-LVA:
 *    the swap is simulated on the board, so a Queen taking a defended pawn sorts
 *    below the quiet Moves where it belongs
 * 3. killer Moves, two per ply
 * 4. the history heuristic, a from/to table of cut-offs
 * 5. the counter-move table — the quiet Move that best answered this exact
 *    Move of the **Opponent**'s
 *
 * **All of it is built within one search and discarded with it.** No corpus of
 * human games, no self-play, no file on disk: the tables below are filled by
 * this search's own nodes and thrown away when it answers.
 */

import type { Board } from "./board.ts";
import { FLAG_EN_PASSANT, NO_MOVE, fromOf, isCapture, isQuiet, promotionOf, toOf } from "./move.ts";
import {
  BISHOP,
  BISHOP_SLIDES,
  EMPTY,
  KING,
  KING_STEPS,
  KNIGHT,
  KNIGHT_STEPS,
  PAWN,
  QUEEN,
  QUEEN_SLIDES,
  ROOK,
  ROOK_SLIDES,
  WHITE,
  colourOf,
  onBoard,
  piece,
  typeOf,
} from "./pieces.ts";

/** What a piece is worth, by type — for **ordering** captures and nothing else.
 *
 * It lived in `evaluate.ts` until the learned **Evaluation** replaced the
 * hand-written one ([ADR-0020](../../docs/adr/0020-the-evaluation-is-learned-and-not-written.md)),
 * and it did not go with the tables, because MVV-LVA and the static exchange
 * below need to know a Queen outranks a Pawn whatever scores the leaves. **It
 * is not an Evaluation and no leaf node reads it**: these numbers decide the
 * order Moves are tried in, which changes the depth reached and never the score
 * returned — the property `ordering.test.ts` exists to assert.
 *
 * The King's is not a value — it is never captured — so it is zero.
 */
export const PIECE_VALUES = [0, 100, 320, 330, 500, 900, 0] as const;


/** The bands. Far enough apart that no amount of history can lift a quiet Move
 *  past a killer, or a killer past a winning capture. */
const PV = 1 << 24;
const WINNING_CAPTURE = 1 << 22;
const KILLER_FIRST = 1 << 21;
const KILLER_SECOND = KILLER_FIRST - 1;
const COUNTER = 1 << 20;
const LOSING_CAPTURE = -(1 << 22);

/** How many plies of killers to keep. Deeper than any iteration will reach. */
const PLIES = 128;

/** The tables one search fills and then forgets. */
export class Ordering {
  /** Two killers per ply: the quiet Moves that caused a cut-off at this depth
   *  elsewhere in the tree. */
  private readonly killers = new Int32Array(PLIES * 2);
  /** How often a quiet Move from one square to another caused a cut-off. */
  private readonly history = new Int32Array(128 * 128);
  /** The best reply to a given Move of the Opponent's, keyed by that Move's
   *  from and to. */
  private readonly counters = new Int32Array(128 * 128);

  /** Scratch space for `sort`, reused: an array per node is an allocation per
   *  node, which is the thing this package exists to not do. */
  private readonly scores = new Int32Array(256);

  /** `false` puts the search back on the generator's own order, which is what
   *  the "same Shortlist at a fixed depth" test compares against. The principal
   *  variation is part of iterative deepening rather than a heuristic, so it is
   *  not switched off with the rest. */
  constructor(private readonly enabled = true) {}

  /** Forget everything. Called when a `search()` begins, never between its
   *  iterations: killers and history are worth carrying from one depth to the
   *  next, and worth nothing at all from one Position to another. */
  clear(): void {
    this.killers.fill(NO_MOVE);
    this.history.fill(0);
    this.counters.fill(NO_MOVE);
  }

  /** Sort `moves` in place, best guess first. */
  sort(
    board: Board,
    moves: number[],
    ply: number,
    pvMove: number,
    previous: number,
  ): void {
    const scores = this.scores;
    for (const [index, move] of moves.entries()) {
      scores[index] = this.score(board, move, ply, pvMove, previous);
    }

    // Insertion sort: a move list is thirty or forty entries and nearly sorted
    // already, which is the case insertion sort is best at.
    for (let i = 1; i < moves.length; i++) {
      const move = moves[i] ?? NO_MOVE;
      const score = scores[i] ?? 0;
      let j = i - 1;
      while (j >= 0 && (scores[j] ?? 0) < score) {
        moves[j + 1] = moves[j] ?? NO_MOVE;
        scores[j + 1] = scores[j] ?? 0;
        j -= 1;
      }
      moves[j + 1] = move;
      scores[j + 1] = score;
    }
  }

  /** A quiet Move that caused a beta cut-off: remember it three ways.
   *
   * Only quiet Moves. A capture that cut off says nothing a capture's own
   * ordering does not already say, and filling the tables with them drowns the
   * quiet Moves they exist to order.
   */
  cutoff(move: number, ply: number, depth: number, previous: number): void {
    if (!this.enabled || !isQuiet(move)) return;

    const slot = ply * 2;
    if (this.killers[slot] !== move) {
      this.killers[slot + 1] = this.killers[slot] ?? NO_MOVE;
      this.killers[slot] = move;
    }

    // Depth squared, the usual weighting: a cut-off near the root is evidence
    // about far more Positions than one at a leaf.
    const at = (fromOf(move) << 7) | toOf(move);
    this.history[at] = (this.history[at] ?? 0) + depth * depth;

    if (previous !== NO_MOVE) {
      this.counters[(fromOf(previous) << 7) | toOf(previous)] = move;
    }
  }

  private score(board: Board, move: number, ply: number, pvMove: number, previous: number): number {
    if (move === pvMove) return PV;

    if (isCapture(move) || promotionOf(move) !== 0) {
      const gain = see(board, move);
      return (gain >= 0 ? WINNING_CAPTURE : LOSING_CAPTURE) + gain;
    }

    if (!this.enabled) return 0;

    const slot = ply * 2;
    if (this.killers[slot] === move) return KILLER_FIRST;
    if (this.killers[slot + 1] === move) return KILLER_SECOND;

    if (
      previous !== NO_MOVE &&
      this.counters[(fromOf(previous) << 7) | toOf(previous)] === move
    ) {
      return COUNTER;
    }

    return this.history[(fromOf(move) << 7) | toOf(move)] ?? 0;
  }
}

/** The swap, reused: `see` is called once per capture per node. */
const GAINS = new Int32Array(32);
const REMOVED_AT = new Int32Array(32);
const REMOVED_PIECE = new Int32Array(32);

/** **Static exchange evaluation**: what the whole exchange on a square is worth,
 *  assuming both sides keep taking while it pays.
 *
 * The swap is played out **in full** rather than cut short the moment the sign
 * is settled. The usual pruning answers "is this capture winning", which is all
 * ordering needs, but it answers 320 where the exchange is worth 220 — and a
 * number that is only right in its sign is a number nobody can hand-check,
 * which is what `ordering.test.ts` does to this function.
 *
 * Simulated on the board itself — each attacker is lifted off as it captures,
 * so a slider behind it is found by the next scan and x-rays cost nothing
 * extra. The board is put back exactly as it was found.
 *
 * Positive is good for the side to move. A Queen taking a pawn defended by a
 * pawn comes back around −800, which is what puts it below the quiet Moves.
 */
export function see(board: Board, move: number): number {
  const from = fromOf(move);
  const to = toOf(move);
  const promotion = promotionOf(move);

  const capturedType =
    (move & FLAG_EN_PASSANT) !== 0 ? PAWN : typeOf(board.squares[to] ?? EMPTY);

  let attackerSquare = from;
  let attackerType = typeOf(board.squares[from] ?? EMPTY);
  let side = board.turn;
  let depth = 0;
  let removed = 0;

  // A promotion both removes a pawn and puts a Queen on the square, which is
  // worth the difference whatever happens next.
  const promotionGain = promotion === 0 ? 0 : (PIECE_VALUES[promotion] ?? 0) - (PIECE_VALUES[PAWN] ?? 0);
  GAINS[0] = (PIECE_VALUES[capturedType] ?? 0) + promotionGain;

  // An en passant capture's victim is not on `to`, so it has to come off before
  // the scan, or a pawn that has just been captured goes on defending.
  const victim = (move & FLAG_EN_PASSANT) !== 0 ? to + (side === WHITE ? -16 : 16) : -1;
  if (victim >= 0) {
    REMOVED_AT[removed] = victim;
    REMOVED_PIECE[removed] = board.squares[victim] ?? EMPTY;
    removed += 1;
    board.squares[victim] = EMPTY;
  }

  for (;;) {
    depth += 1;
    if (depth >= GAINS.length) break;

    // What the side to move stands to win if it stops here, from the other
    // side's point of view.
    GAINS[depth] =
      (promotion === 0 || depth > 1 ? (PIECE_VALUES[attackerType] ?? 0) : (PIECE_VALUES[promotion] ?? 0)) -
      (GAINS[depth - 1] ?? 0);

    REMOVED_AT[removed] = attackerSquare;
    REMOVED_PIECE[removed] = board.squares[attackerSquare] ?? EMPTY;
    removed += 1;
    board.squares[attackerSquare] = EMPTY;

    side ^= 1;
    const next = leastValuableAttacker(board, to, side);
    if (next < 0) break;

    // **A King may not capture into check.** It is the last piece the scan
    // offers, so by the time it comes up the exchange is already losing for
    // this side — and if the other side still has an attacker, the capture is
    // not available at all. Without this a King "wins" every exchange, because
    // a King has no material value to lose.
    if (
      typeOf(board.squares[next] ?? EMPTY) === KING &&
      leastValuableAttacker(board, to, side ^ 1) >= 0
    ) {
      break;
    }

    attackerSquare = next;
    attackerType = typeOf(board.squares[next] ?? EMPTY);
  }

  for (let i = removed - 1; i >= 0; i--) {
    board.squares[REMOVED_AT[i] ?? 0] = REMOVED_PIECE[i] ?? EMPTY;
  }

  // Fold the swap back up: at every step the side to move takes the better of
  // stopping and continuing.
  for (let i = depth - 1; i > 0; i--) {
    GAINS[i - 1] = -Math.max(-(GAINS[i - 1] ?? 0), GAINS[i] ?? 0);
  }
  return GAINS[0] ?? 0;
}

/** The cheapest piece of `side` attacking `sq`, or −1. Cheapest, because the
 *  whole of static exchange is "both sides take with their least valuable
 *  piece". */
function leastValuableAttacker(board: Board, sq: number, side: number): number {
  const push = side === WHITE ? -16 : 16;
  const pawn = piece(PAWN, side);
  if (onBoard(sq + push + 1) && board.squares[sq + push + 1] === pawn) return sq + push + 1;
  if (onBoard(sq + push - 1) && board.squares[sq + push - 1] === pawn) return sq + push - 1;

  const knight = piece(KNIGHT, side);
  for (const step of KNIGHT_STEPS) {
    const at = sq + step;
    if (onBoard(at) && board.squares[at] === knight) return at;
  }

  const bishop = slider(board, sq, side, BISHOP_SLIDES, BISHOP);
  if (bishop >= 0) return bishop;

  const rook = slider(board, sq, side, ROOK_SLIDES, ROOK);
  if (rook >= 0) return rook;

  const queen = slider(board, sq, side, QUEEN_SLIDES, QUEEN);
  if (queen >= 0) return queen;

  const king = piece(KING, side);
  for (const step of KING_STEPS) {
    const at = sq + step;
    if (onBoard(at) && board.squares[at] === king) return at;
  }

  return -1;
}

/** The nearest piece of `type` (or a Queen, when asked for one) sliding onto
 *  `sq` along one of `slides`. */
function slider(
  board: Board,
  sq: number,
  side: number,
  slides: readonly number[],
  type: number,
): number {
  for (const step of slides) {
    for (let at = sq + step; onBoard(at); at += step) {
      const p = board.squares[at] ?? EMPTY;
      if (p === EMPTY) continue;
      if (colourOf(p) === side && typeOf(p) === type) return at;
      break;
    }
  }
  return -1;
}
