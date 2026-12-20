/** The learned **Evaluation**: a **Position** in, one centipawn number out.
 *
 * The net is BitChess / ChessAI4F's `nnue_full_h512.bin`
 * (https://github.com/JasonFoster0809/ChessAI4F), vendored unmodified at
 * `search/nets/` with its MIT licence beside it — the one net found whose
 * *weights* are licensed and not merely its source. `search/nets/README.md`
 * records where it came from.
 *
 * **The arithmetic here is a port and not a design.** Every step below exists
 * because upstream's `nnue_eval_test.py` does it: the perspective flip, the
 * horizontal mirror, the King bucket table, the squared activation and the two
 * truncating divisions. `nnue.test.ts` checks this against that script's own
 * numbers, exactly and with no tolerance, because a net that is read *almost*
 * right loads, runs, and plays badly for no visible reason.
 *
 * **What it is not.** It is not a **Judge** — it values a Position and never
 * chooses, and its number never leaves the **Search** (`GLOSSARY.md`,
 * *Evaluation*). And it is not the `768 -> N -> 1` the spec first sketched: 8
 * King buckets with a horizontal mirror, 512 hidden per perspective, 8 output
 * buckets by piece count.
 *
 * **It is recomputed from scratch at every node.** The accumulator — patching
 * the first layer through `make`/`unmake` instead of rebuilding it — is
 * `.scratch/nnue-evaluation/issues/07-the-accumulator.md` and deliberately not
 * here: this issue answers whether the net plays better chess, and that one
 * answers whether it is fast enough.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Board, Changes } from "./board.ts";
import { BLACK, EMPTY, WHITE, colourOf, square, typeOf } from "./pieces.ts";

/** The eight bytes every file of this format starts with. */
const MAGIC = "LCNNUE01";

/** The quantisation this reader is written for. `QA` is the activation's
 *  ceiling and `QB` the output weights' scale; both are in the file, and a file
 *  claiming anything else is refused rather than read wrongly — the arithmetic
 *  below assumes these two numbers in three places. */
const QA = 255;
const QB = 64;

/** Which King bucket a King on each square of the **mirrored** half-board
 *  belongs to: four files wide, eight ranks tall, indexed `rank * 4 + file`.
 *  Copied from upstream. */
const KING_BUCKETS = [
  0, 1, 2, 3, 4, 4, 5, 5,
  6, 6, 7, 7, 6, 6, 7, 7,
  6, 6, 7, 7, 6, 6, 7, 7,
  6, 6, 7, 7, 6, 6, 7, 7,
] as const;

/** How many features one King bucket holds: 2 **Colours** x 6 piece types x 64
 *  squares, relative to the perspective being encoded. */
const FEATURES_PER_BUCKET = 768;

/** A net, as read. The arrays are the file's own bytes reinterpreted, in the
 *  order it writes them. */
export type Net = {
  readonly kingBuckets: number;
  readonly hidden: number;
  readonly outputBuckets: number;
  /** The divisor that turns this net's output into centipawns. In the file, so
   *  nothing here has to calibrate anything. */
  readonly scale: number;
  /** The feature transformer: `kingBuckets * 768 * hidden` weights. */
  readonly w1: Int16Array;
  /** The accumulator's starting value: `hidden` biases. */
  readonly b1: Int16Array;
  /** The output layer: `outputBuckets * 2 * hidden`, own perspective first. */
  readonly outW: Int16Array;
  /** One bias per output bucket, applied before the scale. */
  readonly outBias: Int32Array;
};

/** A net from its bytes.
 *
 * Refuses anything it does not recognise — the magic, the two quantisation
 * constants, or a file that is not exactly as long as its own header says it
 * should be. A reader that guesses at a format it half-knows produces an
 * Evaluation that is wrong without being broken.
 */
