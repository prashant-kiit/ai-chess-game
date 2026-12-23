/** What a **Decider** built on a **Shortlist** chose from, as an **Assessment**
 *  records it.
 *
 * Two functions, shared by the two Deciders that have a Shortlist: which of the
 * Shortlist was still on offer, and the record of what was taken from it. Shared
 * so the columns in `eval/rows.ts` are filled the same way by both, and a
 * `search` row and a `guided` row mean the same thing side by side.
 *
 * The **score is kept**. It is hidden from the LLM in exactly one place
 * (`prompt.ts`) and nowhere else: hiding it from an Assessment too would leave a
 * reader of `rows.jsonl` unable to tell a Shortlist the Search could not
 * separate from one it nearly could.
 */

import { log } from "../log.ts";
import { Unusable } from "./failures.ts";
import type { Choice, Shortlist, Shortlisted, Shortlisting } from "./types.ts";

/** Which of the Shortlist the server has not already refused, best first.
 *
 * `choice.moves` has had this Turn's refused **Moves** removed (ADR-0013) and
 * the Search knows nothing of them, so a Shortlisted Move that is not in it has
 * been refused. Walking past it is the Search being asked again with that Move
 * excluded, without paying the budget a second time for an answer that would be
 * identical — and for `guided` it is also the Move not being offered to the LLM,
 * which must not be invited to name a Move the server has already rejected.
 *
 * **Never empty**: a Shortlist with nothing offered left in it is `Unusable`.
 * That is a rules library disagreeing with the server about every Move the
 * Search liked, which is a premise worth reporting rather than working around.
 *
 * It logs the whole Shortlist, scores included, because this is the one place
 * both Deciders pass through on every Turn.
 */
export function offeredOf(shortlist: Shortlist, choice: Choice): Shortlisted[] {
  log(
    `depth ${shortlist.depth}, ${shortlist.nodes} nodes, shortlist ` +
      shortlist.moves
        .map((move) => `${move.san} ${"mate" in move.score ? `#${move.score.mate}` : move.score.cp}`)
        .join(", "),
  );

  const offered = shortlist.moves.filter((move) => choice.moves.includes(move.uci));
  if (offered.length === 0) {
    // `illegal`, and it is the **Search** that was wrong rather than a chooser:
    // every Move here was named cleanly and none of them was offered, which is
    // the same failure the word describes wherever else it is thrown. Rare
    // enough that collapsing it into the chooser's rate would not mislead, and
    // split anyway, because a kind inferred from which file threw is a kind
    // nobody can read off a row.
    throw new Unusable(
      "illegal",
      `no shortlisted move is still offered: ${shortlist.moves.map((move) => move.uci).join(" ") || "(empty shortlist)"}`,
    );
  }
  return offered;
}

/** The record of one Turn's Shortlist and what was taken from it.
 *
 * **The Shortlist recorded is the one that was chosen from** — `offeredOf`'s
 * answer, not the Search's whole Shortlist — because that is what `08` asks for
 * and because `chose` is an index into it. A Turn where the server had already
 * refused the Search's best Move plays the *offered* head, and indexing that
 * against the whole Shortlist would record it as `1`: a `guided` row would read
 * as the LLM overriding the head, a `search` row would read as an override by a
 * Decider that has no LLM at all, and the bench would then spend a **Judge**
 * search on a Move the server has already refused. On the bench nothing is ever
 * refused, so the two lists are the same list there — which is exactly why this
 * would have gone unnoticed.
 *
 * `chose` is `-1` only for a chosen **Move** that is not in the list at all,
 * which nothing here produces. Recorded rather than asserted: a wrong index in a
 * row is a number somebody can see, and a throw in the middle of a 200-Position
 * Assessment is an hour lost.
 */
export function shortlistedFor(
  offered: readonly Shortlisted[],
  chosen: string,
  ratified: boolean,
): Shortlisting {
  return {
    shortlist: offered.map((move) => ({ uci: move.uci, score: move.score })),
    chose: offered.findIndex((move) => move.uci === chosen),
    ratified,
  };
}
