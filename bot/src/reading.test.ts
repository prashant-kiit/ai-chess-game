/** The two pure readings, against literals taken off a real rendered board. */

import assert from "node:assert/strict";
import test from "node:test";

import { describeResult, litDestinations } from "./reading.ts";

/** The real strings, off a real board. Every square is styled before anything
 *  is selected, which is why the answer is a diff and not "has a style". */
const RESTING = "width: 100%; height: 100%;";
const SELECTED = `${RESTING} box-shadow: inset 0 0 0 4px var(--accent);`;
const DESTINATION = `${RESTING} background: radial-gradient(circle, rgba(20, 22, 26, 0.35) 20%, transparent 22%);`;
const CAPTURE = `${RESTING} box-shadow: inset 0 0 0 4px rgba(20, 22, 26, 0.35);`;

test("the destinations are the squares whose style changed, less the selected one", () => {
  const before = { g1: RESTING, f3: RESTING, h3: RESTING, e2: RESTING };
  const after = { g1: SELECTED, f3: DESTINATION, h3: CAPTURE, e2: RESTING };

  assert.deepEqual(litDestinations(before, after, "g1"), ["f3", "h3"]);
});

test("a piece with nowhere to go lights nothing but itself", () => {
  const before = { a1: RESTING, a2: RESTING, b1: RESTING };
  const after = { a1: SELECTED, a2: RESTING, b1: RESTING };

  assert.deepEqual(litDestinations(before, after, "a1"), []);
});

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