export function readNet(bytes: Uint8Array): Net {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.byteLength < 32) throw new Error(`a ${MAGIC} net is at least 32 bytes, got ${bytes.byteLength}`);

  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (magic !== MAGIC) throw new Error(`not a ${MAGIC} net: magic is ${JSON.stringify(magic)}`);

  const kingBuckets = view.getInt32(8, true);
  const hidden = view.getInt32(12, true);
  const outputBuckets = view.getInt32(16, true);
  const qa = view.getInt32(20, true);
  const qb = view.getInt32(24, true);
  const scale = view.getInt32(28, true);

  if (qa !== QA) throw new Error(`this reader quantises for QA ${QA}, the net says ${qa}`);
  if (qb !== QB) throw new Error(`this reader quantises for QB ${QB}, the net says ${qb}`);
  if (kingBuckets < 1 || hidden < 1 || outputBuckets < 1 || scale < 1) {
    throw new Error(`a ${MAGIC} net cannot have shape ${kingBuckets}/${hidden}/${outputBuckets}/${scale}`);
  }

  const w1Count = kingBuckets * FEATURES_PER_BUCKET * hidden;
  const outCount = outputBuckets * 2 * hidden;
  const expected = 32 + w1Count * 2 + hidden * 2 + outCount * 2 + outputBuckets * 4;
  if (bytes.byteLength !== expected) {
    throw new Error(`this net's header says ${expected} bytes and the file is ${bytes.byteLength}`);
  }

  // `slice` and not a view onto `bytes`: the typed arrays below need their own
  // two-byte alignment, which a subarray of an arbitrary buffer does not have.
  let at = bytes.byteOffset + 32;
  const w1 = new Int16Array(bytes.buffer.slice(at, at + w1Count * 2));
  at += w1Count * 2;
  const b1 = new Int16Array(bytes.buffer.slice(at, at + hidden * 2));
  at += hidden * 2;
  const outW = new Int16Array(bytes.buffer.slice(at, at + outCount * 2));
  at += outCount * 2;
  const outBias = new Int32Array(bytes.buffer.slice(at, at + outputBuckets * 4));

  return { kingBuckets, hidden, outputBuckets, scale, w1, b1, outW, outBias };
}

/** Where the vendored weights sit. Not exported: unlike `workerPath`, no caller
 *  outside this module has any use for the path. */
function netPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "nets", "nnue_full_h512.bin");
}

let vendored: Net | null = null;

/** The vendored net, read once.
 *
 * Lazily and not at import, because `perft` and the move generator's tests have
 * no use for six megabytes of weights.
 */
export function netOf(): Net {
  vendored ??= readNet(readFileSync(netPath()));
  return vendored;
}

/** Two accumulators, one per perspective, for a caller that keeps none of its
 *  own — `evaluateNet`, which rebuilds both every time it is asked.
 *
 * Module-level and not per call: `evaluate` is the hot path and this is the
 * allocation ADR-0016 exists to avoid. Both are fully overwritten from `b1`
 * before anything is added to them.
 */
const accumulators = [new Int32Array(1024), new Int32Array(1024)];

/** Which King bucket a perspective sits in and whether its view is mirrored,
 *  packed so `accumulate` can return both without allocating: `bucket * 2 +
 *  (mirror ? 1 : 0)`. */
function viewOf(board: Board, perspective: number): number {
  // Black's view is the board turned around, and either view is mirrored
  // left-to-right when its own King stands on the e-file or beyond — which is
  // what halves the King buckets the net has to have been trained for.
  const at = board.kings[perspective] ?? 0;
  let king = (at >> 4) * 8 + (at & 7);
  if (perspective === BLACK) king ^= 56;
  const mirror = king % 8 >= 4;
  if (mirror) king ^= 7;
  return (KING_BUCKETS[(king >> 3) * 4 + (king & 7)] ?? 0) * 2 + (mirror ? 1 : 0);
}

/** Where in `w1` one piece's contribution to one perspective begins. */
function featureOf(view: number, perspective: number, piece: number, sq0x88: number, hidden: number): number {
  let sq = (sq0x88 >> 4) * 8 + (sq0x88 & 7);
  if (perspective === BLACK) sq ^= 56;
  if ((view & 1) === 1) sq ^= 7;

  // Upstream counts piece types from zero and this package counts them from
  // one, so that `EMPTY` can be zero (`pieces.ts`).
  const relative = (colourOf(piece) === perspective ? 0 : 6) + (typeOf(piece) - 1);
  return ((view >> 1) * FEATURES_PER_BUCKET + relative * 64 + sq) * hidden;
}

/** Build one perspective's accumulator from the board, from scratch. */
function accumulate(net: Net, board: Board, perspective: number, into: Int32Array): number {
  const { hidden, w1, b1 } = net;
  const view = viewOf(board, perspective);

  into.set(b1.subarray(0, hidden));

  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const sq = square(file, rank);
      const p = board.squares[sq] ?? EMPTY;
      if (p === EMPTY) continue;

      const row = featureOf(view, perspective, p, sq, hidden);
      for (let j = 0; j < hidden; j++) into[j] = (into[j] ?? 0) + (w1[row + j] ?? 0);
    }
  }

  return view;
}

