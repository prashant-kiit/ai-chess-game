/** What the question may say, which is the one part of `llm.ts` worth a test.
 *
 * The POST and the header are not tested; the prompt is, because a Move
 * written into it as an example is a Move a small model will answer with. The
 * llama3.2-3b Decider, shown `{"move": "e2e4"}`, answered `e2e4` to every
 * Position — playable as white from the start and unusable everywhere else.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { choiceFrom } from "./choice.ts";
import { question } from "./llm.ts";

/** Anything shaped like a UCI Move — `e2e4`, `e7e8q`. */
const UCI = /\b[a-h][1-8][a-h][1-8][qrbn]?\b/g;

const CLOCKS = { own: "4:58", opponent: "4:55" };

/** After 1. e4, with Black to move: `e2e4` is not among Black's Moves, so a
 *  prompt that names it names a Move the Decider cannot answer with. */
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";

test("names no move that was not offered", () => {
  const choice = choiceFrom(AFTER_E4, "black", CLOCKS, new Set());
  assert.ok(choice !== null);

  const named = question(choice).match(UCI) ?? [];
  const offered = new Set([...choice.moves, ...(choice.opponentMoves ?? [])]);

  for (const move of named) {
    assert.ok(offered.has(move), `question names ${move}, which was not offered`);
  }
});

test("names every offered move", () => {
  const choice = choiceFrom(AFTER_E4, "black", CLOCKS, new Set());
  assert.ok(choice !== null);

  const asked = question(choice);
  for (const move of choice.moves) assert.match(asked, new RegExp(`\\b${move}\\b`));
});
