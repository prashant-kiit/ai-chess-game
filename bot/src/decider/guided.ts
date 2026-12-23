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
import { answer, asking, type Asking } from "./llm.ts";
import { offeredMove } from "./offered.ts";
import { question } from "./prompt.ts";
import { SEARCH_NAME, Searching } from "./searching.ts";
import { offeredOf, shortlistedFor } from "./shortlisting.ts";
import type { Choice, Decider, Setting, Shortlisted, Shortlisting } from "./types.ts";

type GuidedConfig = Extract<DeciderConfig, { kind: "guided" }>;

export function guidedDecider(config: GuidedConfig, setting: Setting): Decider {
  const searching = new Searching(setting);
  const gateway = asking(config);
  // What the last Move was chosen from, for an **Assessment** that records it
  // (`eval/rows.ts`). This is the Decider the three columns exist for.
  let last: Shortlisting | null = null;

  return {
    // The gateway included, as `llm.ts` does: `main.ts` knows one Decider's
    // config from another's only by this line. The Search's version is in it
    // too, because this Decider's strength is the model's choosing *and* the
    // **Shortlist** it chose from — a Shortlist from a stronger Search is a
    // different thing to choose between, and ADR-0019's reason for naming the
    // budget applies to the engine behind it unchanged.
    name: `guided (${config.model}, ${SEARCH_NAME}) via ${config.baseUrl}`,

    shortlisting: () => last,

    async move(choice) {
      last = null;
      // Never empty, and never a Move the server has already refused this Turn —
      // which is also why the LLM is shown this list and not the whole Shortlist,
      // and why this is the list the Assessment records.
      const offered = offeredOf(await searching.shortlist(choice), choice);
      const { uci, ratified } = await guidedMove(offered, choice, gateway, config.corrections);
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
 *    sound Move leaves nothing to choose between, so asking can only cost a
 *    round trip and introduce a failure.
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
  ask: Asking,
  corrections?: number,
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
      spellings(offered),
      corrections,
    );
    return { uci: offeredMove(named, choice.moves), ratified: false };
  } catch (error) {
    if (!(error instanceof Unusable)) throw error;

    log(`decider ${error.message}, ratifying the head`);
    return { uci: offeredMove(head, choice.moves), ratified: true };
  }
}

/** The Shortlist's other spelling of each Move: its SAN, as `offeredMove` would
 *  read one, against the UCI it is the same Move as.
 *
 * `prompt.ts` shows both — `Move g1f3, written Nf3.` — and then asks for one of
 * the moves above "copied exactly as it is written", so a model that answers
 * `Nf3` has copied something that was written. Before this, the UCI list was the
 * only thing `answer` would accept and a SAN reply spent the corrections and
 * ratified the head: the LLM's actual choice was thrown away and the Move played
 * was whatever the loop landed on, which is the one outcome ADR-0015 measures.
 *
 * **Not a translation and not a parse.** The SAN is read off the same
 * `Shortlisted` the UCI came off, so this maps a name the Search itself gave the
 * Move onto that Move and nothing else. No SAN is computed here, which is
 * ADR-0016's line: `chess.js` does not get a say in what the LLM chose.
 *
 * **A spelling that could mean two things is left out**, because a Shortlist is
 * the one place where lowercasing can collide — `Bxc3` and `bxc3` are both
 * `bxc3` once cased, and both can be Shortlisted in the same Position. An
 * omitted spelling is merely unusable, which is a correction and then a
 * ratification; a guessed one puts a Move on the board that nothing chose
 * (`offered.ts`).
 */
function spellings(offered: readonly Shortlisted[]): ReadonlyMap<string, string> {
  const named = offered.map((move) => ({
    uci: move.uci.trim().toLowerCase(),
    san: move.san.trim().toLowerCase(),
  }));
  const taken = new Set(named.map((move) => move.uci));
  const times = new Map<string, number>();
  for (const { san } of named) times.set(san, (times.get(san) ?? 0) + 1);

  const spelt = new Map<string, string>();
  for (const { uci, san } of named) {
    // Empty, already a UCI on this Shortlist, or shared with another candidate:
    // all three are names that do not pick out one Move.
    if (san === "" || taken.has(san) || times.get(san) !== 1) continue;
    spelt.set(san, uci);
  }
  return spelt;
}
