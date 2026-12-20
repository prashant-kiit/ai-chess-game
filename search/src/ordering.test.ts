/** Move ordering: that it orders, and that it does **not** score.
 *
 * The first test is the one that matters. If the **Shortlist** at a fixed
 * *depth* differs with the heuristics on and off, one of them is affecting what
 * a **Move** is worth — which would make the search decoration
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * The rest is static exchange on exchanges a person can check by hand.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { boardFrom } from "./board.ts";
import { isUci } from "./move.ts";
import { see } from "./ordering.ts";
import { searchToDepth } from "./search.ts";

/** The Moves and their scores — everything the cut is made on. The principal
 *  variation is left out on purpose: between two lines the search values
 *  identically it reports whichever it reached first, and which one that is
 *  *is* the ordering. */
function cut(fen: string, depth: number, heuristics: boolean): unknown {
  return searchToDepth(fen, depth, heuristics).moves.map((move) => [move.uci, move.score]);
}

const MIDDLEGAME = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("the heuristics order and do not score", () => {
  it("gives the same Shortlist at a fixed depth, on and off", () => {
    // Depth 5 as well as 4: the deeper the search, the more the heuristics
    // change the *order* it visits things in, so the deeper comparison is the
    // one that would catch a heuristic that changed the answer. It is also
    // where a scoring transposition table would show, if one is added here
    // again (`.scratch/stronger-search/depth-work.patch`): such a table is
    // built only with the heuristics on, so this test covers it.
    for (const fen of [START, MIDDLEGAME]) {
      assert.deepEqual(cut(fen, 4, true), cut(fen, 4, false), fen);
      assert.deepEqual(cut(fen, 5, true), cut(fen, 5, false), fen);
    }
  });

  it("reaches that depth in substantially fewer nodes", () => {
    // The whole deliverable: the same answer, sooner, and therefore a greater
    // depth at a fixed budget. The numbers of the day are in the issue's
    // `## Comments`.
    const on = searchToDepth(START, 5, true).nodes;
    const off = searchToDepth(START, 5, false).nodes;
    assert.ok(on < off * 0.75, `${on} nodes with the heuristics, ${off} without`);
  });
});

describe("static exchange", () => {
  /** What the exchange on this Move's square is worth, to the side to move. */
  function exchange(fen: string, uci: string): number {
    const board = boardFrom(fen);
    const moves: number[] = [];
    board.moves(moves);
    const move = moves.find((candidate) => isUci(candidate, uci));
    assert.ok(move !== undefined, `${uci} is not legal in ${fen}`);
    const value = see(board, move);
    // The swap is simulated on the board itself, so this is also the test that
    // it puts every piece back.
    assert.equal(board.fen(), fen, "see left the board changed");
    return value;
  }

  it("values a hanging pawn at a pawn", () => {
    assert.equal(exchange("4k3/8/8/3p4/8/8/8/3RK3 w - - 0 1", "d1d5"), 100);
  });

  it("values a Queen taking a defended pawn at a pawn minus a Queen", () => {
    assert.equal(exchange("4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1", "d1d5"), 100 - 900);
  });

  it("values a pawn taking a defended Knight at a Knight minus a pawn", () => {
    assert.equal(exchange("4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1", "e4d5"), 320 - 100);
  });

  it("values a Knight taking a defended pawn at a pawn minus a Knight", () => {
    assert.equal(exchange("4k3/8/2p5/3p4/8/4N3/8/4K3 w - - 0 1", "e3d5"), 100 - 320);
  });

  it("follows the x-ray behind the piece that just captured", () => {
    // Two Rooks each, doubled on the file. White wins a Rook: the recapture is
    // met by the Rook behind the one that took, which is only found because the
    // swap lifts each attacker off the board as it goes.
    assert.equal(exchange("4k3/3r4/3r4/8/8/3R4/3R4/4K3 w - - 0 1", "d3d6"), 500);
  });

  it("will not let a King recapture into check", () => {
    // The pawn on d5 is defended by the King on e6 and by nothing else, and
    // White has a second Rook behind the first — so the recapture is not
    // available and the pawn is simply won. A King has no material value to
    // lose, so without that rule it would "win" every exchange it is offered.
    assert.equal(exchange("8/8/4k3/3p4/8/8/3R4/3R3K w - - 0 1", "d2d5"), 100);
  });
});
