/** Which of a **Shortlist** is still on offer, and what gets recorded about it.
 *
 * The index is the thing worth testing, and it is wrong in a way nothing would
 * notice: on the bench **nothing is ever refused**, so the offered list and the
 * Shortlist are the same list there, and an index taken against the wrong one
 * would be right on every row of every Assessment until the day a rules library
 * disagreed with the server. Both reviews of this feature found it; these are
 * the tests that keep it fixed.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { Unusable } from "./failures.ts";
import { offeredOf, shortlistedFor } from "./shortlisting.ts";
import type { Choice, Shortlist } from "./types.ts";

function choiceWith(moves: readonly string[]): Choice {
  return {
    position: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    own: "white",
    clocks: { own: "15:00", opponent: "15:00" },
    moves,
    opponentMoves: null,
  };
}

function shortlistOf(...ucis: readonly string[]): Shortlist {
  return {
    moves: ucis.map((uci, at) => ({ uci, san: uci, line: [uci], score: { cp: -at } })),
    nodes: 1_000,
    depth: 8,
  };
}

test("a Shortlist nothing has been refused from is offered whole", () => {
  const offered = offeredOf(shortlistOf("e2e4", "d2d4"), choiceWith(["e2e4", "d2d4", "g1f3"]));

  assert.deepEqual(
    offered.map((move) => move.uci),
    ["e2e4", "d2d4"],
  );
});

test("a Move the server has already refused is walked past", () => {
  // `choice.moves` has this Turn's refused Moves removed (ADR-0013), and the
  // Search knows nothing of them.
  const offered = offeredOf(shortlistOf("e2e4", "d2d4"), choiceWith(["d2d4", "g1f3"]));

  assert.deepEqual(
    offered.map((move) => move.uci),
    ["d2d4"],
  );
});

test("a Shortlist with nothing offered left in it is Unusable", () => {
  assert.throws(
    () => offeredOf(shortlistOf("e2e4", "d2d4"), choiceWith(["g1f3"])),
    (error: unknown) => error instanceof Unusable && /e2e4 d2d4/.test(error.message),
  );
});

test("an empty Shortlist is Unusable and says so", () => {
  assert.throws(
    () => offeredOf(shortlistOf(), choiceWith(["g1f3"])),
    (error: unknown) => error instanceof Unusable && /empty shortlist/.test(error.message),
  );
});

test("the index is into the list that was chosen from, head first", () => {
  const offered = offeredOf(shortlistOf("e2e4", "d2d4", "g1f3"), choiceWith(["e2e4", "d2d4", "g1f3"]));

  assert.deepEqual(shortlistedFor(offered, "e2e4", false), {
    shortlist: [
      { uci: "e2e4", score: { cp: -0 } },
      { uci: "d2d4", score: { cp: -1 } },
      { uci: "g1f3", score: { cp: -2 } },
    ],
    chose: 0,
    ratified: false,
  });
});

/** The bug both reviews found. Playing the offered head after the server refused
 *  the Search's best Move is **not** an override: a `guided` row would read as
 *  the LLM overruling the Search, a `search` row would read as an override by a
 *  Decider with no LLM at all, and the bench would then ask the **Judge** about
 *  the refused Move. */
test("playing the offered head after a refusal records index zero, not one", () => {
  const offered = offeredOf(shortlistOf("e2e4", "d2d4"), choiceWith(["d2d4"]));
  const record = shortlistedFor(offered, "d2d4", false);

  assert.equal(record.chose, 0);
  // The refused Move is not in the record either: it was not chosen from.
  assert.deepEqual(record.shortlist, [{ uci: "d2d4", score: { cp: -1 } }]);
});

test("a ratification is recorded against the head it actually played", () => {
  const offered = offeredOf(shortlistOf("e2e4", "d2d4", "g1f3"), choiceWith(["d2d4", "g1f3"]));
  const record = shortlistedFor(offered, "d2d4", true);

  assert.equal(record.chose, 0);
  assert.equal(record.ratified, true);
});