/** The output layer, over two accumulators that are already correct.
 *
 * `us` is the side to move's, which is what makes the answer *from the side to
 * move* without a flip anywhere.
 */
function output(net: Net, board: Board, us: Int32Array, them: Int32Array): number {
  const { hidden, outW, outBias } = net;

  // Which output head answers: emptier boards are a different kind of Position
  // than full ones, and the net was trained with eight of them.
  const bucket = Math.min(net.outputBuckets - 1, Math.max(0, Math.floor((board.pieceCount - 2) / 4)));
  const weights = bucket * 2 * hidden;

  // **Squared** clipped ReLU, and plain `number` arithmetic throughout: one
  // term reaches 2e9 and the sum of 1024 of them reaches 2e12, which a double
  // holds exactly and `| 0` would silently wrap.
  let total = 0;
  for (let i = 0; i < hidden; i++) {
    const ours = Math.min(QA, Math.max(0, us[i] as number));
    const theirs = Math.min(QA, Math.max(0, them[i] as number));
    total += ours * ours * (outW[weights + i] as number);
    total += theirs * theirs * (outW[weights + hidden + i] as number);
  }

  // Both divisions truncate **toward zero**, which is neither `>>` nor
  // `Math.floor` for a negative numerator — and a sign-dependent rounding error
  // is the one bug that cannot be found by looking at a single number.
  const value = Math.trunc(total / QA) + (outBias[bucket] ?? 0);
  return Math.trunc((value * net.scale) / (QA * QB));
}

/** What the net says this Position is worth **to the side to move**, in
 *  centipawns, computed from nothing.
 *
 * A port of upstream's `reference_eval`, in its order and with its rounding.
 * **This is the oracle**: `Accumulators` must agree with it exactly at every
 * Position, which is what its tests assert.
 */
export function evaluateNet(net: Net, board: Board): number {
  const { hidden } = net;

  if ((accumulators[0] as Int32Array).length < hidden) {
    accumulators[0] = new Int32Array(hidden);
    accumulators[1] = new Int32Array(hidden);
  }

  accumulate(net, board, WHITE, accumulators[0] as Int32Array);
  accumulate(net, board, BLACK, accumulators[1] as Int32Array);

  return output(net, board, accumulators[board.turn] as Int32Array, accumulators[board.turn ^ 1] as Int32Array);
}

/** How many plies of accumulator are kept. Deeper than the Search can go
 *  (`MAX_PLY` is 64 and quiescence stops there), with room to spare; past it the
 *  Evaluation falls back to rebuilding, which is slower and never wrong. */
const FRAMES = 96;

/** The most features one **Move** changes: a castling moves a King and a Rook,
 *  which is two off and two on. */
const CHANGES = 6;

/** The first layer, kept in step with the board instead of rebuilt.
 *
 * **This is the whole point of the architecture.** Rebuilding costs 32 pieces x
 * `hidden` multiply-accumulates at every node; patching costs the two to four
 * features a **Move** actually changes.
 *
 * **Lazily, and that is not an optimisation — it is the difference between a
 * speed-up and a slow-down.** `keepLegal` makes and unmakes *every*
 * pseudo-legal Move at every node, around 35 of them, purely to ask whether the
 * King is left in check. An accumulator that copied its parent on every `make`
 * would pay that copy thirty-five times per Position it was actually asked
 * about — measured, it made the sparse bench Positions *slower* than rebuilding
 * from nothing. So `made` records what changed and does no arithmetic at all;
 * the work happens in `evaluate`, which is the only place the answer is wanted.
 *
 * **King buckets break the easy story.** A King Move can change its own
 * perspective's bucket, or cross the e-file and flip its mirror, and either one
 * re-indexes *every* feature in that perspective — so there is nothing to patch
 * and that perspective is rebuilt. The other perspective is unaffected: a White
 * King Move never re-indexes Black's view.
 *
 * It is attached to one `Board` and must be the only thing attached to it.
 */
export class Accumulators implements Changes {
  private readonly frames: [Int32Array[], Int32Array[]];
  /** Whether a frame's accumulator is built, per perspective:
   *  `frame * 2 + perspective`. */
  private readonly built: Uint8Array;
  /** The view a built frame was built under, same indexing. */
  private readonly views: Int32Array;
  /** What each frame's **Move** changed, as `(piece, square, added)` triples. */
  private readonly changes: Int32Array;
  private readonly changed: Int32Array;
  private depth = 0;

