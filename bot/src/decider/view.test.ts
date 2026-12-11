/** The board field, which is the only thing a Decider is told about the board. */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Occupant } from "../page/board.ts";
import { boardView } from "./view.ts";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

/** All 64 squares, with pieces where `pieces` says and nothing anywhere else.
 *
 * Built in a deliberately odd order — rank one first, then eight, then the
 * middle — because `readSquares` returns them in whatever order the DOM holds
 * them and the board field must not depend on that.
 */
function squares(pieces: Record<string, string>): Occupant[] {
  const order = ["1", "8", "2", "7", "3", "6", "4", "5"];
  return order.flatMap((rank) =>
    FILES.map((file) => ({
      square: `${file}${rank}`,
      piece: pieces[`${file}${rank}`] ?? null,
      style: "width: 100%; height: 100%;",
    })),
  );
}

const OPENING = {
  a8: "bR", b8: "bN", c8: "bB", d8: "bQ", e8: "bK", f8: "bB", g8: "bN", h8: "bR",
  a7: "bP", b7: "bP", c7: "bP", d7: "bP", e7: "bP", f7: "bP", g7: "bP", h7: "bP",
  a2: "wP", b2: "wP", c2: "wP", d2: "wP", e2: "wP", f2: "wP", g2: "wP", h2: "wP",
  a1: "wR", b1: "wN", c1: "wB", d1: "wQ", e1: "wK", f1: "wB", g1: "wN", h1: "wR",
};

test("the starting position is the FEN every chess text writes", () => {
  const view = boardView(squares(OPENING), "white", false);
  assert.equal(view.placement, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR");
});

test("the board field is written rank eight first for black too", () => {
  // react-chessboard flips the board for black; `data-square` does not, so the
  // notation must not flip either.
  const view = boardView(squares(OPENING), "black", false);
  assert.equal(view.placement, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR");
  assert.equal(view.own, "black");
});

test("empty squares count up and reset at the end of a rank", () => {
  const view = boardView(squares({ a8: "bK", h8: "wR", d4: "wP" }), "white", false);
  assert.equal(view.placement, "k6R/8/8/8/3P4/8/8/8");
});

test("an empty board is eight eights", () => {
  assert.equal(boardView(squares({}), "white", false).placement, "8/8/8/8/8/8/8/8");
});

test("check is carried through as the page said it", () => {
  assert.equal(boardView(squares(OPENING), "white", true).inCheck, true);
  assert.equal(boardView(squares(OPENING), "white", false).inCheck, false);
});
