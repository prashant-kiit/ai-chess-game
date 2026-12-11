/** The one part of the OpenAI Decider with reasoning in it: what a reply means.
 *
 * Everything else in `openai.ts` is a POST and a header, and the gateway call
 * is exercised by running the Bot. No network here, and no mock gateway.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { Unusable, squaresFrom } from "./parse.ts";

const OFFERED = ["a2", "b1", "e2", "g1"];

test("a ranking comes back in the order the reply gave", () => {
  const text = JSON.stringify({ squares: ["g1", "e2", "a2"] });
  assert.deepEqual(squaresFrom(text, "squares", OFFERED), ["g1", "e2", "a2"]);
});

test("squares that were not offered are dropped, not corrected", () => {
  const text = JSON.stringify({ squares: ["e9", "h4", "e2"] });
  assert.deepEqual(squaresFrom(text, "squares", OFFERED), ["e2"]);
});

test("duplicates collapse to their first appearance", () => {
  const text = JSON.stringify({ squares: ["e2", "g1", "e2"] });
  assert.deepEqual(squaresFrom(text, "squares", OFFERED), ["e2", "g1"]);
});

test("a square is read however it is cased or padded", () => {
  const text = JSON.stringify({ to: " E2 " });
  assert.deepEqual(squaresFrom(text, "to", OFFERED), ["e2"]);
});

test("one destination reads the same way as a ranking", () => {
  assert.deepEqual(squaresFrom(JSON.stringify({ to: "g1" }), "to", OFFERED), ["g1"]);
});

test("prose around the JSON is a reply that did not do as it was asked", () => {
  const text = 'Thinking about it, {"squares": ["e2"]} looks best.';
  assert.throws(() => squaresFrom(text, "squares", OFFERED), Unusable);
});

test("malformed JSON is unusable", () => {
  assert.throws(() => squaresFrom('{"squares": ["e2"', "squares", OFFERED), Unusable);
});

test("the wrong field is unusable", () => {
  const text = JSON.stringify({ move: "e2e4" });
  assert.throws(() => squaresFrom(text, "squares", OFFERED), Unusable);
});

test("nothing left after filtering is a failure, not an empty answer", () => {
  const text = JSON.stringify({ squares: ["e9", "z1"] });
  assert.throws(() => squaresFrom(text, "squares", OFFERED), Unusable);
});

test("an empty list is a failure for the same reason", () => {
  assert.throws(() => squaresFrom(JSON.stringify({ squares: [] }), "squares", OFFERED), Unusable);
});
