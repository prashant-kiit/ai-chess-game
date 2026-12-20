/** The **Evaluation**, checked against the arithmetic it was copied from.
 *
 * Every `cp` below was produced by ChessAI4F's own `nnue_eval_test.py`
 * (`reference_eval`), vendored at `search/nets/nnue_eval_test.py` so the claim
 * can be rechecked without a network, not by this package — the expected values come from
 * upstream's integer arithmetic so that a misreading of the format shows up as
 * a disagreement rather than as two implementations agreeing on the same
 * mistake. The comparison is **exact**: the net is integer arithmetic end to
 * end and there is no tolerance to hide a rounding bug in.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Board, boardFrom } from "./board.ts";
import { BOUND, evaluationOf } from "./evaluation.ts";
import { Accumulators, type Net, evaluateNet, netOf, readNet } from "./nnue.ts";
import { PERFT_CASES } from "./positions.ts";
import { START_POSITION } from "./search.ts";

/** Upstream's `write_self_test_network`, which builds a `hidden = 4` net from a
 *  formula rather than from training, so a reader can be checked against known
 *  weights. Copied so that the bytes this test reads are the bytes upstream's
 *  own numbers were produced from. */
function syntheticNet(hidden: number): ArrayBuffer {
  const w1 = new Int16Array(8 * 768 * hidden);
  for (let i = 0; i < w1.length; i++) w1[i] = ((i * 7 + Math.floor(i / 13)) % 17) - 8;
  const b1 = Int16Array.from([-25, 7, 19, 255]);
  const outW = new Int16Array(8 * 2 * hidden);
  for (let i = 0; i < outW.length; i++) outW[i] = ((i * 5 + 3) % 31) - 15;
  const outBias = Int32Array.from([-1100, -700, -300, 100, 300, 700, 1100, 1700]);

  const bytes = new Uint8Array(32 + w1.length * 2 + b1.length * 2 + outW.length * 2 + outBias.length * 4);
  const view = new DataView(bytes.buffer);
  bytes.set([...("LCNNUE01" as string)].map((c) => c.charCodeAt(0)), 0);
  for (const [index, word] of [8, hidden, 8, 255, 64, 400].entries()) view.setInt32(8 + index * 4, word, true);

  let at = 32;
  const write = (words: Int16Array | Int32Array, wide: boolean) => {
    for (const word of words) {
      if (wide) view.setInt32(at, word, true);
      else view.setInt16(at, word, true);
      at += wide ? 4 : 2;
    }
  };
  write(w1, false);
  write(b1, false);
  write(outW, false);
  write(outBias, true);

  return bytes.buffer;
}

/** The three Positions upstream's self-test uses, and ten more chosen to reach
 *  what those three do not: the horizontal mirror (a King on e-h), a King
 *  bucket other than the one a castled King sits in, and the sparse output
 *  buckets. */
const FENS = [
  START_POSITION,
  "r3k2r/ppp2ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPP2PPP/R3K2R b KQkq - 4 8",
  "4k3/8/2p5/3p4/3P4/2P5/8/4K3 w - - 0 1",
  "8/8/8/8/8/8/8/K6k w - - 0 1",
  "8/8/8/8/8/8/8/K6k b - - 0 1",
  "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
  "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
  "7k/8/8/8/8/8/8/K7 w - - 0 1",
  "k7/8/8/8/8/8/8/7K w - - 0 1",
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
  "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
  "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
  "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
] as const;

/** `reference_eval` against the synthetic `hidden = 4` network upstream's
 *  `write_self_test_network` builds. */
const SYNTHETIC_CP = [28, 78, 56, -59, -54, 58, -56, -56, -56, 28, -2, 30, 25] as const;

/** `reference_eval` against the vendored `nnue_full_h512.bin`. */
const VENDORED_CP = [31, 12, 33, -20, 23, 36, 52, -1, -1, 31, -29, 76, -105] as const;

