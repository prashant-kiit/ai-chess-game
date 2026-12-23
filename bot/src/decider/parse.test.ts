/** The one part of the LLM Decider with reasoning in it: what a reply means.
 *
 * Everything else in `llm.ts` is a POST and a header, and the gateway call
 * is exercised by running the Bot. No network here, and no mock gateway.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { Unusable } from "./failures.ts";
import { moveFrom } from "./parse.ts";

const OFFERED = ["e2e4", "e2e3", "g1f3", "g1h3", "e7e8q", "e7e8n"];

test("the Move it named comes back", () => {
  assert.equal(moveFrom(JSON.stringify({ move: "g1f3" }), OFFERED), "g1f3");
});

test("a Move is read however it is cased or padded", () => {
  assert.equal(moveFrom(JSON.stringify({ move: " E2E4 " }), OFFERED), "e2e4");
});

test("the promotion piece is part of the Move, so the two promotions differ", () => {
  assert.equal(moveFrom(JSON.stringify({ move: "e7e8n" }), OFFERED), "e7e8n");
  assert.equal(moveFrom(JSON.stringify({ move: "e7e8q" }), OFFERED), "e7e8q");
});

test("a Move that was not offered is a failure, not corrected to a near one", () => {
  // `e2e4` is offered and this is one character off it. Mapping it there would
  // put a Move on the board that nothing chose.
  assert.throws(() => moveFrom(JSON.stringify({ move: "e2e5" }), OFFERED), Unusable);
  // **Illegal**: a Move named cleanly, in the notation asked for, that was never
  // offered. The one failure an Engine cannot have.
  assert.throws(() => moveFrom(JSON.stringify({ move: "e2e5" }), OFFERED), {
    kind: "illegal",
  });
});

test("a promotion with no piece on it was not offered either", () => {
  // The four promotions are four Moves; `e7e8` is none of them.
  assert.throws(() => moveFrom(JSON.stringify({ move: "e7e8" }), OFFERED), Unusable);
});

test("prose around the JSON is a reply that did not do as it was asked", () => {
  const text = 'Thinking about it, {"move": "e2e4"} looks best.';
  assert.throws(() => moveFrom(text, OFFERED), Unusable);
});

test("malformed JSON is unusable", () => {
  assert.throws(() => moveFrom('{"move": "e2e4"', OFFERED), Unusable);
  // **Malformed and not Illegal**: a reply that is not JSON named no Move at
  // all, so it says nothing about the Decider's chess (ADR-0023). The kind is
  // asserted here and in `offered.test.ts` because it is what the two rates in
  // `summary.md` are computed from.
  assert.throws(() => moveFrom('{"move": "e2e4"', OFFERED), { kind: "malformed" });
});

test("the wrong field is unusable", () => {
  assert.throws(() => moveFrom(JSON.stringify({ squares: ["e2"] }), OFFERED), Unusable);
});

test("a list where a Move was asked for is unusable", () => {
  // A ranking is what the two-call Decider wanted; this one asked for one Move.
  assert.throws(() => moveFrom(JSON.stringify({ move: ["e2e4"] }), OFFERED), Unusable);
});

test("JSON that is not an object at all is unusable", () => {
  assert.throws(() => moveFrom('"e2e4"', OFFERED), Unusable);
  assert.throws(() => moveFrom("null", OFFERED), Unusable);
});
