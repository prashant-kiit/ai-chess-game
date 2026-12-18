/** The one piece of judgement in `search.ts`: which Shortlisted **Move** gets
 *  played.
 *
 * One line, and the two things around it are tested where they live — the budget
 * rule with the worker thread (`searching.test.ts`) and the refusal rule with
 * the record it decides the shape of (`shortlisting.test.ts`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { chosenFrom } from "./search.ts";
import type { Choice, Shortlist } from "./types.ts";

function choiceWith(own: string, moves: readonly string[]): Choice {
  return {
    position: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    own: "white",
    clocks: { own, opponent: own },
    moves,
    opponentMoves: null,
  };
}

function shortlistOf(...ucis: readonly string[]): Shortlist {
  return {
    moves: ucis.map((uci) => ({ uci, san: uci, line: [uci], score: { cp: 0 } })),
    nodes: 1000,
    depth: 4,
  };
}

test("the head of what is still offered is what gets played", () => {
  assert.equal(
    chosenFrom(shortlistOf("e2e4", "d2d4").moves, choiceWith("15:00", ["e2e4", "d2d4"])),
    "e2e4",
  );
});