/** `bench.ts`'s four Positions, by name. Repeated rather than imported, the way
 *  `bench.ts` repeats the node budget: that module runs a search on import. */
const BENCH_CASES = [
  { name: "start", fen: START_POSITION },
  { name: "kiwipete", fen: "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1" },
  { name: "middlegame", fen: "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10" },
  { name: "endgame", fen: "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1" },
] as const;

/** The same Position with the board turned around and the **Colours** swapped —
 *  White to move becomes Black to move, and nothing else about it changes.
 *
 * Castling rights and en passant are dropped because the net has no feature for
 * either: its view of a Position is which piece stands on which square, and
 * nothing else.
 */
function mirrored(fen: string): string {
  const [board, turn, , , ...rest] = fen.split(" ");
  const swapped = (board ?? "")
    .split("/")
    .reverse()
    .map((rank) => [...rank].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""));
  return [swapped.join("/"), turn === "w" ? "b" : "w", "-", "-", ...rest].join(" ");
}

describe("the weights' format", () => {
  it("refuses a file that is not LCNNUE01", () => {
    const bytes = new Uint8Array(32);
    assert.throws(() => readNet(bytes), /LCNNUE01/);
  });

  it("refuses a file whose constants it was not written for", () => {
    const bytes = new Uint8Array(syntheticNet(4));
    // QA, the fourth header word: 255 is the only value this reader quantises
    // for, so a file claiming another one is refused rather than read wrongly.
    new DataView(bytes.buffer).setInt32(8 + 3 * 4, 128, true);
    assert.throws(() => readNet(bytes), /QA/);
  });

  it("refuses a file that is shorter than its own header says", () => {
    const whole = new Uint8Array(syntheticNet(4));
    assert.throws(() => readNet(whole.subarray(0, whole.length - 2)), /bytes/);
  });

  it("reads the vendored net's shape", () => {
    const net = netOf();
    assert.equal(net.hidden, 512);
    assert.equal(net.kingBuckets, 8);
    assert.equal(net.outputBuckets, 8);
    assert.equal(net.scale, 400);
  });
});

describe("the learned Evaluation", () => {
  it("is what upstream's reference evaluator says, for a synthetic net", () => {
    const net = readNet(new Uint8Array(syntheticNet(4)));
    for (const [index, fen] of FENS.entries()) {
      assert.equal(evaluateNet(net, boardFrom(fen)), SYNTHETIC_CP[index], fen);
    }
  });

  it("is what upstream's reference evaluator says, for the vendored net", () => {
    const net = netOf();
    for (const [index, fen] of FENS.entries()) {
      assert.equal(evaluateNet(net, boardFrom(fen)), VENDORED_CP[index], fen);
    }
  });

  it("is a small number at the start, where the tables were exactly zero", () => {
    // `=== 0` was a property of symmetric hand-written tables and is not one of
    // a net's weights. A bound is what replaces it: a net that scored the start
    // Position at 300 would be a net read wrongly.
    assert.ok(Math.abs(evaluateNet(netOf(), boardFrom(START_POSITION))) < 50);
  });

  it("stays well inside the bound the Search reads as a mate", () => {
    // `MATE - MAX_PLY` is 29,936 and `BOUND` is 10,000, so the clamp is meant to
    // be unreachable rather than load-bearing. The perft Positions are the
    // widest spread of Positions this package has.
    const net = netOf();
    for (const { name, fen } of [...PERFT_CASES, ...BENCH_CASES]) {
      const score = evaluateNet(net, boardFrom(fen));
      assert.ok(Math.abs(score) < BOUND, `${name} scored ${score}, at or beyond the bound ${BOUND}`);
    }
  });

  it("values a Position and its colour-mirror alike", () => {
    // **This is the symmetry invariant, and it is not the tables' one.**
    // `03` claimed `evaluate(black) === -evaluate(white)` would survive for the
    // net; it does not, and cannot — that asserts the *same* Position with the
    // other side to move, and the net scores 788 one way and -732 the other,
    // because the two perspectives have their own King buckets and their own
    // mirroring. What *is* true by construction of the encoder is this: turn
    // the board around, swap the Colours, swap the side to move, and the number
    // does not move at all.
    const net = netOf();
    for (const fen of FENS) {
      assert.equal(evaluateNet(net, boardFrom(fen)), evaluateNet(net, boardFrom(mirrored(fen))), fen);
    }
  });

  it("is from the side to move", () => {
    // The start Position is symmetric, so both Colours value it alike — which
    // is the one case where "from the side to move" is invisible. A Queen up is
    // where the sign has to be right.
    const net = netOf();
    const white = evaluateNet(net, boardFrom("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"));
    const black = evaluateNet(net, boardFrom("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1"));

    assert.ok(white > 500, `a Queen up is winning for the side to move, got ${white}`);
    assert.ok(black < -500, `a Queen down is losing for the side to move, got ${black}`);
  });
});

