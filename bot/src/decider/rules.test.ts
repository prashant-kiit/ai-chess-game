/** What the Bot asks `chess.js`, against Positions chosen for the awkward bits.
 *
 * `legalMoves` is barely worth testing — it is the library answering — so what
 * is tested here is the Bot's own reasoning around it: the UCI encoding, the
 * flip that asks about the Opponent, and the Positions where that flip cannot
 * be asked at all.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  afterLine,
  describePieces,
  inCheck,
  legalMoves,
  opponentMoves,
  sideToMove,
} from "./rules.ts";

const OPENING = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

test("the opening has the twenty Moves every chess text counts", () => {
  const moves = legalMoves(OPENING);
  assert.equal(moves.length, 20);
  assert.ok(moves.includes("e2e4"));
  assert.ok(moves.includes("g1f3"));
});

test("a promotion is four Moves to one square, named by the piece", () => {
  // White pawn on b7, nothing in its way, both kings out of the business.
  const moves = legalMoves("7k/1P6/8/8/8/8/8/7K w - - 0 1");
  const promotions = moves.filter((uci) => uci.startsWith("b7b8"));
  assert.deepEqual(promotions.sort(), ["b7b8b", "b7b8n", "b7b8q", "b7b8r"]);
});

test("castling is a king Move of two squares, which needs the rights in the FEN", () => {
  const withRights = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
  assert.ok(legalMoves(withRights).includes("e1g1"));

  // The same pieces on the same squares, with the rights spent. This is the
  // whole reason the Bot reads `data-fen` and not the rendered pieces.
  const withoutRights = "r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1";
  assert.ok(!legalMoves(withoutRights).includes("e1g1"));
});

test("en passant is only available to the side the FEN says it is", () => {
  const available = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1";
  assert.ok(legalMoves(available).includes("e5d6"));

  const spent = "4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1";
  assert.ok(!legalMoves(spent).includes("e5d6"));
});

test("the Opponent's replies are asked for by flipping the side to move", () => {
  const replies = opponentMoves(OPENING);
  assert.notEqual(replies, null);
  assert.equal(replies?.length, 20);
  assert.ok(replies?.includes("e7e5"));
});

test("the flip clears en passant, which belonged to the other side", () => {
  // White could play e5d6. Black cannot inherit that capture by the flip.
  const replies = opponentMoves("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  assert.ok(replies !== null);
  assert.ok(!replies.some((uci) => uci.endsWith("d6") && uci.startsWith("e5")));
});

test("the Opponent's replies are unknown while we are in check, not empty", () => {
  // Black rook on e8 checking the white king on e1.
  const checked = "4r2k/8/8/8/8/8/8/4K3 w - - 0 1";
  assert.equal(inCheck(checked), true);
  // Unknown, because the Position with Black to move is illegal: Black could
  // capture the king. An empty list would claim Black has no replies.
  assert.equal(opponentMoves(checked), null);
});

test("the side to move comes from the Position, not the screen", () => {
  assert.equal(sideToMove(OPENING), "white");
  assert.equal(sideToMove("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1"), "black");
});

test("the pieces are written out heaviest first, for a model that misreads FEN", () => {
  assert.equal(
    describePieces(OPENING),
    "White: K e1, Q d1, R a1 h1, B c1 f1, N b1 g1, P a2 b2 c2 d2 e2 f2 g2 h2\n" +
      "Black: K e8, Q d8, R a8 h8, B c8 f8, N b8 g8, P a7 b7 c7 d7 e7 f7 g7 h7",
  );
});

test("a side down to its king says so rather than listing nothing", () => {
  assert.equal(describePieces("7k/8/8/8/8/8/1P6/7K w - - 0 1"), "White: K h1, P b2\nBlack: K h8");
});

/** Where a **Shortlisted** line ends up, which is what the `guided` prompt
 *  describes the pieces of. The line arrives in SAN from `search/`'s own
 *  generator, so this is two chess libraries agreeing — and the one place they
 *  could disagree is the only reason it answers `null` rather than throwing.
 */
test("a line in SAN ends in the Position it leads to", () => {
  // 1. e4 e5 2. Nf3, from the start.
  const after = afterLine(OPENING, ["e4", "e5", "Nf3"]);
  assert.equal(after, "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2");
});

test("an empty line ends where it started", () => {
  assert.equal(afterLine(OPENING, []), OPENING);
});

test("a line this library will not replay is unknown, not an error", () => {
  // Nothing is to be gained by throwing: the prompt simply omits the pieces for
  // a line it could not follow, and still shows the Move and the line itself.
  assert.equal(afterLine(OPENING, ["e4", "Qxh8"]), null);
});
