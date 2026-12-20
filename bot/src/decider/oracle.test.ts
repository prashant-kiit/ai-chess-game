/** The **Oracle**: the ceiling, and the guard that keeps it off a board.
 *
 * `bestOf` is the seam — everything around it is a **Judge** process and a
 * worker thread. It is handed the Shortlist and a function standing in for the
 * Judge, exactly as `guided.test.ts` hands `guidedMove` a function standing in
 * for the gateway.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Value } from "./types.ts";
import { deciderFrom } from "./index.ts";
import { bestOf } from "./oracle.ts";

/** A Shortlist, as `offeredOf` answers one. The scores are the **Search**'s and
 *  the Oracle ignores them: its whole point is that it does not believe them. */
function offered(...moves: readonly string[]) {
  return moves.map((uci) => ({ uci, san: uci, score: { cp: 0 } as Value, line: [uci] }));
}

/** A Judge that values the Position each Move led to, by Move. The values are
 *  **from the opponent's point of view**, as a real one's are: the side to move
 *  has flipped, so the lowest of them is the best Move. */
function judging(values: Readonly<Record<string, number>>) {
  return async (_fen: string, uci: string): Promise<Value> => ({ cp: values[uci] ?? 0 });
}

describe("the oracle", () => {
  it("takes the move the judge values best, and not the search's head", async () => {
    // The head is `e2e4`; the Judge says `d2d4` leaves the opponent worst off.
    const chosen = await bestOf(
      offered("e2e4", "d2d4", "g1f3"),
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      judging({ e2e4: 30, d2d4: -45, g1f3: 10 }),
    );

    assert.equal(chosen, "d2d4");
  });

  it("prefers a mate it is delivering to any centipawn score", async () => {
    const chosen = await bestOf(
      offered("e2e4", "d8h4"),
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      async (_fen, uci) => (uci === "d8h4" ? { mate: -1 } : { cp: 900 }),
    );

    // `mate -1` from the opponent's side is the opponent being mated.
    assert.equal(chosen, "d8h4");
  });

  it("keeps the head when the judge cannot separate them", async () => {
    // Every Move equal: the head is as good as anything, and an Oracle that
    // reordered ties would make its own ceiling depend on iteration order.
    const chosen = await bestOf(
      offered("e2e4", "d2d4", "g1f3"),
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      judging({ e2e4: 20, d2d4: 20, g1f3: 20 }),
    );

    assert.equal(chosen, "e2e4");
  });

  it("does not ask the judge about a shortlist of one", async () => {
    let asked = 0;
    const chosen = await bestOf(
      offered("e2e4"),
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      async () => {
        asked += 1;
        return { cp: 0 };
      },
    );

    assert.equal(chosen, "e2e4");
    assert.equal(asked, 0, "a shortlist of one has nothing to choose between");
  });
});

describe("the guard", () => {
  it("refuses to be built for a game", () => {
    assert.throws(
      () => deciderFrom({ kind: "oracle" }, "game"),
      /ceiling and not a player/,
      "an oracle in a Game would be a Bot playing with the judge's own answers",
    );
  });

  it("is built for an assessment", () => {
    const decider = deciderFrom({ kind: "oracle" }, "assessment");

    assert.match(decider.name, /oracle/);
    // The name says so wherever a Decider is named, which is every summary.
    assert.match(decider.name, /ceiling, not a player/);
  });
});
