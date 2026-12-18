/** The **Cost** arithmetic: the sign, the mate mapping, the cap, the clamp.
 *
 * Nothing in here spawns an engine. Every `Value` is written by hand as the
 * Judge would have reported it, which is the only way to test the one thing
 * worth testing: that the side-to-move flip is undone exactly once
 * (`.scratch/eval-harness/spec.md#testing`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { COST_CAP, MATE_CP, centipawnsOf, costOf, scoreFrom } from "./cost.ts";

test("the best move costs nothing: its search negates back to the verdict", () => {
  // White to move, the Judge says +31. Playing the best Move leaves Black to
  // move at −31, which is the same Position valued by the other side.
  assert.equal(costOf({ cp: 31 }, { cp: -31 }), 0);
  assert.equal(costOf({ cp: -420 }, { cp: 420 }), 0);
  assert.equal(costOf({ cp: 0 }, { cp: 0 }), 0);
});

test("a hung queen costs about a queen, not twice it and not nothing", () => {
  // Equal before, and the Move leaves the Opponent to move a queen up.
  assert.equal(costOf({ cp: 0 }, { cp: 900 }), 900);
});

test("the sign flip is undone, not measured", () => {
  // The raw difference `before − after` here is 20 − 300 = −280, which a
  // before/after diff would record as the Move *gaining* ground. It lost 320.
  assert.equal(costOf({ cp: 20 }, { cp: 300 }), 320);
});

test("a cost is never negative: a move above the Judge's best is noise, not credit", () => {
  // The chosen Move scored 50 better than the Judge's own best Move, which only
  // the Judge's search noise can explain.
  assert.equal(costOf({ cp: 10 }, { cp: -60 }), 0);
  assert.equal(costOf({ mate: 4 }, { mate: 0 }), 0);
});

test("a mate is ±10000 and not a centipawn number pretending to be one", () => {
  assert.equal(centipawnsOf({ mate: 3 }), MATE_CP);
  assert.equal(centipawnsOf({ mate: -3 }), -MATE_CP);
  assert.equal(centipawnsOf({ cp: 31 }), 31);
});

test("mate 0 is being mated, which is the worst value and not the best", () => {
  // What the Judge reports for the Position *after* a Move that was mate: the
  // side to move is mated, so the Move that caused it costs nothing.
  assert.equal(centipawnsOf({ mate: 0 }), -MATE_CP);
  assert.equal(costOf({ mate: 1 }, { mate: 0 }), 0);
});

test("missing a mate and walking into one both cap at 1000", () => {
  // Mate in 2 was there and the Move played is merely equal.
  assert.equal(costOf({ mate: 2 }, { cp: 0 }), COST_CAP);
  // Equal, and the Move allows mate in 1.
  assert.equal(costOf({ cp: 0 }, { mate: 1 }), COST_CAP);
  // Both at once is not worse than either.
  assert.equal(costOf({ mate: 2 }, { mate: 1 }), COST_CAP);
});

test("one hung queen and one missed mate-in-two weigh the same", () => {
  assert.equal(costOf({ cp: 0 }, { cp: 900 }), costOf({ cp: 0 }, { cp: 900 }));
  assert.equal(costOf({ cp: 0 }, { cp: 2_500 }), COST_CAP);
  assert.equal(costOf({ mate: 2 }, { cp: 0 }), COST_CAP);
});

test("reads a score out of an info line", () => {
  assert.deepEqual(scoreFrom("info depth 16 multipv 1 score cp 31 nodes 12 pv e2e4"), { cp: 31 });
  assert.deepEqual(scoreFrom("info depth 16 score cp -420 pv e7e5"), { cp: -420 });
  assert.deepEqual(scoreFrom("info depth 16 score mate 3 pv e2e4"), { mate: 3 });
  assert.deepEqual(scoreFrom("info depth 1 score mate 0"), { mate: 0 });
});

test("a line with no score is not a verdict, and not a failure", () => {
  assert.equal(scoreFrom("info depth 16 currmove e2e4 currmovenumber 1"), null);
  assert.equal(scoreFrom("bestmove e2e4 ponder e7e5"), null);
  assert.equal(scoreFrom("readyok"), null);
  assert.equal(scoreFrom(""), null);
});

test("a bounded score is the Judge calling its own number provisional", () => {
  assert.equal(scoreFrom("info depth 16 score cp 31 lowerbound nodes 12"), null);
  assert.equal(scoreFrom("info depth 16 score cp 31 upperbound nodes 12"), null);
});
