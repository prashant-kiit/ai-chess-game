/** `bestmoveFrom`: which lines are an answer, and which are not.
 *
 * The whole of the Stockfish Decider's test surface. Nothing in here spawns the
 * engine — a test that waits on a WASM search is green until the day it is slow,
 * and then it is the only flake in a suite that has none
 * (`.scratch/stockfish-decider/spec.md#testing`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { Unusable } from "./failures.ts";
import { bestmoveFrom } from "./uci.ts";

test("reads the move, ignoring the ponder it came with", () => {
  assert.equal(bestmoveFrom("bestmove e2e4 ponder e7e5"), "e2e4");
});

test("reads a move with no ponder", () => {
  assert.equal(bestmoveFrom("bestmove e2e4"), "e2e4");
});

test("reads a promotion, which is five characters", () => {
  assert.equal(bestmoveFrom("bestmove e7e8q"), "e7e8q");
});

test("tolerates the whitespace a line arrives with", () => {
  assert.equal(bestmoveFrom("  bestmove g1f3\r"), "g1f3");
});

test("an info line is not an answer, and not a failure", () => {
  assert.equal(bestmoveFrom("info depth 4 score cp 31 pv e2e4 e7e5"), null);
  assert.equal(bestmoveFrom("readyok"), null);
  assert.equal(bestmoveFrom(""), null);
});

test("a line mentioning bestmove later is not a bestmove line", () => {
  assert.equal(bestmoveFrom("info string about to send bestmove e2e4"), null);
});

test("no move is unusable, not a null answer", () => {
  assert.throws(() => bestmoveFrom("bestmove (none)"), Unusable);
  // Malformed: the line is a well-formed answer naming no Move, which is the
  // Engine failing to answer rather than naming a Move nobody offered.
  assert.throws(() => bestmoveFrom("bestmove (none)"), { kind: "malformed" });
  assert.throws(() => bestmoveFrom("bestmove 0000"), Unusable);
  assert.throws(() => bestmoveFrom("bestmove a1a1"), Unusable);
});
