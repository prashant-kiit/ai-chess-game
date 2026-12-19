/** The question the `guided` **Decider** puts to an LLM: a **Shortlist**, its
 *  lines, and nothing else to choose from.
 *
 * Pure and tested, as `question()` in `llm.ts` is — and separate from it,
 * because the two Deciders ask different questions and `llm.ts`'s is
 * **unchanged**: the `llm` Decider still chooses from every legal **Move**.
 *
 * **What is shown**: the **Position**, where the pieces stand, and each
 * Shortlisted Move with six plies of its line in SAN and where the pieces stood
 * at the end of it. An LLM handed a line and no resulting Position has to replay
 * six plies in its head, which is an LLM guessing.
 *
 * **What is not shown: the score.** It is in the `Shortlisted` type and omitted
 * here, in one place, reviewable as one line — `prompt.test.ts` is what holds
 * it. Showing it makes the LLM an expensive `argmax`, because the Shortlist is
 * ordered best first and the score says which one that is; hiding the lines
 * instead would make it guess. Hiding the score from the LLM is not hiding it
 * from anyone else: it is in the log line and in every Assessment's rows.
 *
 * **What is not shown: a Clock.** No **Decider** is handed a **Clock** at all
 * ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)),
 * so there is no clock line and no sentence about answering quickly. Shown a
 * clock it could do nothing about, a model invents urgency; `prompt.test.ts` is
 * what holds this, as it holds the score.
 *
 * **What is dropped**: the full legal-move list and the opponent-replies list
 * that `llm.ts` shows. The Shortlist has replaced the first as the thing being
 * chosen from, and the second was a one-ply stand-in for exactly the lookahead
 * the **Search** now does properly.
 *
 * **Both spellings are answerable.** Each candidate is shown as a code and as
 * chess notation, so the closing instruction says both name the same Move rather
 * than leaving a model to guess which half "copied exactly as it is written"
 * meant. `guided.ts` accepts either; before it did, a model answering the
 * notation it had just been shown spent its corrections and ratified the head,
 * which threw its actual choice away — the one thing ADR-0015 measures.
 *
 * No example Move anywhere, for the reason `llm.ts` gives: shown
 * `{"move": "e2e4"}`, a 3B model answered `e2e4` to every Position.
 */

import { OBJECTIVE } from "./llm.ts";
import { afterLine, describePieces } from "./rules.ts";
import type { Choice, Shortlisted } from "./types.ts";

/** How much of a line to show.
 *
 * Six plies — three Moves each — because that is where the principal variation
 * stops being about the Move being chosen and starts being about the Position
 * three Moves away, which the LLM is not choosing from. Fixed in code and not a
 * key, with the window and the cap it belongs to
 * ([ADR-0015](../../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 */
const PLIES = 6;

/** The one thing still missing from a whole Position, for this prompt.
 *
 * `llm.ts`'s version says the moves so far are unknown "to you and to the
 * program asking", which with the reconstructed history
 * ([ADR-0017](../../../docs/adr/0017-the-move-history-is-reconstructed-from-painted-positions.md))
 * is no longer true of the program: the **Search** that produced these lines is
 * given the history when the Bot can vouch for it. It remains true of the LLM,
 * which is shown a Position and not a game, so it is said here in the narrower
 * form rather than dropped.
 */
const UNSEEN =
  "The moves played so far are not shown to you, so you cannot count repetition " +
  "or reason about the opening by name.";

/** What a **Shortlist** is, said once rather than implied.
 *
 * An LLM told only "here are some moves" has no reason to believe the list is
 * short because the program could not separate them, and will look for the
 * trick. The sentence that says what the list *is* is also the sentence that
 * says what the LLM is for.
 */
const SHORTLIST =
  "A chess program has already searched this position and ruled out every move " +
  "it could see a reason to rule out. The moves below are the ones it could not " +
  "separate, and one of them is the move you will play.";

/** The whole question. */
export function question(choice: Choice, shortlist: readonly Shortlisted[]): string {
  return [
    `You are playing ${choice.own} in a game of chess. It is your move.`,
    `Position, in FEN: ${choice.position}`,
    describePieces(choice.position),
    "",
    SHORTLIST,
    "",
    ...shortlist.flatMap((move) => candidate(choice.position, move)),
    OBJECTIVE,
    UNSEEN,
    "",
    'Answer as JSON with a single key "move", whose value is one of the moves ' +
      "above, copied exactly. Each move above is given twice, once as the code " +
      "the program plays it by and once as it is written in chess notation; " +
      'either names it, because the two are the same move: {"move": "<one of the ' +
      'moves above>"}. A promotion is five characters, the last being the piece ' +
      "the pawn becomes.",
  ].join("\n");
}

/** One Shortlisted Move: how to play it, how it reads, what follows it, and
 *  where that leaves the board. No score, which is the whole point. */
function candidate(position: string, move: Shortlisted): string[] {
  const line = move.line.slice(0, PLIES);
  const after = afterLine(position, line);

  return [
    `Move ${move.uci}, written ${move.san}.`,
    `  The line it leads to: ${line.join(" ")}`,
    // A line this repo's generator wrote and `chess.js` would not replay. The
    // Move and its line still stand; only the picture of the end of it is
    // missing, and saying so is better than quietly showing the wrong board.
    ...(after === null
      ? ["  Where that leaves the pieces could not be worked out."]
      : ["  Where that leaves the pieces:", ...describePieces(after).split("\n").map(indent)]),
    "",
  ];
}

function indent(line: string): string {
  return `    ${line}`;
}
