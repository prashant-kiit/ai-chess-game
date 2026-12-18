/** What the `guided` **Decider** does with a **Shortlist**, with the gateway
 *  stood in for.
 *
 * The seam is `guidedMove`: it holds the whole of what happens between a
 * Shortlist arriving and a **Move** being answered — the Position with nothing
 * to choose between, the LLM's answer, and the LLM that will not name one of the
 * candidates — and it runs the real `answer` and the real `moveFrom`, so a test
 * here fails for the reason a **Game** would. The worker thread around it is
 * `make bot-login`'s to prove.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { choiceFrom } from "./choice.ts";
import { guidedMove } from "./guided.ts";
import { CORRECTIONS } from "./llm.ts";
import { offeredOf } from "./shortlisting.ts";
import type { Choice, Shortlist } from "./types.ts";

const OPENING = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function opening(): Choice {
  const choice = choiceFrom(OPENING, "white", { own: "4:58", opponent: "4:55" }, new Set());
  assert.ok(choice !== null);
  return choice;
}

function shortlistOf(...ucis: readonly string[]): Shortlist {
  return {
    moves: ucis.map((uci) => ({ uci, san: uci, line: [uci], score: { cp: 0 } })),
    nodes: 1_000,
    depth: 8,
  };
}

/** Replies in order, and every conversation it was handed. */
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

/** A forced mate or a single sound Move leaves nothing to choose between, and
 *  asking can only introduce a failure — a **Clock** spent, a reply that is not
 *  a Move, a ratification counted against a Position nobody was undecided
 *  about. */
test("a single-Move Shortlist is played without the gateway being reached", async () => {
  const { ask, asked } = gateway([JSON.stringify({ move: "d2d4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4"), opening()), opening(), ask), {
    uci: "e2e4",
    ratified: false,
  });
  assert.equal(asked.messages.length, 0);
});

test("the Move the LLM names is the Move that is played", async () => {
  const { ask, asked } = gateway([JSON.stringify({ move: "g1f3" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4", "g1f3"), opening()), opening(), ask), {
    uci: "g1f3",
    ratified: false,
  });
  assert.equal(asked.messages.length, 1);
});

/** **Ratification**, and the one thing it must not do is throw: a `Transient`
 *  here would hand the Turn back to `playGame` with the whole search thrown
 *  away, and the Search has no opinion to defer to — it only cut the list
 *  (ADR-0015). */
test("an LLM that will not name a candidate gets the head, ratified, and no throw", async () => {
  const { ask, asked } = gateway([JSON.stringify({ move: "e4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4"), opening()), opening(), ask), {
    uci: "e2e4",
    ratified: true,
  });
  // Asked once and then corrected its full allowance, rather than given up on.
  assert.equal(asked.messages.length, 1 + CORRECTIONS);
});

/** The corrections are `llm.ts`'s and are not reimplemented: an LLM that comes
 *  good on the second ask is not a ratification. */
test("an LLM corrected into naming a candidate is not a ratification", async () => {
  const { ask } = gateway([JSON.stringify({ move: "e4" }), JSON.stringify({ move: "d2d4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4"), opening()), opening(), ask), {
    uci: "d2d4",
    ratified: false,
  });
});

/** A Move the server refused this Turn is not offered to the LLM, and a head
 *  that was refused is not what a ratification plays (ADR-0013). The LLM here
 *  names the refused Move, which is exactly the answer the list it was shown
 *  does not contain. */
test("a Move the server has refused is neither offered nor ratified into", async () => {
  const choice = choiceFrom(OPENING, "white", { own: "4:58", opponent: "4:55" }, new Set(["e2e4"]));
  assert.ok(choice !== null);
  const { ask, asked } = gateway([JSON.stringify({ move: "e2e4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4", "g1f3"), choice), choice, ask), {
    uci: "d2d4",
    ratified: true,
  });
  const first = asked.messages[0]?.[0]?.content ?? "";
  assert.ok(!first.includes("e2e4"), "a refused move was offered to the LLM");
});

/** The same Turn with only one Move left offered: there is nothing to choose
 *  between, so it is played unasked and is not a ratification either. */
test("a Shortlist with one Move left offered is played, not ratified", async () => {
  const choice = choiceFrom(OPENING, "white", { own: "4:58", opponent: "4:55" }, new Set(["e2e4"]));
  assert.ok(choice !== null);
  const { ask, asked } = gateway([JSON.stringify({ move: "e2e4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4"), choice), choice, ask), {
    uci: "d2d4",
    ratified: false,
  });
  assert.equal(asked.messages.length, 0);
});