  constructor(
    private readonly net: Net,
    private readonly board: Board,
  ) {
    const { hidden } = net;
    this.frames = [[], []];
    for (let frame = 0; frame < FRAMES; frame++) {
      this.frames[0].push(new Int32Array(hidden));
      this.frames[1].push(new Int32Array(hidden));
    }
    this.built = new Uint8Array(FRAMES * 2);
    this.views = new Int32Array(FRAMES * 2);
    this.changes = new Int32Array(FRAMES * CHANGES * 3);
    this.changed = new Int32Array(FRAMES);

    board.changes = this;
    this.build(WHITE);
    this.build(BLACK);
  }

  /** Build one perspective at the current frame, from the board. */
  private build(perspective: number): void {
    const into = this.frames[perspective === WHITE ? 0 : 1][this.depth];
    if (into === undefined) return;
    this.views[this.depth * 2 + perspective] = accumulate(this.net, this.board, perspective, into);
    this.built[this.depth * 2 + perspective] = 1;
  }

  made(): void {
    const next = this.depth + 1;
    if (next < FRAMES) {
      // Nothing is copied and nothing is added: this runs once per legality
      // test, which is around thirty-five times per Position.
      this.changed[next] = 0;
      this.built[next * 2] = 0;
      this.built[next * 2 + 1] = 0;
    }
    this.depth = next;
  }

  unmade(): void {
    this.depth -= 1;
  }

  moved(piece: number, sq: number, added: boolean): void {
    const depth = this.depth;
    if (depth >= FRAMES) return;

    const count = this.changed[depth] ?? 0;
    if (count >= CHANGES) return;

    const at = (depth * CHANGES + count) * 3;
    this.changes[at] = piece;
    this.changes[at + 1] = sq;
    this.changes[at + 2] = added ? 1 : 0;
    this.changed[depth] = count + 1;
  }

  /** What the net says this Position is worth to the side to move. */
  evaluate(): number {
    if (this.depth >= FRAMES) return evaluateNet(this.net, this.board);

    this.materialise(WHITE);
    this.materialise(BLACK);

    const white = this.frames[0][this.depth] as Int32Array;
    const black = this.frames[1][this.depth] as Int32Array;
    const ours = this.board.turn === WHITE;
    return output(this.net, this.board, ours ? white : black, ours ? black : white);
  }

  /** Make one perspective's accumulator correct at the current frame.
   *
   * Either it already is; or an ancestor is, under the *same* view, and the
   * **Moves** in between can be replayed onto a copy of it; or there is no such
   * ancestor and it is rebuilt from the board.
   *
   * Replaying is sound however far back the ancestor is, because an accumulator
   * is a sum over the pieces standing on the board and every feature in the
   * replay is indexed under one view: the intermediate Positions do not have to
   * have shared it, only the two ends.
   */
  private materialise(perspective: number): void {
    const index = perspective === WHITE ? 0 : 1;
    const depth = this.depth;
    const view = viewOf(this.board, perspective);

    if (this.built[depth * 2 + perspective] === 1 && this.views[depth * 2 + perspective] === view) return;

    let from = -1;
    for (let frame = depth - 1; frame >= 0; frame--) {
      if (this.built[frame * 2 + perspective] !== 1) continue;
      if (this.views[frame * 2 + perspective] === view) from = frame;
      break;
    }

    if (from < 0) {
      this.build(perspective);
      return;
    }

    const { hidden, w1 } = this.net;
    const accumulator = this.frames[index][depth] as Int32Array;
    accumulator.set(this.frames[index][from] as Int32Array);

    for (let frame = from + 1; frame <= depth; frame++) {
      const count = this.changed[frame] ?? 0;
      for (let change = 0; change < count; change++) {
        const at = (frame * CHANGES + change) * 3;
        const row = featureOf(view, perspective, this.changes[at] ?? 0, this.changes[at + 1] ?? 0, hidden);

        if (this.changes[at + 2] === 1) {
          for (let j = 0; j < hidden; j++) accumulator[j] = (accumulator[j] ?? 0) + (w1[row + j] ?? 0);
        } else {
          for (let j = 0; j < hidden; j++) accumulator[j] = (accumulator[j] ?? 0) - (w1[row + j] ?? 0);
        }
      }
    }

    this.views[depth * 2 + perspective] = view;
    this.built[depth * 2 + perspective] = 1;
  }
}
