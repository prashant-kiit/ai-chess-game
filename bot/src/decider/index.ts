/** Which Deciders there are, and how one is chosen.
 *
 * Two lists rather than one dynamic import: there are a handful of these and
 * the list is worth being able to read. A further one — another model, another
 * search, an RL policy — is one file beside this one and two lines in here.
 *
 * `KINDS` exists so the names and the config union cannot drift: it is a record
 * over `DeciderConfig["kind"]`, so a third arm that nobody added a name for,
 * and a name that is not an arm, are both compile errors. `deciderFrom` is a
 * switch rather than a record of builders because each Decider takes its own
 * arm of the union and only a switch narrows it — a record would hand every
 * builder the whole union back.
 *
 * Exactly one is built per run. Nothing here composes two or wraps one in
 * another: a Decider that deferred to a second would make every run a mixture
 * nobody chose
 * (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`).
 */

import type { DeciderConfig } from "../config.ts";
import { guidedDecider } from "./guided.ts";
import { llmDecider } from "./llm.ts";
import { oracleDecider } from "./oracle.ts";
import { searchDecider } from "./search.ts";
import { stockfishDecider } from "./stockfish.ts";
import type { Decider, Setting } from "./types.ts";

/** Every way of choosing, by the name `<PART>_BOT_DECIDER` takes. */
const KINDS: Record<DeciderConfig["kind"], true> = {
  guided: true,
  llm: true,
  oracle: true,
  search: true,
  stockfish: true,
};

/** The names, for the error a wrong `<PART>_BOT_DECIDER` gets. `config.ts`
 *  validates against this so a typo fails at startup rather than at the first
 *  Move. */
export const DECIDER_NAMES = Object.keys(KINDS);

/** Whether a name is one of them, which is what lets `config.ts` go from the
 *  string in `.env` to an arm of the union. */
export function isDeciderKind(name: string): name is DeciderConfig["kind"] {
  return Object.hasOwn(KINDS, name);
}

/** Build the configured Decider. Exhaustive over the union, so there is no
 *  unknown-name branch to write: `config.ts` has already turned a name that is
 *  not one of these into a startup error naming the ones that are.
 *
 * `setting` has no default, so every call site says whether it is a **Game** or
 * an **Assessment**. One Decider's **move history** depends on it — an Assessment
 * replays none, because its **Positions** are unrelated — while its budget no
 * longer does
 * ([ADR-0019](../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
 * A default would make a future call site quietly a Game. */
export function deciderFrom(decider: DeciderConfig, setting: Setting): Decider {
  switch (decider.kind) {
    case "guided":
      return guidedDecider(decider, setting);
    case "llm":
      return llmDecider(decider);
    // Throws unless this is an Assessment: it chooses with the **Judge**, so it
    // is a ceiling and not a player (`decider/oracle.ts`).
    case "oracle":
      return oracleDecider(setting);
    case "search":
      return searchDecider(setting);
    // Also `setting`: in an Assessment its Positions are unrelated, so each one
    // is a new game to the engine rather than a transposition table carried over
    // from whichever Position happened to precede it (ADR-0021).
    case "stockfish":
      return stockfishDecider(decider, setting);
  }
}

export type { Choice, Decider, Setting } from "./types.ts";
