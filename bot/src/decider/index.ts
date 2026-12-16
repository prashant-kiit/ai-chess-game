/** Which Deciders there are, and how one is chosen.
 *
 * Two lists rather than one dynamic import: there are three of these and the
 * list is worth being able to read. A fourth — another model, a search, an RL
 * policy — is one file beside this one and two lines in here.
 *
 * `KINDS` exists so the names and the config union cannot drift: it is a record
 * over `DeciderConfig["kind"]`, so a fourth arm that nobody added a name for,
 * and a name that is not an arm, are both compile errors. `deciderFrom` is a
 * switch rather than a record of builders because each Decider takes its own
 * arm of the union and only a switch narrows it — a record would hand every
 * builder the whole union back.
 *
 * Exactly one is built per run. Nothing here composes two or wraps one in
 * another: a Decider that deferred to a second would make every run a mixture
 * nobody chose (`.scratch/llm-decider/spec.md#exactly-one-decider`).
 */

import type { Config, DeciderConfig } from "../config.ts";
import { llmDecider } from "./llm.ts";
import { randomDecider } from "./random.ts";
import { stockfishDecider } from "./stockfish.ts";
import type { Decider } from "./types.ts";

/** Every way of choosing, by the name `<PART>_BOT_DECIDER` takes. */
const KINDS: Record<DeciderConfig["kind"], true> = {
  random: true,
  llm: true,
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
 *  not one of these into a startup error naming the ones that are. */
export function deciderFrom(config: Config): Decider {
  const decider = config.decider;
  switch (decider.kind) {
    case "random":
      return randomDecider();
    case "llm":
      return llmDecider(decider);
    case "stockfish":
      return stockfishDecider(decider);
  }
}

export type { Choice, Decider } from "./types.ts";
