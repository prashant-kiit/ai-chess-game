/** The budget rule: what a **Turn** may spend, and on what basis.
 *
 * The one piece of judgement in `searching.ts` — the rest of that file is a
 * worker thread, which is `make bot-login`'s to prove. A budget an order of
 * magnitude out is wrong in a way no **Game** makes obvious: it looks like a
 * Decider that is merely weak.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { budgetFor } from "./searching.ts";
import type { Choice } from "./types.ts";

function choiceWith(own: string): Choice {
  return {
    position: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    own: "white",
    clocks: { own, opponent: own },
    moves: ["e2e4"],
    opponentMoves: null,
  };
}

test("an Assessment gets the fixed node budget and no Clock at all", () => {
  assert.deepEqual(budgetFor(choiceWith("15:00"), "assessment"), { nodes: 2_000_000 });
});

test("a Game gets a thirtieth of the Clock, capped at ten seconds", () => {
  // 15:00 is 900 seconds; a thirtieth is 30, which the cap cuts to 10.
  assert.deepEqual(budgetFor(choiceWith("15:00"), "game"), { ms: 10_000 });
  // 1:00 is 60 seconds, a thirtieth of which is under the cap.
  assert.deepEqual(budgetFor(choiceWith("01:00"), "game"), { ms: 2_000 });
});

test("a nearly empty Clock gets its thirtieth and no floor under it", () => {
  // Three seconds left is a Clock that wants a Move now. A hundred milliseconds
  // still finishes an iteration or two.
  assert.deepEqual(budgetFor(choiceWith("00:03"), "game"), { ms: 100 });
});

test("an unreadable Clock gets a small fixed budget and never the cap", () => {
  // The rule says nothing about a Clock that is not `mm:ss`, and the way to be
  // wrong about one that might be nearly out is to spend less, not more.
  assert.deepEqual(budgetFor(choiceWith("--:--"), "game"), { ms: 250 });
});
