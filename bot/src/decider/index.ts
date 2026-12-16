/** Which Deciders there are, and how one is chosen.
 *
 * A plain record and not a dynamic import: there are two of these and the list
 * is worth being able to read. A third — another model, a search, an RL policy
 * — is one file beside this one and one line below.
 *
 * Exactly one is built per run. Nothing here composes two or wraps one in
 * another: a Decider that deferred to a second would make every run a mixture
 * nobody chose (`.scratch/llm-decider/spec.md#exactly-one-decider`).
 */

import { type Config, partPrefix } from "../config.ts";
import { llmDecider } from "./llm.ts";
import { randomDecider } from "./random.ts";
import type { Decider } from "./types.ts";

/** Every way of choosing, by the name `BOT_DECIDER` takes. */
const DECIDERS: Record<string, (config: Config) => Decider> = {
  random: randomDecider,
  llm: llmDecider,
};

/** The names, for the error a wrong `<PART>_BOT_DECIDER` gets. `config.ts` validates
 *  against this so a typo fails at startup rather than at the first Move. */
export const DECIDER_NAMES = Object.keys(DECIDERS);

/** Build the configured Decider. Throws on a name that is not one, which
 *  `readConfig` has already ruled out. */
export function deciderFrom(config: Config): Decider {
  const build = DECIDERS[config.decider.kind];
  if (build === undefined) {
    // The Part's own key, because each Part reads its own Decider and a plain
    // `BOT_DECIDER` is no longer a key anybody can set.
    throw new Error(
      `${partPrefix(config.part)}DECIDER is not one of ${DECIDER_NAMES.join(", ")}: ${config.decider.kind}`,
    );
  }
  return build(config);
}

export type { Choice, Decider } from "./types.ts";
