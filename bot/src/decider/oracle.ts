/** A **Decider** that plays the Shortlisted **Move** the **Judge** values best.
 *
 * **A ceiling, and not a player.** It is the number every chooser in front of a
 * **Shortlist** is playing for: the `acpl` of always taking the best Move the
 * **Search** put on the list. The distance from `search`'s `acpl` down to this
 * one is the whole prize an LLM — or a fine-tuned LLM, or a heuristic — could
 * ever win, and the distance from this one down to zero is what no chooser can
 * reach because the Search never offered it.
 *
 * It exists because that number was being argued about rather than measured
 * (`.scratch/stronger-search/issues/03-the-oracle-ceiling.md`). **Oracle** is in
 * `GLOSSARY.md`.
 *
 * **It cheats, on purpose and loudly.** It consults the very thing that scores
 * the Assessment, so its `acpl` is not a strength claim and it is meaningless
 * in a **Game**: `oracleDecider` throws unless the `Setting` is an
 * Assessment. The guard is a thrown error rather than a second mechanism
 * keeping it out of `KINDS`, because a Decider that is not in `KINDS` is a
 * Decider nobody can run, and this one has to be runnable by
 * `make assess PART=candidate` like any other.
 *
 * **It is not a Judge and not a Search.** It chooses, which is what makes it a
 * Decider at all (ADR-0015) — unlike `Searching`, which shortlists, and unlike
 * the `Judge`, which values and never chooses.
 */

import { centipawnsOf } from "../eval/cost.ts";
import { type Judge, startJudge } from "../eval/judge.ts";
import { log } from "../log.ts";
import { offeredMove } from "./offered.ts";
import { afterMove } from "./rules.ts";
import { SEARCH_NAME, Searching } from "./searching.ts";
import { offeredOf, shortlistedFor } from "./shortlisting.ts";
import type { Decider, Setting, Shortlisted, Shortlisting, Value } from "./types.ts";

/** What the Oracle asks of a Judge: what the Position a Move led to is worth.
 *
 * A function and not the `Judge` class, so `bestOf` is testable without an
 * engine process — the same seam `guided.ts` has for its gateway.
 */
export type Valuing = (position: string, uci: string) => Promise<Value>;

export function oracleDecider(setting: Setting): Decider {
  // **Before anything is started.** A Game that built one of these would
  // otherwise discover the problem on its first Turn, with a browser open and
  // an Opponent waiting.
  if (setting !== "assessment") {
    throw new Error(
      "the oracle decider consults the judge that scores it, so it is a ceiling and not a " +
        "player: it may only be built for an assessment, never for a game.",
    );
  }

  const searching = new Searching(setting);
  let judge: Judge | null = null;
  let last: Shortlisting | null = null;

  // Its own Judge process, not the Assessment's. `deciderFrom` hands a Decider
  // its config and the Setting and nothing else, and threading the bench's
  // Judge through it would put a field on every Decider for the sake of this
  // one. The second engine is the price (`03`).
  const valuing: Valuing = async (position, uci) => {
    judge ??= await startJudge();
    return (await judge.value(afterMove(position, uci))).value;
  };

  return {
    // Says what it is in the one line the log prints and in every summary that
    // names a Decider, because an `acpl` of 20 cp attributed to a player rather
    // than to a ceiling is the one way this number can mislead.
    name: `oracle (${SEARCH_NAME}, judge-chosen — a ceiling, not a player)`,

    shortlisting: () => last,

    async move(choice) {
      last = null;
      const offered = offeredOf(await searching.shortlist(choice), choice);
      const chosen = await bestOf(offered, choice.position, valuing);
      // Never ratified: there is no LLM here to fail to answer.
      last = shortlistedFor(offered, chosen, false);
      return offeredMove(chosen, choice.moves);
    },
  };
}

/** The Shortlisted Move the Judge values best. The seam `oracle.test.ts` tests.
 *
 * The value comes back **from the opponent's point of view**, because playing a
 * Move flips the side to move — so the best Move is the one leaving the
 * opponent *worst* off, and the comparison below is a minimum and not a
 * maximum. That sign is the single most likely way for this file to be wrong,
 * and it is the same one `costOf` exists to get right.
 *
 * **Ties keep the head.** The Search already ordered the list, and an Oracle
 * that reordered equal Moves would make its own ceiling depend on the order it
 * happened to ask in. Strictly better, or the earlier Move stands.
 *
 * **A Shortlist of one is not asked about**, as `guided.ts` does not ask its
 * LLM: there is nothing to choose between, and a Judge search costs seconds.
 */
export async function bestOf(
  offered: readonly Shortlisted[],
  position: string,
  valuing: Valuing,
): Promise<string> {
  // A **Shortlist** is never empty (`GLOSSARY.md`) and `offeredOf` answers a
  // non-empty list, so the index is sound; TypeScript wants the fallback and it
  // cannot be reached. Not a throw, for the reason `chosenFrom` in `search.ts`
  // does not throw on the identical line: both answers go through
  // `offeredMove`, which settles membership, so an impossible `""` is refused
  // there rather than guarded twice.
  const head = offered[0]?.uci ?? "";
  if (offered.length <= 1) return head;

  let best = head;
  let bestValue = Number.POSITIVE_INFINITY;
  for (const move of offered) {
    const value = centipawnsOf(await valuing(position, move.uci));
    if (value < bestValue) {
      best = move.uci;
      bestValue = value;
    }
  }

  if (best !== head) log(`oracle takes ${best} over the head ${head}`);
  return best;
}
