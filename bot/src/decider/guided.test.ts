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
  const choice = choiceFrom(OPENING, "white", new Set());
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
 *  asking can only introduce a failure — a round trip spent, a reply that is not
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
  const choice = choiceFrom(OPENING, "white", new Set(["e2e4"]));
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
  const choice = choiceFrom(OPENING, "white", new Set(["e2e4"]));
  assert.ok(choice !== null);
  const { ask, asked } = gateway([JSON.stringify({ move: "e2e4" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlistOf("e2e4", "d2d4"), choice), choice, ask), {
    uci: "d2d4",
    ratified: false,
  });
  assert.equal(asked.messages.length, 0);
});

/** The prompt shows each candidate twice — `Move g1f3, written Nf3.` — and asks
 *  for "one of the moves above copied exactly as it is written", so a model that
 *  copies the SAN has done as it was told. It is the same Move: the SAN came off
 *  the same `Shortlisted` as the UCI, so taking it is membership and not a
 *  guess.
 *
 * Note `shortlistOf` writes the UCI into `san`, which is why every test above
 * passes with the two notations conflated. */
test("the SAN the prompt showed is the Move that is played, not a ratification", async () => {
  const shortlist: Shortlist = {
    moves: [
      { uci: "e2e4", san: "e4", line: ["e4"], score: { cp: 0 } },
      { uci: "g1f3", san: "Nf3", line: ["Nf3"], score: { cp: 0 } },
    ],
    nodes: 1_000,
    depth: 8,
  };
  const { ask, asked } = gateway([JSON.stringify({ move: "Nf3" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlist, opening()), opening(), ask), {
    uci: "g1f3",
    ratified: false,
  });
  assert.equal(asked.messages.length, 1);
});

/** Casing is `offeredMove`'s to tidy, here as everywhere: a model that shouts
 *  its SAN has still named the Move. */
test("a SAN is read however the model cased it", async () => {
  const shortlist: Shortlist = {
    moves: [
      { uci: "e2e4", san: "e4", line: ["e4"], score: { cp: 0 } },
      { uci: "g1f3", san: "Nf3", line: ["Nf3"], score: { cp: 0 } },
    ],
    nodes: 1_000,
    depth: 8,
  };
  const { ask } = gateway([JSON.stringify({ move: " NF3 " })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlist, opening()), opening(), ask), {
    uci: "g1f3",
    ratified: false,
  });
});

/** The one case a Shortlist can make ambiguous, and the one that must not be
 *  guessed: `Bxc3` and `bxc3` are the same string once cased, and both are legal
 *  here. Neither spelling is accepted, so the reply is an ordinary unusable one
 *  — corrected, then ratified — rather than a coin toss between a bishop and a
 *  pawn. */
test("a SAN two candidates share once cased names neither of them", async () => {
  const position = "rn1qk1nr/p1pppppp/8/4b3/1p6/2N5/PPPP1PPP/R1BQKBNR b KQkq - 0 1";
  const choice = choiceFrom(position, "black", new Set());
  assert.ok(choice !== null);
  const shortlist: Shortlist = {
    moves: [
      { uci: "b4c3", san: "bxc3", line: ["bxc3"], score: { cp: 0 } },
      { uci: "e5c3", san: "Bxc3", line: ["Bxc3"], score: { cp: 0 } },
    ],
    nodes: 1_000,
    depth: 8,
  };
  const { ask, asked } = gateway([JSON.stringify({ move: "bxc3" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlist, choice), choice, ask), {
    uci: "b4c3",
    ratified: true,
  });
  assert.equal(asked.messages.length, 1 + CORRECTIONS);
});

/** What a correction tells the model to copy is still one notation. The
 *  alternative spellings are accepted and never suggested: a correction that
 *  listed both would be teaching the model the notation that went wrong. */
test("a correction offers the UCI list and never the SAN", async () => {
  const shortlist: Shortlist = {
    moves: [
      { uci: "e2e4", san: "e4", line: ["e4"], score: { cp: 0 } },
      { uci: "g1f3", san: "Nf3", line: ["Nf3"], score: { cp: 0 } },
    ],
    nodes: 1_000,
    depth: 8,
  };
  const { ask, asked } = gateway([JSON.stringify({ move: "castles" }), JSON.stringify({ move: "g1f3" })]);

  assert.deepEqual(await guidedMove(offeredOf(shortlist, opening()), opening(), ask), {
    uci: "g1f3",
    ratified: false,
  });
  const correction = asked.messages[1]?.at(-1)?.content ?? "";
  assert.ok(correction.includes("e2e4, g1f3"), `the UCI list was not offered: ${correction}`);
  assert.ok(!/Nf3/i.test(correction), `the correction offered a SAN: ${correction}`);
});
