/** A **Decider** that plays the head of this repo's own **Search**'s
 *  **Shortlist**.
 *
 * The real competitor, and the thing `guided` has to beat. It reaches no
 * **Gateway**, knows no model, asks nothing over a network and uses no
 * Stockfish, no neural network, no opening book and no tablebase: everything it
 * plays comes out of `search/`, which is this repo's
 * ([ADR-0016](../../../docs/adr/0016-own-move-generation-not-chess-js.md)).
 *
 * **The Search does not choose; this does**
 * ([ADR-0015](../../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * What it chooses is the head of the Shortlist — the only exception being a head
 * the server has already refused this Turn, which is `chosenFrom`'s business
 * below. That is why it is the baseline the `guided` Decider is measured
 * against: the two are handed the same Shortlist by the same `Searching` and
 * differ only in what they do with it.
 *
 * **It reads no Clock.** The Search spends a fixed node count a **Position**, in
 * a **Game** and in an **Assessment** alike, so this Decider plays the same
 * strength on a fresh Clock and a nearly empty one — which is what makes an
 * Assessment of it a measurement of the chess
 * ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
 *
 * **It never defers to another Decider.** An answer the server will not take is
 * asked of this Search again, and a Search that cannot answer at all is
 * `Transient` (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`).
 */

import { offeredMove } from "./offered.ts";
import { SEARCH_NAME, Searching } from "./searching.ts";
import { offeredOf, shortlistedFor } from "./shortlisting.ts";
import type { Choice, Decider, Setting, Shortlisted, Shortlisting } from "./types.ts";

export function searchDecider(setting: Setting): Decider {
  const searching = new Searching(setting);
  // What the last Move was chosen from, for an **Assessment** that records it
  // (`eval/rows.ts`). Held here rather than returned, because a Decider answers
  // with a **Move** and nothing else.
  let last: Shortlisting | null = null;

  return {
    // The budget *and the engine version* in the one line the log prints at
    // startup — the same both in a Game and on the bench (ADR-0019), named
    // rather than implied so that a later change to either is visible in old
    // Assessments. `SEARCH_NAME` is the one place either is written.
    name: `search (${SEARCH_NAME})`,

    shortlisting: () => last,

    async move(choice) {
      last = null;
      const offered = offeredOf(await searching.shortlist(choice), choice);
      const chosen = chosenFrom(offered, choice);
      // Never ratified: there was no LLM to fail to answer. The head is what
      // this Decider plays on purpose, and recording it as a ratification would
      // read as a failure that did not happen.
      last = shortlistedFor(offered, chosen, false);
      return chosen;
    },
  };
}

/** The Move to play: the head of what is still on offer.
 *
 * The whole of this Decider's judgement, which is why it is one line and
 * exported for `search.test.ts`. It is handed `offeredOf`'s answer — the
 * Shortlist with this Turn's refused Moves walked past (ADR-0013) — so "the
 * head" here means the head of the list that was actually chosen from, which is
 * also what the Assessment records. `guided.ts` starts from the same list and
 * differs only in asking.
 */
export function chosenFrom(offered: readonly Shortlisted[], choice: Choice): string {
  // Membership and nothing more, as every other Decider's answer goes through:
  // what the *server* makes of the Move is settled by playing it. `offeredOf`
  // answers a non-empty list, so the index is sound; TypeScript wants the
  // fallback and it cannot be reached.
  return offeredMove(offered[0]?.uci ?? "", choice.moves);
}