describe("the Evaluation seam", () => {
  it("is bounded on both sides", () => {
    // `BOUND` is what keeps a mis-scaled net from hallucinating a mate, so it is
    // the seam's one behaviour rather than a detail of it. The unbounded number
    // is asserted inside the bound separately, above — this is the clamp being
    // in the path a **Search** actually takes.
    for (const { fen } of [...PERFT_CASES, ...BENCH_CASES]) {
      const board = boardFrom(fen);
      assert.ok(Math.abs(evaluationOf(board)(board)) <= BOUND);
    }
  });
});

describe("the accumulator", () => {
  /** Every Position reachable in `depth` **Moves**, with the incremental
   *  Evaluation checked against the one that rebuilds from nothing at each. */
  function walk(acc: Accumulators, net: Net, board: Board, depth: number): number {
    const rebuilt = evaluateNet(net, board);
    const patched = acc.evaluate();
    assert.equal(patched, rebuilt, `${board.fen()} patched ${patched}, rebuilt ${rebuilt}`);
    if (depth === 0) return 1;

    let seen = 1;
    const moves: number[] = [];
    board.moves(moves);
    for (const move of moves) {
      board.make(move);
      seen += walk(acc, net, board, depth - 1);
      board.unmake();
    }
    return seen;
  }

  // The perft Positions are chosen to reach castling, en passant, promotion and
  // the mirror — which is exactly the list of things that are not
  // two-features-off-two-on.
  for (const { name, fen } of PERFT_CASES) {
    it(`agrees with a rebuild at every Position reachable from ${name}`, () => {
      const net = netOf();
      const board = boardFrom(fen);
      const acc = new Accumulators(net, board);
      const seen = walk(acc, net, board, 3);
      assert.ok(seen > 100, `only ${seen} Positions walked`);
    });
  }

  it("restores the parent's Evaluation after unmake", () => {
    const net = netOf();
    const board = boardFrom("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
    const acc = new Accumulators(net, board);
    const before = acc.evaluate();

    const moves: number[] = [];
    board.moves(moves);
    for (const move of moves) {
      board.make(move);
      acc.evaluate();
      board.unmake();
      assert.equal(acc.evaluate(), before, "the parent's Evaluation did not come back");
    }
  });

  it("rebuilds a perspective whose King changed bucket", () => {
    // A King walking across the e-file flips its own view's mirror and leaves
    // the other perspective's alone. Patching through it without noticing is the
    // bug this whole class risks.
    const net = netOf();
    const board = boardFrom("4k3/8/8/8/8/8/8/4K2R w K - 0 1");
    const acc = new Accumulators(net, board);
    const moves: number[] = [];
    board.moves(moves);

    for (const move of moves) {
      board.make(move);
      assert.equal(acc.evaluate(), evaluateNet(net, board), board.fen());
      board.unmake();
    }
  });
});
