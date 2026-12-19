/** What the `guided` question may say, and the one thing it may not.
 *
 * **The score is the test.** It is in the `Shortlisted` type and omitted from
 * the prompt in exactly one place, which is the kind of thing that comes back
 * the next time somebody adds a field to the line — so the test is over the
 * rendered prompt and not over the function that renders a Move.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { choiceFrom } from "./choice.ts";
import { question } from "./prompt.ts";
import type { Choice, Shortlisted } from "./types.ts";

const OPENING = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function opening(): Choice {
  const choice = choiceFrom(OPENING, "white", new Set());
  assert.ok(choice !== null);
  return choice;
}

/** Three Moves the Search could not separate, valued differently — including a
 *  mate, because a mate distance is a score too and is written `#3`. */
const SHORTLIST: Shortlisted[] = [
  { uci: "e2e4", san: "e4", line: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"], score: { cp: 34 } },
  { uci: "d2d4", san: "d4", line: ["d4", "d5", "c4"], score: { cp: -12 } },
  { uci: "g1f3", san: "Nf3", line: ["Nf3"], score: { mate: 3 } },
];

test("the prompt names every shortlisted Move, in UCI, and no other Move", () => {
  const asked = question(opening(), SHORTLIST);
  const named = asked.match(/\b[a-h][1-8][a-h][1-8][qrbn]?\b/g) ?? [];

  const shortlisted = new Set(SHORTLIST.map((move) => move.uci));
  for (const move of shortlisted) assert.match(asked, new RegExp(`\\b${move}\\b`));
  for (const move of named) {
    assert.ok(shortlisted.has(move), `the prompt names ${move}, which was not shortlisted`);
  }
});

/** The one-line omission, held honest. A prompt that showed the scores would
 *  make the LLM an expensive `argmax` and the whole seam pointless. */
test("the prompt carries no centipawn figure and no mate distance", () => {
  const asked = question(opening(), SHORTLIST);

  for (const figure of ["34", "-12", "12", "#3"]) {
    assert.ok(!asked.includes(figure), `the prompt shows ${figure}, which is a score`);
  }
  assert.ok(!/\bcp\b|centipawn|\bmate in\b/i.test(asked), "the prompt talks about scores");
});

/** The other one-line omission, held the same way. A **Decider** is handed no
 *  **Clock** at all, and a prompt that mentioned one would be the one place the
 *  guarantee could rot without the compiler noticing
 *  ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)). */
test("the prompt says nothing about a clock", () => {
  const asked = question(opening(), SHORTLIST);

  assert.ok(!/clock|\btime\b|hurry|quickly/i.test(asked), "the prompt speaks of a Clock");
  // A readout as the header renders one: `mm:ss` is what used to be pasted in.
  assert.doesNotMatch(asked, /\b\d{1,2}:[0-5]\d\b/, "the prompt shows something shaped like a Clock");
});

test("a line is shown six plies deep and no deeper, in SAN", () => {
  const asked = question(opening(), SHORTLIST);

  assert.ok(asked.includes("e4 e5 Nf3 Nc6 Bb5 a6"), "the first six plies are not shown as a line");
  // The seventh ply of the first line. Six plies is the rule; a line that goes
  // further is cut rather than shown.
  assert.ok(!asked.includes("Ba4"), "the prompt shows a seventh ply");
});

test("a shorter line is shown as far as it goes", () => {
  assert.ok(question(opening(), SHORTLIST).includes("d4 d5 c4"));
});

/** Where the pieces end up, which is the reason the line is shown at all: an
 *  LLM that has to replay six plies in its head is an LLM guessing. */
test("each line says where the pieces stood at the end of it", () => {
  const asked = question(opening(), SHORTLIST);
  // After 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 the white bishop stands on b5 and the
  // black pawn on a6 — neither of which is true of the Position being asked
  // about.
  assert.match(asked, /B b5/);
  assert.match(asked, /a6/);
});

test("the prompt drops the legal-move list and the opponent's replies", () => {
  const asked = question(opening(), SHORTLIST);

  // 20 legal Moves in the opening, of which the Shortlist holds three. The
  // Shortlist has replaced the list as the thing being chosen from.
  assert.ok(!asked.includes("b1a3"), "the prompt still lists every legal move");
  assert.ok(!/opponent could then reply/i.test(asked), "the prompt still lists the replies");
});

test("the prompt shows the Position and where the pieces stand", () => {
  const asked = question(opening(), SHORTLIST);

  assert.ok(asked.includes(OPENING));
  assert.match(asked, /White: K e1/);
});
