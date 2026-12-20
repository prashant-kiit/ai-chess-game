/** What a **Position** is worth, term by term.
 *
 * Each term here is one of `.scratch/stronger-search/issues/07-the-evaluation.md`'s,
 * and each is tested on its own rather than through `evaluate` — a term worth
 * a few tens of centipawns is invisible inside material plus piece-square
 * tables, so a test that read it off `evaluate` would pass with the term
 * deleted.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { boardFrom } from "./board.ts";
import { evaluate, kingSafety, mobility, pawns } from "./evaluate.ts";
import { BLACK, WHITE } from "./pieces.ts";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("mobility", () => {
  it("is zero in a mirrored Position", () => {
    assert.equal(mobility(boardFrom(START)), 0);
  });

  it("does not change sign with the side to move", () => {
    // The same Position, Black to move. Mobility is White-relative, as every
    // term in this file is; `evaluate` applies the one sign flip at the end.
    const black = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    assert.equal(mobility(boardFrom(black)), mobility(boardFrom(START)));
  });

  it("prefers a Rook on an open file to one shut in behind its own pawn", () => {
    // The same White Rook on a1, twice: once with the file open, once with its
    // own pawn on a2. Nothing else on the board has a weight.
    const open = mobility(boardFrom("7k/8/8/8/8/8/8/R6K w - - 0 1"));
    const shut = mobility(boardFrom("7k/8/8/8/8/8/P7/R6K w - - 0 1"));

    assert.ok(open > 0, "an open file is worth something");
    assert.ok(shut > 0, "a Rook with the rank to itself still has squares");
    assert.ok(open > shut, `open ${open} should beat shut ${shut}`);
  });

  it("counts a Knight in the centre above one in the corner", () => {
    const centre = mobility(boardFrom("7k/8/8/4N3/8/8/8/7K w - - 0 1"));
    const corner = mobility(boardFrom("7k/8/8/8/8/8/8/N6K w - - 0 1"));
    assert.ok(centre > corner, `centre ${centre} should beat corner ${corner}`);
  });

  it("counts a square held by an enemy piece and not one held by its own", () => {
    // A Rook facing an enemy pawn may capture it; facing its own it may not.
    const enemy = mobility(boardFrom("7k/8/8/8/8/p7/8/R6K w - - 0 1"));
    const own = mobility(boardFrom("7k/8/8/8/8/P7/8/R6K w - - 0 1"));
    assert.ok(enemy > own, `facing a capture ${enemy} should beat facing its own ${own}`);
  });

  it("says nothing about Pawns or Kings", () => {
    // Pawn and King mobility is what the piece-square tables already encode,
    // and a King that likes open squares is a King that walks into the middle.
    assert.equal(mobility(boardFrom("7k/8/8/8/8/8/8/7K w - - 0 1")), 0);
    assert.equal(mobility(boardFrom("7k/pppppppp/8/8/8/8/PPPPPPPP/7K w - - 0 1")), 0);
  });
});

describe("king safety", () => {
  it("is zero in a mirrored Position", () => {
    assert.ok(kingSafety(boardFrom(START)) === 0);
  });

  it("does not change sign with the side to move", () => {
    const black = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    assert.equal(kingSafety(boardFrom(black)), kingSafety(boardFrom(START)));
  });

  it("prefers an intact shield to a pushed one", () => {
    // Castled White King, h-pawn pushed two squares in the second. Black's side
    // is identical in both, so the difference is White's shield alone.
    const intact = kingSafety(boardFrom("rnbq1rk1/pppppppp/8/8/8/8/PPPPPPPP/RNBQ1RK1 w - - 0 1"));
    const pushed = kingSafety(boardFrom("rnbq1rk1/pppppppp/8/8/7P/8/PPPPPPP1/RNBQ1RK1 w - - 0 1"));
    assert.ok(intact > pushed, `intact ${intact} should beat pushed ${pushed}`);
  });

  it("prefers a pushed shield to a missing one", () => {
    const pushed = kingSafety(boardFrom("rnbq1rk1/pppppppp/8/8/7P/8/PPPPPPP1/RNBQ1RK1 w - - 0 1"));
    const gone = kingSafety(boardFrom("rnbq1rk1/pppppppp/8/8/8/8/PPPPPPP1/RNBQ1RK1 w - - 0 1"));
    assert.ok(pushed > gone, `pushed ${pushed} should beat gone ${gone}`);
  });

  it("counts enemy pieces bearing on the squares around the King", () => {
    // The same White King and shield; in the second a Black Queen and Rook are
    // trained on the squares in front of it.
    const quiet = kingSafety(boardFrom("6k1/8/8/8/8/8/5PPP/6K1 w - - 0 1"));
    const stormed = kingSafety(boardFrom("6k1/8/8/8/8/5qr1/5PPP/6K1 w - - 0 1"));
    assert.ok(stormed < quiet, `stormed ${stormed} should be worse than quiet ${quiet}`);
  });

  it("charges no shield to a King on the far rank, and still counts the storm", () => {
    // A White King on h8 has no square ahead of it on any of the three files,
    // so the shield loop skips all three — deliberate, not overlooked, because
    // `KING_TABLE` is already punishing a King for being there. The storm still
    // fires, which is what keeps the term from going silent.
    const quiet = kingSafety(boardFrom("6qK/8/8/8/8/8/8/1R4k1 w - - 0 1"));
    const stormed = kingSafety(boardFrom("6qK/6r1/8/8/8/8/8/1R4k1 w - - 0 1"));
    assert.ok(stormed < quiet, `stormed ${stormed} should be worse than quiet ${quiet}`);
  });

  it("says nothing in an endgame, where a King belongs in the open", () => {
    // Two Rooks and pawns is below the threshold: with the Queens off, a King
    // without a shield is a King walking to the centre, which is correct play
    // and not a weakness.
    assert.ok(kingSafety(boardFrom("r5k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1")) === 0);
  });
});

describe("pawn structure", () => {
  it("is zero in a mirrored Position", () => {
    assert.ok(pawns(boardFrom(START)) === 0);
  });

  it("does not change sign with the side to move", () => {
    const black = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    assert.equal(pawns(boardFrom(black)), pawns(boardFrom(START)));
  });

  it("penalises a doubled pawn", () => {
    // Four White pawns against four Black ones, mirrored, except that White's
    // are doubled on the b-file and Black's are not.
    const doubled = pawns(boardFrom("4k3/pppp4/8/8/8/1P6/PPP5/4K3 w - - 0 1"));
    const spread = pawns(boardFrom("4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1"));
    assert.ok(doubled < spread, `doubled ${doubled} should be worse than spread ${spread}`);
  });

  it("charges a doubled pawn to each pawn on the file, not once to the file", () => {
    // Pinned exactly, because the issue's prose reads like 12 a *pair* and the
    // number measured against `main-800` is 12 a *pawn*. Both Positions block
    // every pawn with an enemy pawn on the same file, so no passed bonus is in
    // either number and the arithmetic is only doubling and isolation.
    //
    // One each, mirrored: White −15 isolated, Black −15, so White-relative 0.
    assert.ok(pawns(boardFrom("4k3/8/8/8/8/p7/P7/4K3 w - - 0 1")) === 0);

    // White doubled on the a-file against one Black a-pawn:
    //   White  −15 × 2 isolated − 12 × 2 doubled = −54
    //   Black  −15 isolated                      = −15
    //   White-relative                            = −54 + 15 = −39
    // Charged once to the file instead of once to each pawn it would be −27.
    assert.equal(pawns(boardFrom("4k3/8/8/p7/P7/8/P7/4K3 w - - 0 1")), -39);
  });

  it("penalises an isolated pawn", () => {
    // One White pawn with a neighbour, against one with none.
    const joined = pawns(boardFrom("4k3/8/8/8/8/8/PP6/4K3 w - - 0 1"));
    const alone = pawns(boardFrom("4k3/8/8/8/8/8/P1P5/4K3 w - - 0 1"));
    assert.ok(alone < joined, `two isolated ${alone} should be worse than a pair ${joined}`);
  });

  it("rewards a passed pawn more the further it has gone", () => {
    // The same lone a-pawn on the 2nd rank and on the 7th. Both are isolated,
    // so that penalty is in both numbers and the difference is the passed
    // bonus alone — `PASSED_CP[6] - PASSED_CP[1]`, pinned exactly rather than
    // by direction, because the whole point of a rank table is its shape.
    const near = pawns(boardFrom("4k3/8/8/8/8/8/P7/4K3 w - - 0 1"));
    const far = pawns(boardFrom("4k3/P7/8/8/8/8/8/4K3 w - - 0 1"));
    assert.ok(far > near, `a pawn on the 7th ${far} should beat one on the 2nd ${near}`);
    assert.equal(far - near, 105);
  });

  it("does not call a pawn passed when an enemy pawn can stop it", () => {
    // Same file: the Black pawn is in front of it. Then the adjacent file,
    // which is what makes a passer a passer and not merely unblocked.
    assert.ok(pawns(boardFrom("4k3/8/8/p7/P7/8/8/4K3 w - - 0 1")) === 0);
    assert.ok(pawns(boardFrom("4k3/8/8/1p6/P7/8/8/4K3 w - - 0 1")) === 0);
  });

  it("says nothing about a board with no pawns", () => {
    assert.ok(pawns(boardFrom("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")) === 0);
  });
});

describe("evaluate", () => {
  it("is zero at the start, from either side", () => {
    // `=== 0` and not `assert.equal`: the flip for Black turns a zero into a
    // negative zero, which `assert/strict` distinguishes and chess does not.
    assert.ok(evaluate(boardFrom(START)) === 0);
    assert.ok(evaluate(boardFrom("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1")) === 0);
  });

  it("is from the side to move", () => {
    // White a Queen up.
    const white = boardFrom("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    const black = boardFrom("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1");

    assert.equal(white.turn, WHITE);
    assert.equal(black.turn, BLACK);
    assert.ok(evaluate(white) > 500, "a Queen up is winning for the side to move");
    assert.equal(evaluate(black), -evaluate(white));
  });
});
