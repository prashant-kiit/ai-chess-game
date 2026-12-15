/** The Decider the Bot has always had: a random legal Move.
 *
 * Uniform over **Moves**, which is what it looks like when the Moves are all
 * in front of you: a queen with twenty is twenty times likelier to be picked
 * than a pawn with one. It used to be uniform over *pieces* instead, because
 * the Bot discovered legality by clicking and probing all sixteen cost sixteen
 * round trips — a workaround for not knowing the Moves, never a property
 * anybody wanted (ADR-0013 removed the probing).
 *
 * It looks at nothing but the list. Randomness is the whole of its reasoning,
 * and taking a whole Position and ignoring it is what makes it one of these at
 * all.
 */

import { pick } from "../random.ts";
import type { Decider } from "./types.ts";

export function randomDecider(): Decider {
  return {
    name: "random",
    move: (choice) => Promise.resolve(pick(choice.moves)),
  };
}
