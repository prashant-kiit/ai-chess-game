/** The Decider the Bot has always had: a random legal Move.
 *
 * **The pick is uniform over pieces, not over legal Moves.** A pawn with one
 * Move is as likely to be chosen as a queen with twenty, so this is not a
 * uniform random player and must not be read as one. Making it uniform would
 * mean probing all sixteen pieces and reading the board after each before
 * choosing anything, which is sixteen times the clicking for a fairness no
 * test here needs.
 *
 * It looks at no `BoardView`. Randomness is the whole of its reasoning, and
 * taking the argument and ignoring it is what makes it one of these at all.
 */

import { pick, shuffled } from "../random.ts";
import type { Decider } from "./types.ts";

export function randomDecider(): Decider {
  return {
    name: "random",

    // A shuffle, so a piece with nowhere to go costs one attempt rather than
    // biasing every later Move towards whatever comes first on the board.
    pieces: (_view, candidates) => Promise.resolve(shuffled(candidates)),

    destination: (_view, _from, lit) => Promise.resolve(pick(lit)),
  };
}
