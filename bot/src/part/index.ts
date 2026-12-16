/** Which Parts there are, and how one is chosen.
 *
 * A plain record and not a dynamic import, for the reason `decider/index.ts`
 * gives: there are two of these and the list is worth being able to read.
 *
 * Exactly one is built per run. A Part is a property of a *run* and of nothing
 * else — no User, Player or Game carries one, and neither a server nor an
 * Opponent can observe one (`.scratch/bot-vs-bot/spec.md#nothing-observable-
 * changes`).
 */

import type { Config } from "../config.ts";
import { baselinePart } from "./baseline.ts";
import { candidatePart } from "./candidate.ts";
import type { Part } from "./types.ts";

/** Every Part, by the name `BOT_PART` takes. */
const PARTS: Record<string, (config: Config) => Part> = {
  candidate: candidatePart,
  baseline: baselinePart,
};

/** The names, for the error a wrong `BOT_PART` gets. `config.ts` validates
 *  against this so a typo fails at startup rather than minutes into a run. */
export const PART_NAMES = Object.keys(PARTS);

/** Build the configured Part. Throws on a name that is not one, which
 *  `readConfig` has already ruled out. */
export function partFrom(config: Config): Part {
  const build = PARTS[config.part];
  if (build === undefined) {
    throw new Error(`BOT_PART is not one of ${PART_NAMES.join(", ")}: ${config.part}`);
  }
  return build(config);
}

export type { Part } from "./types.ts";
