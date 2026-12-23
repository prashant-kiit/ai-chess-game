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
import { Unusable } from "./failures.ts";
import { CORRECTIONS, answer, question } from "./llm.ts";

/** Anything shaped like a UCI Move — `e2e4`, `e7e8q`. */
const UCI = /\b[a-h][1-8][a-h][1-8][qrbn]?\b/g;

/** After 1. e4, with Black to move: `e2e4` is not among Black's Moves, so a
 *  prompt that names it names a Move the Decider cannot answer with. */
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";

test("names no move that was not offered", () => {
  const choice = choiceFrom(AFTER_E4, "black", new Set());
  assert.ok(choice !== null);

  const named = question(choice).match(UCI) ?? [];
  const offered = new Set([...choice.moves, ...(choice.opponentMoves ?? [])]);

  for (const move of named) {
    assert.ok(offered.has(move), `question names ${move}, which was not offered`);
  }
});

test("names every offered move", () => {
  const choice = choiceFrom(AFTER_E4, "black", new Set());
  assert.ok(choice !== null);

  const asked = question(choice);
  for (const move of choice.moves) assert.match(asked, new RegExp(`\\b${move}\\b`));
});

/** A **Decider** is handed no **Clock**, and this is the one place the guarantee
 *  could rot without the compiler noticing
 *  ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)). */
test("says nothing about a clock", () => {
  const choice = choiceFrom(AFTER_E4, "black", new Set());
  assert.ok(choice !== null);

  const asked = question(choice);
  assert.ok(!/clock|\btime\b|hurry|quickly/i.test(asked), "the question speaks of a Clock");
  // A readout as the header renders one: `mm:ss` is what used to be pasted in.
  assert.doesNotMatch(asked, /\b\d{1,2}:[0-5]\d\b/, "the question shows something shaped like a Clock");
});

/** The correction loop, with the gateway stood in for.
 *
 * The seam is `answer`: it holds the whole of what happens to an unusable
 * reply, and it runs the real `moveFrom`, so a test here fails for the same
 * reason a Game would. The POST around it is still untested, and still a POST.
 */

const OFFERED = ["d5f4", "d5b6", "d5e7", "g1h1"];

/** Replies in order, and a count of how many times it was asked. */
function gateway(replies: readonly string[]): {
  ask: (messages: { role: string; content: string }[]) => Promise<string>;
  asked: { messages: { role: string; content: string }[][] };
} {
  const asked: { messages: { role: string; content: string }[][] } = { messages: [] };
  let at = 0;
  return {
    ask: (messages) => {
      asked.messages.push([...messages]);
      const reply = replies[at] ?? replies[replies.length - 1] ?? "";
      at += 1;
      return Promise.resolve(reply);
    },
    asked,
  };
}

test("a reply that names an offered Move is not asked about twice", async () => {
  const { ask, asked } = gateway([JSON.stringify({ move: "d5f4" })]);
  assert.equal(await answer(OFFERED, "the question", ask), "d5f4");
  assert.equal(asked.messages.length, 1);
});

test("a correction budget of zero throws the first Unusable, uncorrected", async () => {
  // **The bench's default** (ADR-0023). One question, one **Reply**, and
  // whatever the Reply was is what is counted: a **Malformed** or **Illegal**
  // rate measured after two corrections is partly a measurement of correcting.
  const { ask, asked } = gateway([
    JSON.stringify({ move: "d5" }),
    JSON.stringify({ move: "d5b6" }),
  ]);

  await assert.rejects(() => answer(OFFERED, "the question", ask, new Map(), 0), Unusable);
  // Asked once, and not asked again with the Move it would have answered.
  assert.equal(asked.messages.length, 1);
});

test("the Bot's budget is unchanged, and corrects as it always did", async () => {
  // The other half of the same ADR: a **Game** must produce a **Move**, so the
  // Bot corrects. `CORRECTIONS` is the default, so a caller that passes nothing
  // behaves exactly as every caller did before the budget was a parameter.
  const { ask, asked } = gateway([
    JSON.stringify({ move: "d5" }),
    JSON.stringify({ move: "d5b6" }),
  ]);

  assert.equal(await answer(OFFERED, "the question", ask, new Map(), CORRECTIONS), "d5b6");
  assert.equal(asked.messages.length, 2);
});

test("an unusable reply is asked again, and the next answer stands", async () => {
  const { ask, asked } = gateway([
    JSON.stringify({ move: "d5" }),
    JSON.stringify({ move: "d5b6" }),
  ]);
  assert.equal(await answer(OFFERED, "the question", ask), "d5b6");
  assert.equal(asked.messages.length, 2);
});

/** The captured failure: `llama3.2-3b` answered `d5` — the square its own
 *  knight stood on — to position 84 of the `main` Suite, and answered it again
 *  on a fresh ask, four times out of four. A plain repeat of the question
 *  recovers nothing; the correction has to say what was wrong with the reply.
 */
test("the correction names the Move that was not offered, and the list again", async () => {
  const { ask, asked } = gateway([
    JSON.stringify({ move: "d5" }),
    JSON.stringify({ move: "d5" }),
    JSON.stringify({ move: "d5f4" }),
  ]);
  assert.equal(await answer(OFFERED, "the question", ask), "d5f4");

  const second = asked.messages[1] ?? [];
  const correction = second[second.length - 1]?.content ?? "";

  // The rejected reply, quoted back. Backslashes dropped first: the reply is
  // embedded as a JSON string, so `d5` arrives as `\"d5\"` and a test that
  // insisted on bare quotes would be testing the escaping.
  assert.ok(
    correction.replaceAll("\\", "").includes('"d5"'),
    "the correction does not say what it answered",
  );
  for (const move of OFFERED) assert.match(correction, new RegExp(`\\b${move}\\b`));

  // The reply it is being corrected about is in the conversation, so the model
  // is not simply asked the same question again.
  assert.ok(second.some((message) => message.role === "assistant"));
});

test("a Decider that will not name an offered Move is Unusable, not asked for ever", async () => {
  const { ask, asked } = gateway([JSON.stringify({ move: "d5" })]);
  await assert.rejects(() => answer(OFFERED, "the question", ask), Unusable);
  assert.equal(asked.messages.length, 1 + CORRECTIONS);
});
