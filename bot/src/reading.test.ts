/** The wording of a Result, against the sentences `Game.tsx` renders. */

import assert from "node:assert/strict";
import test from "node:test";

import { describeResult } from "./reading.ts";

test("a win is logged by Colour, not as 'You'", () => {
  assert.equal(describeResult("You won by checkmate", "white"), "white won by checkmate");
  assert.equal(describeResult("You won by resignation", "black"), "black won by resignation");
});

test("a loss is logged as the Opponent's win", () => {
  assert.equal(describeResult("You lost by checkmate", "white"), "black won by checkmate");
  assert.equal(describeResult("You lost by resignation", "black"), "white won by resignation");
});

test("a draw reads the same to both Players, so it is passed through lowercased", () => {
  assert.equal(describeResult("Draw by stalemate", "white"), "draw by stalemate");
  assert.equal(
    describeResult("Draw by insufficient material", "black"),
    "draw by insufficient material",
  );
});

test("wording the Bot does not recognise is logged as the page said it", () => {
  // `Game.tsx` falls back to this when the server names a Result without a
  // Termination. Inventing better words for it here would be a guess.
  assert.equal(describeResult("The game is over.", "white"), "The game is over.");
});
