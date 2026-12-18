/** A **Decider** that shows a **Shortlist** to an LLM and plays the **Move** the
 *  LLM names.
 *
 * The LLM half, and the question the whole feature exists to answer: given the
 * few Moves this repo's own **Search** could not separate, does an LLM choosing
 * between them do better than playing the head
 * ([ADR-0015](../../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md))?
 * `search.ts` is the other half — the same `Searching`, the same Shortlist, the
 * same **Suite** and **Judge** — so the two are comparable and the difference
 * between them is the LLM and nothing else.
 *
 * **It is one Decider and not two.** The Search has no opinion to defer to; it
 * only cut the list (ADR-0015), and `KINDS` holds `guided` once. Nothing in here
 * reaches for `search` or `llm` when the other is having a bad minute.
 *
 * **It reuses `llm.ts` wholesale** — the POST, the backoff, the correction loop,
 * the four `DECIDER_*` keys — and adds exactly one thing of its own: the
 * question (`prompt.ts`), which shows lines and hides scores.
 */

import type { DeciderConfig } from "../config.ts";
import { log } from "../log.ts";
import { Unusable } from "./failures.ts";
import { type Message, answer, asking } from "./llm.ts";
import { offeredMove } from "./offered.ts";
import { question } from "./prompt.ts";
import { Searching } from "./searching.ts";
import { offeredOf, shortlistedFor } from "./shortlisting.ts";
import type { Choice, Decider, Setting, Shortlisted, Shortlisting } from "./types.ts";

/** How much of a **Turn**'s budget the Search may have, leaving the rest for the
 *  ask.
 *
 * **The LLM's call comes out of the same budget as the search**: a ten-second
 * Turn is ten seconds of searching *and* asking, not ten of each
 * (`.scratch/search-decider/spec.md#the-search`). Nothing here can cap what the
 * gateway takes — `PACE` in the prompt is advice and
 * `<PART>_BOT_DECIDER_TIMEOUT_MS` is a ceiling, not a reservation — so the half
 * that can be budgeted is. Half and not a tuned fraction, because a number
 * between 0 and 1 for this would be the strength dial ADR-0015 refuses.
 *
 * It applies to a **Clock** only. An **Assessment** budgets the Search in nodes
 * and does not budget the ask at all: there is no Clock to run out, and the
 * latency of the ask is one of the things being measured.
 */
const SEARCH_SHARE = 0.5;

type GuidedConfig = Extract<DeciderConfig, { kind: "guided" }>;

export function guidedDecider(config: GuidedConfig, setting: Setting): Decider {
  const searching = new Searching(setting, SEARCH_SHARE);
  const gateway = asking(config);
  // What the last Move was chosen from, for an **Assessment** that records it
  // (`eval/rows.ts`). This is the Decider the three columns exist for.
  let last: Shortlisting | null = null;

  return {
    // The gateway included, as `llm.ts` does: `main.ts` knows one Decider's
    // config from another's only by this line.
    name: `guided (${config.model}) via ${config.baseUrl}`,

    shortlisting: () => last,

    async move(choice) {
      last = null;
      // Never empty, and never a Move the server has already refused this Turn —
      // which is also why the LLM is shown this list and not the whole Shortlist,
      // and why this is the list the Assessment records.
      const offered = offeredOf(await searching.shortlist(choice), choice);
      const { uci, ratified } = await guidedMove(offered, choice, gateway);
      last = shortlistedFor(offered, uci, ratified);
      return uci;
    },
  };
}

/** The Move, out of a Shortlist and an LLM. The seam `guided.test.ts` tests:
 *  everything around it is a worker thread and a POST.
 *
 * Three ways it answers, and the third is the interesting one:
 *
 * 1. **One Move offered: play it, and do not ask.** A forced mate or a single
 *    sound Move leaves nothing to choose between, so asking can only spend
 *    **Clock** and introduce a failure.
 * 2. **The LLM names a candidate: play it.** The corrections in `answer()` are
 *    `llm.ts`'s and are not reimplemented here, so an LLM that comes good on the
 *    second ask is an ordinary success and not a ratification.
 * 3. **The corrections are spent: play the head, and mark it ratified.** It does
 *    **not** throw: a `Transient` here would hand the Turn back to `playGame`
 *    with the whole search thrown away, and there is a perfectly good Move in
 *    hand. Counted rather than hidden, because a Decider choosing without
 *    consulting its LLM is close enough to the thing
 *    `.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`
 *    forbids that every Assessment reports the rate.
 *
 * A gateway that is **down** is none of the three and still raises. A 500, a
 * timeout or a refused key is not the LLM declining to choose, and quietly
 * ratifying one would turn a broken gateway into a `search` run that nobody
 * asked for and the summary would not show.
 */
export async function guidedMove(
  offered: readonly Shortlisted[],
  choice: Choice,
  ask: (messages: Message[]) => Promise<string>,
): Promise<{ uci: string; ratified: boolean }> {
  const head = offered[0]?.uci ?? "";

  if (offered.length === 1) {
    log(`one shortlisted move, playing ${offered[0]?.san ?? head} unasked`);
    return { uci: offeredMove(head, choice.moves), ratified: false };
  }

  try {
    const named = await answer(
      offered.map((move) => move.uci),
      question(choice, offered),
      ask,
    );
    return { uci: offeredMove(named, choice.moves), ratified: false };
  } catch (error) {
    if (!(error instanceof Unusable)) throw error;

    log(`decider ${error.message}, ratifying the head`);
    return { uci: offeredMove(head, choice.moves), ratified: true };
  }
}
